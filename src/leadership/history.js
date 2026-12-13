// Daily per-player population snapshots for the configured alliance, taken
// after every map fetch. Used by the weekly growth section of the report.

import { prepare, exec, transaction } from '../db/client.js';
import { leadershipConfig } from './config.js';

export function ensureHistoryTable() {
  exec(`
    CREATE TABLE IF NOT EXISTS alliance_pop_history (
      day        TEXT    NOT NULL,
      uid        INTEGER NOT NULL,
      player     TEXT    NOT NULL,
      population INTEGER NOT NULL,
      villages   INTEGER NOT NULL,
      PRIMARY KEY (day, uid)
    )
  `);
}

export function dayString(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

// tag: one alliance tag, or a list (confederation).
export function currentAlliancePlayers(tag) {
  const tags = [].concat(tag ?? []).map(t => String(t).toLowerCase()).filter(Boolean);
  if (!tags.length) return [];
  return prepare(`
    SELECT uid, player, MAX(alliance) AS alliance, COUNT(*) AS villages, SUM(population) AS population
    FROM x_world
    WHERE uid IS NOT NULL AND uid != 0 AND player IS NOT NULL AND player != ''
      AND LOWER(alliance) IN (${tags.map(() => '?').join(',')})
    GROUP BY uid, player
    ORDER BY LOWER(player)
  `).all(...tags);
}

export function recordAllianceSnapshot(now = new Date(), cfg = leadershipConfig()) {
  if (!cfg.allianceTag) return 0;
  ensureHistoryTable();
  const day = dayString(now);
  // Every alliance of the confederation, so growth works for all of them.
  const players = currentAlliancePlayers(cfg.allianceTags?.length ? cfg.allianceTags : cfg.allianceTag);
  const ins = prepare(`
    INSERT OR REPLACE INTO alliance_pop_history (day, uid, player, population, villages)
    VALUES (?, ?, ?, ?, ?)
  `);
  transaction(() => {
    prepare('DELETE FROM alliance_pop_history WHERE day = ?').run(day);
    for (const p of players) ins.run(day, p.uid, p.player, p.population ?? 0, p.villages ?? 0);
  })();
  const cutoff = dayString(new Date(now.getTime() - cfg.historyRetainDays * 86400_000));
  prepare('DELETE FROM alliance_pop_history WHERE day < ?').run(cutoff);
  return players.length;
}

// Latest snapshot at least `minDays` old, or null if there is none yet.
export function snapshotDaysAgo(minDays = 7, now = new Date()) {
  ensureHistoryTable();
  const target = dayString(new Date(now.getTime() - minDays * 86400_000));
  const row = prepare('SELECT MAX(day) AS day FROM alliance_pop_history WHERE day <= ?').get(target);
  if (!row?.day) return null;
  const players = prepare('SELECT uid, player, population, villages FROM alliance_pop_history WHERE day = ?').all(row.day);
  return { day: row.day, players };
}
