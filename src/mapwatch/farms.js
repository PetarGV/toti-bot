// Inactive farm finder: players whose population hasn't grown for N daily
// snapshots, outside the alliance and its friends, nearest first.
import { prepare, exec } from '../db/client.js';
import { mapDistance } from '../defhelper/reach.js';

export function ensurePlayerHistory() {
  exec(`CREATE TABLE IF NOT EXISTS player_pop_history (
    day TEXT NOT NULL, uid INTEGER NOT NULL, population INTEGER NOT NULL, PRIMARY KEY (day, uid))`);
}

export function recordPlayerSnapshot(now = new Date(), keepDays = 21) {
  ensurePlayerHistory();
  const day = now.toISOString().slice(0, 10);
  prepare('DELETE FROM player_pop_history WHERE day = ?').run(day);
  exec(`INSERT INTO player_pop_history (day, uid, population)
        SELECT '${day}', uid, SUM(population) FROM x_world WHERE uid IS NOT NULL AND uid != 0 GROUP BY uid`);
  const cutoff = new Date(now.getTime() - keepDays * 86400_000).toISOString().slice(0, 10);
  prepare('DELETE FROM player_pop_history WHERE day < ?').run(cutoff);
}

// uids whose population did not grow across the last `days` snapshots
// (needs days+1 snapshots). Returns { inactive:Set, snapshots }.
export function inactiveUids(days = 3) {
  ensurePlayerHistory();
  const recent = prepare('SELECT DISTINCT day FROM player_pop_history ORDER BY day DESC LIMIT ?').all(days + 1).map(r => r.day);
  if (recent.length < days + 1) return { inactive: null, snapshots: recent.length };
  const oldest = recent[recent.length - 1];
  const rows = prepare('SELECT uid, day, population FROM player_pop_history WHERE day >= ? ORDER BY uid, day').all(oldest);
  const byUid = new Map();
  for (const r of rows) byUid.set(r.uid, [...(byUid.get(r.uid) ?? []), r.population]);
  const inactive = new Set();
  for (const [uid, pops] of byUid) {
    if (pops.length < days + 1) continue;
    if (pops.every((p, i) => i === 0 || p <= pops[i - 1])) inactive.add(uid);
  }
  return { inactive, snapshots: recent.length };
}

export function findFarms({ from, inactive, excludeTags = [], radius = 20, maxPop = 400, limit = 20 }) {
  const ex = new Set(excludeTags.map(t => t.toLowerCase()));
  const rows = prepare(`SELECT x, y, village, uid, player, alliance, population, tid FROM x_world
                        WHERE uid IS NOT NULL AND uid > 1 AND tid NOT IN (4, 5) AND population <= ?`).all(maxPop);
  return rows
    .filter(v => inactive.has(v.uid) && !ex.has(String(v.alliance ?? '').toLowerCase()))
    .map(v => ({ ...v, distance: mapDistance(from, v) }))
    .filter(v => v.distance <= radius)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit);
}
