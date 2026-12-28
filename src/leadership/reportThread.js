// Posts bot reports in #leadership-reports as threads: the channel only gets
// one short starter line per report (or per day for the daily map posts) and
// the full text goes into a thread under it, so the channel stays readable.
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { logger } from '../utils/logger.js';
import { chunkMessage } from './report.js';
import { fetchAllMembers } from '../utils/members.js';

const NO_PINGS = { parse: [] };
// A week, so a Sunday report stays open until the next one.
const ARCHIVE_MINUTES = 10080;

// "15.12.2026" in the report time zone.
export function dayLabel(timezone, date = new Date()) {
  return date.toLocaleDateString('en-GB', { timeZone: timezone, day: '2-digit', month: '2-digit', year: 'numeric' }).replaceAll('/', '.');
}

// "📋 **Leaders' report · 15.12.2026** · AXE + LGN\nDetails in the thread 👇"
export function starterText(title, { day, note = '' } = {}) {
  return `${title ? `**${title}${day ? ` · ${day}` : ''}**` : ''}${note ? ` · ${note}` : ''}\nDetails in the thread 👇`;
}

export function missingThreadPermissions(channel, me) {
  const perms = me ? channel.permissionsFor(me) : null;
  if (!perms) return [];
  const need = [
    ['Create Public Threads', PermissionFlagsBits.CreatePublicThreads],
    ['Send Messages in Threads', PermissionFlagsBits.SendMessagesInThreads],
  ];
  return need.filter(([, bit]) => !perms.has(bit)).map(([name]) => name);
}

// The bot's thread with this name in the channel, if it is still there
// (active or recently archived). Lets several posts of the same day share one
// thread and one starter line.
async function findOwnThread(channel, name) {
  const mine = t => t.name === name && t.ownerId === channel.client.user?.id;
  const cached = channel.threads.cache.find(mine);
  if (cached) return cached;
  try {
    const active = await channel.threads.fetchActive();
    const hit = active.threads.find(mine);
    if (hit) return hit;
    const archived = await channel.threads.fetchArchived({ limit: 25 });
    return archived.threads.find(mine) ?? null;
  } catch (err) {
    logger.warn(`Couldn't list threads in #${channel.name}: ${err.message}`);
    return null;
  }
}

// Discord only shows a thread in someone's sidebar once they are in it, and a
// thread the bot starts has only the bot in it. So the leaders (members with
// one of LEADER_ROLE_NAMES) are added to every report thread. Adding a member
// doesn't ping them.
export async function leaderIds(guild, roleNames = []) {
  const names = new Set(roleNames.map(n => n.toLowerCase()));
  if (!guild || !names.size) return [];
  const members = await fetchAllMembers(guild);
  return [...members.values()]
    .filter(m => !m.user?.bot && m.roles.cache.some(r => names.has(r.name.toLowerCase())))
    .map(m => m.id);
}

export async function addLeaders(thread, ids) {
  if (!thread?.members || !ids.length) return 0;
  let inThread;
  try {
    inThread = new Set((await thread.members.fetch()).keys());
  } catch {
    inThread = new Set();
  }
  let added = 0;
  for (const id of ids) {
    if (inThread.has(id)) continue;
    try {
      await thread.members.add(id);
      added++;
    } catch (err) {
      logger.warn(`Couldn't add ${id} to report thread "${thread.name}": ${err.message}`);
    }
  }
  return added;
}

async function addLeadersSafe(thread, channel, leaderRoleNames) {
  try {
    await addLeaders(thread, await leaderIds(channel.guild, leaderRoleNames));
  } catch (err) {
    logger.warn(`Couldn't add leaders to report thread "${thread.name}": ${err.message}`);
  }
}

// texts: one or more report texts (each is split into <2000-char messages).
// starter: the short line posted in the channel when the thread is new.
// Returns the thread, or the channel when threads aren't possible (missing
// permissions): then the report goes into the channel as before, so nothing
// is lost, and the log says what to fix.
// Posts to one channel run one after another: the map watch and the no-growth
// alert start at the same moment, and would each open a thread for the day.
const queues = new Map();
export function postReportThread(channel, opts) {
  const run = (queues.get(channel.id) ?? Promise.resolve()).then(() => postNow(channel, opts));
  queues.set(channel.id, run.catch(() => {}));
  return run;
}

async function postNow(channel, { threadName, starter, texts, reuse = true, leaderRoleNames = [] }) {
  const chunks = [].concat(texts).filter(Boolean).flatMap(t => chunkMessage(t));
  if (!chunks.length) return null;

  const missing = channel.type === ChannelType.GuildText ? missingThreadPermissions(channel, channel.guild?.members?.me) : ['a text channel'];
  let target = null;
  if (!missing.length) {
    target = reuse ? await findOwnThread(channel, threadName) : null;
    if (target?.archived) await target.setArchived(false).catch(() => {});
    if (!target) {
      try {
        const first = await channel.send({ content: starter, allowedMentions: NO_PINGS });
        target = await first.startThread({ name: threadName.slice(0, 100), autoArchiveDuration: ARCHIVE_MINUTES, reason: 'Bot report thread' });
      } catch (err) {
        logger.warn(`Couldn't start report thread "${threadName}" in #${channel.name}: ${err.message}`);
        target = null;
      }
    }
  } else {
    logger.warn(`Report "${threadName}" posted in #${channel.name} without a thread: TotiBot is missing ${missing.join(', ')}`);
  }
  if (target) await addLeadersSafe(target, channel, leaderRoleNames);
  const dest = target ?? channel;
  for (const chunk of chunks) await dest.send({ content: chunk, allowedMentions: NO_PINGS });
  return dest;
}

// The daily posts after the map fetch (map watch, no-growth alerts) share one
// thread per day, "Map check 15.12.2026", with one starter line.
export function dailyMapThread(channel, cfg, texts) {
  const day = dayLabel(cfg.timezone);
  const tags = (cfg.allianceTags?.length ? cfg.allianceTags : [cfg.allianceTag]).filter(Boolean).join(' + ');
  return postReportThread(channel, {
    threadName: `Map check ${day}`,
    starter: starterText('🗺️ Daily map check', { day, note: tags }),
    texts,
    leaderRoleNames: cfg.leaderRoleNames,
  });
}

// On startup: put the leaders into the bot's open report threads (threads
// that existed before this feature, or leaders who got the role later).
export async function syncLeadersIntoReportThreads(channel, cfg) {
  const ids = await leaderIds(channel.guild, cfg.leaderRoleNames);
  if (!ids.length) return 0;
  const active = await channel.threads.fetchActive();
  let added = 0;
  for (const thread of active.threads.values()) {
    if (thread.parentId !== channel.id || thread.ownerId !== channel.client.user?.id) continue;
    added += await addLeaders(thread, ids);
  }
  if (added) logger.info(`Added leaders to report threads in #${channel.name} (${added} adds)`);
  return added;
}
