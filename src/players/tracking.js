// History the player cards build on, filled automatically:
//   village_log         when each village appeared (settled / conquered), from daily map diffs
//   player_alliance_log alliance changes per player (join date, where they came from)
//   member_messages_daily Discord messages per member per day (chat activity)
//   player_rank_weekly  population and contribution rank in the alliance each Sunday
//   player_badges       weekly badges (top pusher, top defender, fastest grower)
//   player_fields       leader-set facts (capital, croppers)
//   stall_alerts        players already flagged for no growth (no repeat alerts)
import { prepare, exec, transaction } from '../db/client.js';

export function ensureTrackingTables() {
  exec(`CREATE TABLE IF NOT EXISTS village_log (
    x INTEGER NOT NULL, y INTEGER NOT NULL, uid INTEGER NOT NULL, player TEXT, day TEXT,
    how TEXT NOT NULL, from_player TEXT, PRIMARY KEY (x, y, uid))`);
  exec(`CREATE TABLE IF NOT EXISTS player_alliance_log (
    uid INTEGER NOT NULL, day TEXT NOT NULL, alliance TEXT, known INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (uid, day))`);
  exec(`CREATE TABLE IF NOT EXISTS member_messages_daily (
    discord_id TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, last_at INTEGER, PRIMARY KEY (discord_id, day))`);
  exec(`CREATE TABLE IF NOT EXISTS player_rank_weekly (
    week TEXT NOT NULL, uid INTEGER NOT NULL, pop_rank INTEGER, contrib_rank INTEGER, PRIMARY KEY (week, uid))`);
  exec(`CREATE TABLE IF NOT EXISTS player_badges (
    week TEXT NOT NULL, uid INTEGER NOT NULL, badge TEXT NOT NULL, amount INTEGER, PRIMARY KEY (week, badge))`);
  exec(`CREATE TABLE IF NOT EXISTS player_fields (
    uid INTEGER PRIMARY KEY, player TEXT, capital_x INTEGER, capital_y INTEGER, croppers TEXT,
    updated_by TEXT, updated_at INTEGER DEFAULT (unixepoch()))`);
  const cols = prepare('PRAGMA table_info(player_fields)').all().map(c => c.name);
  if (!cols.includes('hammers')) exec('ALTER TABLE player_fields ADD COLUMN hammers TEXT');
  exec(`CREATE TABLE IF NOT EXISTS stall_alerts (uid INTEGER NOT NULL, day TEXT NOT NULL, PRIMARY KEY (uid, day))`);
}

const today = (now = new Date()) => now.toISOString().slice(0, 10);

// After each map fetch: new villages and alliance changes, compared with the
// previous map (x_world_prev). The first run marks everything as "before
// tracking" so old villages don't look new.
export function recordMapChanges(now = new Date()) {
  ensureTrackingTables();
  const day = today(now);
  const cur = prepare('SELECT x, y, uid, player, alliance FROM x_world WHERE uid IS NOT NULL AND uid > 1').all();
  let prev = [];
  try { prev = prepare('SELECT x, y, uid, player FROM x_world_prev WHERE uid IS NOT NULL AND uid > 1').all(); } catch {}
  const prevAt = new Map(prev.map(v => [`${v.x}|${v.y}`, v]));
  const firstVillages = prepare('SELECT COUNT(*) AS n FROM village_log').get().n === 0;
  const known = new Set(prepare('SELECT x, y, uid FROM village_log').all().map(r => `${r.x}|${r.y}|${r.uid}`));

  const firstAlliances = prepare('SELECT COUNT(*) AS n FROM player_alliance_log').get().n === 0;
  const lastAlliance = new Map();
  for (const r of prepare('SELECT uid, alliance FROM player_alliance_log ORDER BY day').all()) lastAlliance.set(r.uid, r.alliance ?? '');
  const allianceNow = new Map();
  for (const v of cur) if (!allianceNow.has(v.uid) || v.alliance) allianceNow.set(v.uid, v.alliance ?? '');

  const insV = prepare('INSERT OR IGNORE INTO village_log (x, y, uid, player, day, how, from_player) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insA = prepare('INSERT OR REPLACE INTO player_alliance_log (uid, day, alliance, known) VALUES (?, ?, ?, ?)');
  let villages = 0; let moves = 0;
  transaction(() => {
    for (const v of cur) {
      if (known.has(`${v.x}|${v.y}|${v.uid}`)) continue;
      const before = prevAt.get(`${v.x}|${v.y}`);
      let how = 'settled'; let from = null;
      if (firstVillages || (before && before.uid === v.uid) || (!prev.length)) how = 'before';
      else if (before && before.uid !== v.uid) { how = 'conquered'; from = before.player; }
      insV.run(v.x, v.y, v.uid, v.player, how === 'before' ? null : day, how, from);
      if (how !== 'before') villages++;
    }
    for (const [uid, alliance] of allianceNow) {
      if (lastAlliance.has(uid) && lastAlliance.get(uid) === alliance) continue;
      insA.run(uid, day, alliance, firstAlliances || !lastAlliance.has(uid) && !prev.length ? 0 : 1);
      if (lastAlliance.has(uid)) moves++;
    }
  })();
  return { villages, moves };
}

export function villageLog(uid) {
  ensureTrackingTables();
  const rows = prepare('SELECT x, y, day, how, from_player FROM village_log WHERE uid = ?').all(uid);
  return new Map(rows.map(r => [`${r.x}|${r.y}`, r]));
}

// { tag, since, known, from } for the player's current alliance stint.
export function allianceStint(uid) {
  ensureTrackingTables();
  const rows = prepare('SELECT day, alliance, known FROM player_alliance_log WHERE uid = ? ORDER BY day').all(uid);
  if (!rows.length) return null;
  const last = rows[rows.length - 1];
  const prev = rows.length > 1 ? rows[rows.length - 2] : null;
  return { tag: last.alliance, since: last.day, known: !!last.known, from: prev ? (prev.alliance || 'no alliance') : null };
}

export function countMessage(discordId, at = Math.floor(Date.now() / 1000)) {
  ensureTrackingTables();
  const day = new Date(at * 1000).toISOString().slice(0, 10);
  prepare(`INSERT INTO member_messages_daily (discord_id, day, count, last_at) VALUES (?, ?, 1, ?)
           ON CONFLICT(discord_id, day) DO UPDATE SET count = count + 1, last_at = MAX(COALESCE(last_at, 0), excluded.last_at)`)
    .run(discordId, day, at);
}

export function pruneMessages(keepDays = 60, now = new Date()) {
  ensureTrackingTables();
  prepare('DELETE FROM member_messages_daily WHERE day < ?').run(today(new Date(now.getTime() - keepDays * 86400_000)));
}

// { last, d7, d30, level } over one or more Discord ids.
export function chatActivity(ids = [], now = Math.floor(Date.now() / 1000)) {
  ensureTrackingTables();
  if (!ids.length) return null;
  const ph = ids.map(() => '?').join(',');
  const dayAgo = d => new Date((now - d * 86400) * 1000).toISOString().slice(0, 10);
  const last = prepare(`SELECT MAX(last_at) AS t FROM member_messages_daily WHERE discord_id IN (${ph})`).get(...ids).t ?? null;
  const sum = d => prepare(`SELECT COALESCE(SUM(count),0) AS n FROM member_messages_daily WHERE discord_id IN (${ph}) AND day > ?`).get(...ids, dayAgo(d)).n;
  const d7 = sum(7); const d30 = sum(30);
  const level = d7 >= 20 ? 'very active' : d7 >= 5 ? 'active' : d7 >= 1 ? 'quiet' : d30 >= 1 ? 'silent this week' : 'silent';
  return { last, d7, d30, level };
}

// rows: scorecard rows { uid, population, push, def }
export function saveWeeklyRanks(week, rows) {
  ensureTrackingTables();
  const byPop = [...rows].sort((a, b) => b.population - a.population);
  const byContrib = [...rows].sort((a, b) => (b.push + b.def) - (a.push + a.def) || b.population - a.population);
  const pr = new Map(byPop.map((r, i) => [r.uid, i + 1]));
  const cr = new Map(byContrib.map((r, i) => [r.uid, i + 1]));
  const ins = prepare('INSERT OR REPLACE INTO player_rank_weekly (week, uid, pop_rank, contrib_rank) VALUES (?, ?, ?, ?)');
  transaction(() => { for (const r of rows) ins.run(week, r.uid, pr.get(r.uid), cr.get(r.uid)); })();
}

// Latest two saved weeks for one player: { week, pop, contrib, popChange, contribChange }.
// A positive change means they moved up.
export function rankTrend(uid) {
  ensureTrackingTables();
  const rows = prepare('SELECT week, pop_rank, contrib_rank FROM player_rank_weekly WHERE uid = ? ORDER BY week DESC LIMIT 2').all(uid);
  if (!rows.length) return null;
  const [now, before] = rows;
  return {
    week: now.week, pop: now.pop_rank, contrib: now.contrib_rank,
    popChange: before ? before.pop_rank - now.pop_rank : null,
    contribChange: before ? before.contrib_rank - now.contrib_rank : null,
  };
}

export const BADGES = {
  pusher: { icon: '🌾', label: 'Top pusher' },
  defender: { icon: '🛡️', label: 'Top defender' },
  grower: { icon: '🚀', label: 'Fastest grower' },
};

// Winners from scorecard rows; ties go to the bigger account's rival (first by sort).
export function pickBadges(rows) {
  const best = (score) => {
    const top = [...rows].filter(r => score(r) > 0).sort((a, b) => score(b) - score(a))[0];
    return top ? { uid: top.uid, player: top.player, amount: Math.round(score(top)) } : null;
  };
  return {
    pusher: best(r => r.push),
    defender: best(r => r.def),
    grower: best(r => r.delta ?? 0),
  };
}

export function saveBadges(week, badges) {
  ensureTrackingTables();
  const ins = prepare('INSERT OR REPLACE INTO player_badges (week, uid, badge, amount) VALUES (?, ?, ?, ?)');
  for (const [badge, w] of Object.entries(badges)) if (w) ins.run(week, w.uid, badge, w.amount);
}

export function badgesFor(uid) {
  ensureTrackingTables();
  return prepare('SELECT week, badge, amount FROM player_badges WHERE uid = ? ORDER BY week DESC').all(uid);
}

// Each value: undefined = keep, null = clear. hammers: [{ x, y }]
export function setPlayerFields(uid, player, { capital, croppers, hammers }, updatedBy) {
  ensureTrackingTables();
  const cur = prepare('SELECT * FROM player_fields WHERE uid = ?').get(uid) ?? {};
  const cap = capital === undefined ? (cur.capital_x != null ? { x: cur.capital_x, y: cur.capital_y } : null) : capital;
  const ham = hammers === undefined ? (cur.hammers ?? null) : (hammers?.length ? JSON.stringify(hammers) : null);
  prepare(`INSERT OR REPLACE INTO player_fields (uid, player, capital_x, capital_y, croppers, hammers, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, unixepoch())`)
    .run(uid, player, cap?.x ?? null, cap?.y ?? null, croppers === undefined ? (cur.croppers ?? null) : croppers, ham, updatedBy ?? null);
}

export function playerFields(uid) {
  ensureTrackingTables();
  const row = prepare('SELECT * FROM player_fields WHERE uid = ?').get(uid);
  if (!row) return null;
  let hammers = [];
  try { hammers = JSON.parse(row.hammers || '[]'); } catch {}
  return { ...row, hammers };
}

// Every "x|y" in a text.
export function parseCoordList(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(/\(?\s*(-?\d{1,3})\s*\|\s*(-?\d{1,3})\s*\)?/g)) {
    const x = Number(m[1]); const y = Number(m[2]);
    if (Math.abs(x) <= 200 && Math.abs(y) <= 200 && !out.some(c => c.x === x && c.y === y)) out.push({ x, y });
  }
  return out;
}

// "12|-34", "(12|-34)", "12 -34", "12,-34"
export function parseCoords(text) {
  const m = String(text ?? '').match(/(-?\d{1,3})\s*[|,/ ]\s*(-?\d{1,3})/);
  if (!m) return null;
  const x = Number(m[1]); const y = Number(m[2]);
  return Math.abs(x) <= 200 && Math.abs(y) <= 200 ? { x, y } : null;
}

// Marks a stall alert; false if this player was already alerted within `days`.
export function claimStallAlert(uid, days = 3, now = new Date()) {
  ensureTrackingTables();
  const since = today(new Date(now.getTime() - days * 86400_000));
  if (prepare('SELECT 1 FROM stall_alerts WHERE uid = ? AND day > ?').get(uid, since)) return false;
  prepare('INSERT OR IGNORE INTO stall_alerts (uid, day) VALUES (?, ?)').run(uid, today(now));
  return true;
}
