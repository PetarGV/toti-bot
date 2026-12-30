// Daily Travco check for the farm tool: reads the raid export and the inactive
// search, saves a snapshot for the farm page, and tells the owner what is new.
import { prepare } from '../db/client.js';
import { logger } from '../utils/logger.js';
import { openTravcoSession, travcoConfig } from '../travco/sync.js';
import { leadershipConfig } from '../leadership/config.js';
import { mapWatchConfig } from '../mapwatch/watch.js';
import { readTravcoFarms } from './travco.js';
import { buildView } from './plan.js';
import { getSnapshot, saveSnapshot, getSettings, getMarks, getAnnounced, saveAnnounced, pageKey } from './store.js';

export const farmSlug = (env = process.env) => (env.TRAVCO_FARMLIST ?? '').trim();
export function farmToolReady(env = process.env) {
  const cfg = travcoConfig(env);
  return Boolean(cfg.username && cfg.password && farmSlug(env));
}

export function friendlyTags() {
  const cfg = leadershipConfig();
  return [...new Set([...(cfg.allianceTags?.length ? cfg.allianceTags : [cfg.allianceTag]), ...mapWatchConfig().friendlyTags].filter(Boolean))];
}

export function pageUrl({ renew = false } = {}) {
  const base = (process.env.PUBLIC_URL || (process.env.FLY_APP_NAME ? `https://${process.env.FLY_APP_NAME}.fly.dev` : `http://localhost:${process.env.HEALTH_PORT || 8080}`)).replace(/\/+$/, '');
  return `${base}/farms/${pageKey({ renew })}/`;
}

// Travco doesn't show the alliance in its search: take it from the daily map.
export function withAlliances({ raids, candidates, known }, friends) {
  const tags = new Map(prepare('SELECT x, y, alliance FROM x_world').all().map(v => [`${v.x}|${v.y}`, v.alliance]));
  const friendly = new Set(friends.map(t => t.toLowerCase()));
  const tag = v => ({ ...v, alliance: tags.get(`${v.x}|${v.y}`) || null });
  return {
    raids,
    known: known.map(tag),
    candidates: candidates.map(tag).filter(v => !friendly.has((v.alliance ?? '').toLowerCase())),
  };
}

let running = null;
export function refreshFarms({ openSession = openTravcoSession, now = Date.now() } = {}) {
  if (running) return running;
  running = (async () => {
    const data = await readTravcoFarms(await openSession(), farmSlug());
    // An empty answer would wipe the page, so keep yesterday's data instead.
    if (!data.raids.length && getSnapshot()?.raids?.length) throw new Error('Travco returned no raids');
    const snapshot = { ...withAlliances(data, friendlyTags()), fetchedAt: now };
    saveSnapshot(snapshot);
    logger.info(`Farm tool: ${snapshot.raids.length} raids, ${snapshot.candidates.length} villages not in a farmlist`);
    return snapshot;
  })().finally(() => { running = null; });
  return running;
}

export function digest(snapshot, { announced = new Set(), url, now = Date.now() }) {
  const view = buildView(snapshot, getSettings(), getMarks(), now);
  const isNew = v => !announced.has(v.key);
  const plain = t => String(t ?? '').replace(/[\\*_`~|[\]<>]/g, '\\$&');
  const line = v => `• (${v.x}|${v.y}) ${plain(v.name)} · ${v.population} pop · ${v.dist.toFixed(1)} fields from ${v.home.name}`;
  const add = view.add.filter(isNew);
  const scout = view.scout.filter(isNew);
  const count = fix => view.fixes.filter(f => f.fix === fix).length;
  const fixes = [
    [count('scout'), 'to scout after losses'], [count('active'), 'growing again'],
    [count('more'), 'coming back full'], [count('drop'), 'coming back empty'],
  ].filter(([n]) => n).map(([n, what]) => `${n} ${what}`);
  const lastUpload = snapshot.raids.reduce((max, r) => Math.max(max, Date.parse(r.uploadedAt) || 0), 0);
  const out = ['🌾 **Daily farm check**'];
  const section = (title, list) => { if (list.length) out.push(`**${title}: ${list.length}**`, ...list.slice(0, 5).map(line), ...(list.length > 5 ? [`…and ${list.length - 5} more on the page`] : [])); };
  section('New farms to add', add);
  section('New farms to scout first', scout);
  if (!add.length && !scout.length) out.push('No new farms today.');
  if (fixes.length) out.push(`**In your lists now:** ${fixes.join(', ')}`);
  if (lastUpload && now - lastUpload > 2 * 86400_000) out.push(`⚠️ Your last farmlist upload to Travco is from <t:${Math.floor(lastUpload / 1000)}:R>. Upload again for a correct raid plan.`);
  out.push(`[Open the farm page](${url})`);
  return { text: out.join('\n').slice(0, 2000), keys: [...view.add, ...view.scout].map(v => v.key) };
}

export function farmOwnerId(guild) {
  return process.env.FARM_TOOL_USER_ID || guild?.ownerId || null;
}

async function dailyRun(client) {
  const guild = process.env.GUILD_ID && client.guilds.cache.get(process.env.GUILD_ID);
  const ownerId = farmOwnerId(guild);
  const send = async content => {
    if (!ownerId) return;
    const user = await client.users.fetch(ownerId);
    await user.send({ content, allowedMentions: { parse: [] }, flags: 4 }); // 4 = no link previews
  };
  try {
    const snapshot = await refreshFarms();
    const { text, keys } = digest(snapshot, { announced: getAnnounced(), url: pageUrl() });
    await send(text);
    saveAnnounced(keys);
  } catch (err) {
    logger.warn(`Farm tool daily check failed: ${err.message}`);
    await send(`🌾 Today's farm check failed: ${err.message}. The farm page still shows the last good data.`).catch(e => logger.warn(`Farm tool message failed: ${e.message}`));
  }
}

// Runs after each daily map fetch. At startup it only fills the page, silently.
export function registerFarmTool(client, mapFetchHooks) {
  if (!farmToolReady()) {
    logger.info('Farm tool off (needs TRAVCO_USERNAME / TRAVCO_PASSWORD secrets and TRAVCO_FARMLIST)');
    return false;
  }
  mapFetchHooks.push(() => dailyRun(client));
  const last = getSnapshot()?.fetchedAt ?? 0;
  if (Date.now() - last > 86400_000) refreshFarms().catch(err => logger.warn(`Farm tool refresh failed: ${err.message}`));
  return true;
}
