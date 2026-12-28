// Map watch: compare the previous map.sql with the new one and spot what
// leaders should know about: enemy settles/conquers near the alliance,
// alliance villages lost, sharp population drops (catapults).
import { prepare, exec } from '../db/client.js';
import { mapDistance } from '../defhelper/reach.js';

export function mapWatchConfig(env = process.env) {
  const list = raw => String(raw ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return {
    enabled: !/^(0|false|no|off)$/i.test(env.MAP_WATCH ?? ''),
    radius: Number.parseFloat(env.MAP_WATCH_RADIUS ?? '15') || 15,
    friendlyTags: list(env.FRIENDLY_TAGS ?? ''),
    dropPct: Number.parseFloat(env.MAP_WATCH_DROP_PCT ?? '15') || 15,
    dropMin: Number.parseInt(env.MAP_WATCH_DROP_MIN ?? '40', 10) || 40,
  };
}

export function ensurePrevTable() {
  exec(`CREATE TABLE IF NOT EXISTS x_world_prev (
    id INTEGER PRIMARY KEY, x INTEGER, y INTEGER, tid INTEGER, vid INTEGER, village TEXT,
    uid INTEGER, player TEXT, aid INTEGER, alliance TEXT, population INTEGER, fetched_at INTEGER)`);
}

// Call before x_world is replaced.
export function keepPreviousMap() {
  ensurePrevTable();
  const n = prepare('SELECT COUNT(*) AS n FROM x_world').get().n;
  if (!n) return 0;
  exec('DELETE FROM x_world_prev');
  exec('INSERT INTO x_world_prev SELECT id, x, y, tid, vid, village, uid, player, aid, alliance, population, fetched_at FROM x_world');
  return n;
}

// Natars own the villages of deleted and abandoned accounts: nobody conquered
// or settled those.
const NATARS_UID = 1;

const lower = s => String(s ?? '').toLowerCase();

// prev/cur: map rows { x, y, vid, village, uid, player, alliance, population }
export function diffMaps({ prev, cur, allianceTag, cfg = mapWatchConfig() }) {
  // allianceTag: one tag or a list (confederation: all count as "ours").
  const tags = new Set([].concat(allianceTag ?? []).map(lower).filter(Boolean));
  const friendly = new Set([...tags, ...cfg.friendlyTags]);
  const key = v => `${v.x}|${v.y}`;
  const prevBy = new Map(prev.map(v => [key(v), v]));
  const curBy = new Map(cur.map(v => [key(v), v]));
  const ours = cur.filter(v => tags.has(lower(v.alliance)));
  const oursPrev = prev.filter(v => tags.has(lower(v.alliance)));
  const prevOurUids = new Set(oursPrev.map(v => v.uid));
  const near = v => {
    let best = null;
    for (const o of ours) {
      if (o.uid === v.uid) continue;
      const d = mapDistance(o, v);
      if (d <= cfg.radius && (!best || d < best.distance)) best = { distance: d, village: o };
    }
    return best;
  };

  const settled = [];
  const conquered = [];
  for (const v of cur) {
    if (v.uid === NATARS_UID || friendly.has(lower(v.alliance))) continue;
    const before = prevBy.get(key(v));
    if (before && before.uid === v.uid) continue;
    const n = near(v);
    if (!n) continue;
    if (!before) settled.push({ ...v, near: n });
    else if (!prevOurUids.has(before.uid)) conquered.push({ ...v, from: before, near: n });
  }

  const lost = [];
  for (const v of oursPrev) {
    const now = curBy.get(key(v));
    if (!now) lost.push({ ...v, how: 'destroyed' });
    else if (now.uid !== v.uid && !prevOurUids.has(now.uid)) lost.push({ ...v, how: 'conquered', by: now });
  }

  const drops = [];
  for (const v of ours) {
    const before = prevBy.get(key(v));
    if (!before || before.uid !== v.uid) continue;
    const delta = Number(v.population) - Number(before.population);
    if (-delta >= cfg.dropMin && (-delta / Math.max(1, before.population)) * 100 >= cfg.dropPct) drops.push({ ...v, before: before.population, delta });
  }
  drops.sort((a, b) => a.delta - b.delta);
  return { settled, conquered, lost, drops };
}

export function formatMapWatch({ allianceTag, diff, dateLabel }) {
  const { settled, conquered, lost, drops } = diff;
  if (!settled.length && !conquered.length && !lost.length && !drops.length) return null;
  const c = v => `(${v.x}|${v.y})`;
  const who = v => `**${v.player}**${v.alliance ? ` [${v.alliance}]` : ''}`;
  const nearTxt = n => `${n.distance.toFixed(1)} from ${n.village.player} ${c(n.village)}`;
  const out = [`# 🗺️ Map watch · ${dateLabel}`];
  if (lost.length) out.push(`## 🚨 ${[].concat(allianceTag).join('/')} villages lost (${lost.length})`, ...lost.map(v => `• ${c(v)} ${v.village} of **${v.player}** ${v.how === 'destroyed' ? 'was destroyed' : `taken by ${who(v.by)}`}`));
  if (drops.length) out.push(`## 💥 Sharp population drops (${drops.length})`, ...drops.map(v => `• **${v.player}** ${c(v)} ${v.village}: ${v.before} → ${v.population} (${v.delta})`));
  if (conquered.length) out.push(`## ⚔️ Enemy conquered near us (${conquered.length})`, ...conquered.map(v => `• ${c(v)} now ${who(v)} (was ${v.from.player}) · ${nearTxt(v.near)}`));
  if (settled.length) out.push(`## 🏕️ Enemy settled near us (${settled.length})`, ...settled.map(v => `• ${c(v)} ${who(v)} · ${nearTxt(v.near)}`));
  return out.join('\n');
}

export function runMapDiff(allianceTag, cfg = mapWatchConfig()) {
  ensurePrevTable();
  const cols = 'x, y, vid, village, uid, player, alliance, population';
  const prev = prepare(`SELECT ${cols} FROM x_world_prev WHERE uid IS NOT NULL AND uid != 0`).all();
  if (!prev.length) return null;
  const cur = prepare(`SELECT ${cols} FROM x_world WHERE uid IS NOT NULL AND uid != 0`).all();
  return diffMaps({ prev, cur, allianceTag, cfg });
}
