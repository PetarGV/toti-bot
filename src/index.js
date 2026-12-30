// All deadline parsing/formatting is UTC-correct by construction in src/utils/time.js.
// For consistent log timestamps, launch the bot with TZ=UTC in the environment
// (Node samples TZ at process start; runtime mutation of process.env.TZ is a no-op
// on most platforms).

import 'dotenv/config';
import { Client, GatewayIntentBits, InteractionType, Events, Partials, ChannelType } from 'discord.js';
import { initDb, prepare, flushDb, getConfig } from './db/client.js';
import { restorePanels } from './panel/deploy.js';
import { startMapFetchJob, fetchMapWithRetry, mapFetchHooks } from './jobs/mapFetch.js';
import { registerTravcoSync } from './travco/sync.js';
import { registerFarmTool } from './farmtool/sync.js';
import { startExpiryJob } from './jobs/expiry.js';
import { startScoutReportCleanupJob } from './jobs/scoutReportCleanup.js';
import { startBackupJob } from './jobs/backup.js';
import { startTimerTickJob } from './jobs/timerTick.js';
import { startMemberSyncJob, runMemberSync } from './jobs/memberSync.js';
import { startIntelDashboardJob } from './jobs/intelDashboard.js';
import { unixNow } from './utils/time.js';
import { startHealthServer, stopHealthServer } from './server/health.js';
import { routeCommand, routeButton, routeModal, routeSelect, routeAutocomplete } from './handlers/router.js';
import { handleGuildMemberAdd, handleGuildMemberRemove } from './handlers/onboarding.js';
import { handleTranslateReaction } from './handlers/translateReaction.js';
import { handleAutoTranslate, handleAutoTranslateDelete } from './handlers/autoTranslate.js';
import { handleScoutReportMessage } from './handlers/scoutReportUpload.js';
import { refreshOpenCalls } from './handlers/calls.js';
import cron from 'node-cron';
import { logger, flushLogs } from './utils/logger.js';
import { fetchAllMembers } from './utils/members.js';
import { recordError } from './utils/metrics.js';
import { isEnabled } from './utils/features.js';
import { startLeadershipJobs } from './jobs/leadership.js';
import { startActivityJob } from './jobs/activity.js';
import { registerMapWatch } from './jobs/mapWatch.js';
import { leadershipConfig } from './leadership/config.js';
import { syncLeadersIntoReportThreads } from './leadership/reportThread.js';
import { registerPlayerTracking } from './jobs/playerTracking.js';
import { countMessage } from './players/tracking.js';
import { ingestFeedMessage } from './activity/ingest.js';
import { handleDefFeedMessage } from './defhelper/handler.js';
import { handleCheckinMessage, handlePlayerMention } from './players/handler.js';
import { registerCommandsOnReady } from './commands/register.js';
import { handleNewcomerRoom } from './handlers/newcomerRooms.js';
import { handleAllianceRole } from './handlers/allianceRoles.js';
import { handlePushMessage, handlePushMessageDelete, isFeedChannel, reopenWronglyClosedRooms } from './pushrooms/handler.js';
import { relayTravcoMessage, cleanupTravcoRooms } from './travcothreads/handler.js';

// Side-effect imports: register renderers with the call registry
import './handlers/resourcePush.js';
import './handlers/combat.js';
import './handlers/scoutCall.js';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.MessageContent,
  ],
  partials: [
    Partials.Message,
    Partials.Channel,
    Partials.Reaction,
    Partials.GuildMember,
  ],
});

client.once('clientReady', async () => {
  logger.info(`Logged in as ${client.user.tag}`);
  if (!process.env.DEEPL_API_KEY) {
    logger.warn('DEEPL_API_KEY not set - /translate and flag-reaction translation will be disabled');
  }
  await restorePanels(client);
  await refreshOpenCalls(client);
  const openCount = prepare("SELECT COUNT(*) as c FROM calls WHERE status = 'open'").get();
  logger.info(`Restored ${openCount.c} active calls.`);
  startMapFetchJob(client);
  if (isEnabled('leadership')) registerTravcoSync(mapFetchHooks);
  if (isEnabled('map')) registerFarmTool(client, mapFetchHooks);
  startExpiryJob(client);
  startScoutReportCleanupJob(client);
  startBackupJob(client);
  if (isEnabled('timer')) startTimerTickJob(client);
  if (isEnabled('onboarding')) startMemberSyncJob(client);
  if (isEnabled('defense')) startIntelDashboardJob(client);
  if (isEnabled('pushrooms')) {
    const g = process.env.GUILD_ID && client.guilds.cache.get(process.env.GUILD_ID);
    if (g) {
      reopenWronglyClosedRooms(g)
        .then(r => r.length && logger.info(`Reopened ${r.length} auto-closed push room(s): ${r.map(x => `#${x.channel.name} (+${x.recovered}, ${x.corrected} corrected)`).join(', ')}`))
        .catch(err => logger.warn('Push room reopen check failed:', err.message));
    }
  }
  if (isEnabled('travcothreads')) {
    // Hourly: delete Travco call rooms with no message for TRAVCO_ROOM_DELETE_HOURS.
    cron.schedule('17 * * * *', () => {
      const g = process.env.GUILD_ID && client.guilds.cache.get(process.env.GUILD_ID);
      if (g) cleanupTravcoRooms(g).catch(err => logger.error('Travco room cleanup failed:', err));
    });
  }
  if (isEnabled('leadership') && process.env.ALLIANCE_TAG) {
    startLeadershipJobs(client);
    startActivityJob(client);
    registerMapWatch(client);
    registerPlayerTracking(client);
    // Cache every member so role changes arrive with the "before" state, which
    // the newcomer-room trigger needs to see that the AXE role is new.
    const g = process.env.GUILD_ID && client.guilds.cache.get(process.env.GUILD_ID);
    if (g) {
      fetchAllMembers(g)
        .then(m => logger.info(`Cached ${m.size} members`))
        .then(async () => {
          // Leaders into the bot's open report threads (so they show in their sidebar).
          const cfg = leadershipConfig();
          const ch = g.channels.cache.find(c => c.type === ChannelType.GuildText && c.name === cfg.reportsChannelName);
          if (ch) await syncLeadersIntoReportThreads(ch, cfg);
        })
        .catch(err => logger.warn('Member prefetch / report thread sync failed:', err.message));
    }
  }
  logger.info(`Config: GUILD_ID=${process.env.GUILD_ID ?? '(unset)'} FEATURES=${process.env.FEATURES ?? '(all)'} ALLIANCE_TAG=${process.env.ALLIANCE_TAG ?? '(unset)'} AUTO_DEPLOY_COMMANDS=${process.env.AUTO_DEPLOY_COMMANDS ?? '(unset)'}`);
  if (!/^(0|false|no)$/i.test(process.env.AUTO_DEPLOY_COMMANDS ?? '')) {
    registerCommandsOnReady(client).catch(err => logger.error('Slash command registration failed:', err));
  }
  catchUpStaleJobs(client).catch(err => logger.error('Startup catch-up failed:', err));
});

const STALE_MAP_FETCH_SEC = 25 * 3600; // 25h — covers the daily 24h gap plus jitter
const STALE_MEMBER_SYNC_SEC = 13 * 3600; // 13h — sync runs every 12h

async function catchUpStaleJobs(client) {
  const now = unixNow();
  const lastFetch = parseInt(getConfig('last_fetch_at') ?? '0', 10);
  if (now - lastFetch > STALE_MAP_FETCH_SEC) {
    logger.info(`Startup: map data is stale (last fetch ${lastFetch || 'never'}) — fetching now`);
    try {
      await fetchMapWithRetry();
    } catch (err) {
      logger.warn('Startup map fetch failed:', err.message);
      return; // skip sync if fetch failed — would run against stale data
    }
  }
  if (!isEnabled('onboarding')) return;
  const lastSync = parseInt(getConfig('last_sync_at') ?? '0', 10);
  if (now - lastSync > STALE_MEMBER_SYNC_SEC) {
    logger.info(`Startup: member sync is stale (last sync ${lastSync || 'never'}) — running now`);
    try {
      await runMemberSync(client);
    } catch (err) {
      logger.warn('Startup member sync failed:', err.message);
    }
  }
}

client.on(Events.ShardDisconnect, (event, shardId) => {
  logger.warn(`Shard ${shardId} disconnected (code ${event?.code})`);
});
client.on(Events.ShardReconnecting, (shardId) => {
  logger.info(`Shard ${shardId} reconnecting`);
});
client.on(Events.ShardResume, (shardId) => {
  logger.info(`Shard ${shardId} resumed`);
});
client.on(Events.Error, (err) => {
  logger.error('Discord client error:', err);
  recordError(err);
});

client.on('interactionCreate', async (interaction) => {
  if (interaction.isAutocomplete())         return routeAutocomplete(interaction);
  if (interaction.isChatInputCommand())     return routeCommand(interaction);
  if (interaction.isButton())               return routeButton(interaction);
  if (interaction.isStringSelectMenu?.())   return routeSelect(interaction);
  if (interaction.type === InteractionType.ModalSubmit) return routeModal(interaction);
});

client.on(Events.GuildMemberAdd, async (member) => {
  if (isEnabled('leadership')) {
    handleAllianceRole(null, member).catch(err => logger.error('Alliance role (join) failed:', err));
    handleNewcomerRoom(null, member).catch(err => logger.error('Newcomer room (join) failed:', err));
  }
  if (!isEnabled('onboarding')) return;
  try {
    await handleGuildMemberAdd(member);
  } catch (err) {
    logger.error('guildMemberAdd handler crashed:', err);
    recordError(err);
  }
});

client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
  if (!isEnabled('leadership')) return;
  handleAllianceRole(oldMember, newMember).catch(err => logger.error('Alliance role (update) failed:', err));
  handleNewcomerRoom(oldMember, newMember).catch(err => logger.error('Newcomer room (update) failed:', err));
});

client.on(Events.GuildMemberRemove, async (member) => {
  if (!isEnabled('onboarding')) return;
  try {
    await handleGuildMemberRemove(member);
  } catch (err) {
    logger.error('guildMemberRemove handler crashed:', err);
    recordError(err);
  }
});

client.on(Events.MessageReactionAdd, async (reaction, user) => {
  try {
    await handleTranslateReaction(reaction, user);
  } catch (err) {
    logger.error('messageReactionAdd handler crashed:', err);
    recordError(err);
  }
});

// Travco posts move into one room (or thread) per call (feature 'travcothreads').
function relayTravco(message) {
  if (!isEnabled('travcothreads')) return null;
  return relayTravcoMessage(message);
}

function ingestActivity(message) {
  const relay = relayTravco(message);
  if (!isEnabled('leadership')) return;
  try { ingestFeedMessage(message); } catch (err) { logger.error('Activity feed ingest failed:', err); }
  handleDefFeedMessage(message, undefined, undefined, { relay }).catch(err => logger.error('Def call helper failed:', err));
  handleCheckinMessage(message).catch(err => logger.error('Check-in save failed:', err));
}

client.on(Events.MessageCreate, async (message) => {
  ingestActivity(message);
  if (isEnabled('leadership') && message.guild && !message.author?.bot) {
    try { countMessage(message.author.id, Math.floor(message.createdTimestamp / 1000)); } catch (err) { logger.error('Message count failed:', err); }
  }
  if (isEnabled('leadership')) handlePlayerMention(message).catch(err => logger.error('Player card mention failed:', err));
  if (isEnabled('pushrooms')) {
    handlePushMessage(message).catch(err => logger.error('Push room message failed:', err));
  }
  handleAutoTranslate(message).catch(err => logger.error('Auto-translate failed:', err));
  try {
    await handleScoutReportMessage(message);
  } catch (err) {
    logger.error('messageCreate scout report handler crashed:', err);
    recordError(err);
  }
});

client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
  if (!isEnabled('pushrooms') && !isEnabled('leadership') && !isEnabled('travcothreads')) return;
  try {
    const msg = newMessage.partial ? await newMessage.fetch() : newMessage;
    ingestActivity(msg);
    if (!isEnabled('pushrooms')) return;
    // Ignore embed-only updates (link previews): content must have changed,
    // except in the feed channel where Travco embeds may arrive late.
    if (oldMessage && !oldMessage.partial && oldMessage.content === msg.content && !isFeedChannel(msg.channel)) return;
    await handlePushMessage(msg, { edited: true });
  } catch (err) {
    logger.error('Push room edit failed:', err);
  }
});

client.on(Events.MessageDelete, (message) => {
  handleAutoTranslateDelete(message).catch(err => logger.error('Auto-translate delete failed:', err));
  if (!isEnabled('pushrooms')) return;
  handlePushMessageDelete(message).catch(err => logger.error('Push room delete failed:', err));
});

let shuttingDown = false;
async function shutdown(reason, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Shutting down: ${reason}`);
  try { client.destroy(); } catch {}
  try { await stopHealthServer(); } catch {}
  try { flushDb(); } catch {}
  try { await flushLogs(); } catch {}
  process.exit(code);
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => shutdown(sig));
}

process.on('uncaughtException', (err) => {
  logger.error('uncaughtException:', err);
  recordError(err);
  shutdown('uncaughtException', 1);
});
process.on('unhandledRejection', (reason) => {
  logger.error('unhandledRejection:', reason);
  recordError(reason);
  shutdown('unhandledRejection', 1);
});

// Init DB before logging in
await initDb();
startHealthServer(client);
client.login(process.env.DISCORD_TOKEN);
