// Contributions read from Travco feeds (def sent, resources sent) and the
// weekly activity status per player, so "red two weeks running" can be seen.
import { prepare, exec } from '../db/client.js';

export function ensureActivityTables() {
  exec(`
    CREATE TABLE IF NOT EXISTS activity_contrib (
      message_id TEXT NOT NULL,
      kind       TEXT NOT NULL,
      name       TEXT NOT NULL,
      name_key   TEXT NOT NULL,
      amount     INTEGER NOT NULL,
      created_at INTEGER DEFAULT (unixepoch()),
      PRIMARY KEY (message_id, kind)
    )
  `);
  exec(`
    CREATE TABLE IF NOT EXISTS activity_weekly (
      week   TEXT    NOT NULL,
      uid    INTEGER NOT NULL,
      player TEXT    NOT NULL,
      status TEXT    NOT NULL,
      PRIMARY KEY (week, uid)
    )
  `);
}

// Same message seen again (edit / re-delivery) replaces, never adds.
export function recordContribution({ messageId, kind, name, nameKey, amount, createdAt }) {
  ensureActivityTables();
  prepare(`INSERT OR REPLACE INTO activity_contrib (message_id, kind, name, name_key, amount, created_at)
           VALUES (?, ?, ?, ?, ?, COALESCE(?, unixepoch()))`)
    .run(messageId, kind, name, nameKey, amount, createdAt ?? null);
}

export function contributionsSince(kind, since) {
  ensureActivityTables();
  return prepare(`SELECT name_key AS key, MAX(name) AS name, SUM(amount) AS total
                  FROM activity_contrib WHERE kind = ? AND created_at >= ? GROUP BY name_key`).all(kind, since);
}

export function saveWeeklyStatus(week, rows) {
  ensureActivityTables();
  // Per player, so each alliance of a confederation can save its own rows.
  const ins = prepare('INSERT OR REPLACE INTO activity_weekly (week, uid, player, status) VALUES (?, ?, ?, ?)');
  for (const r of rows) ins.run(week, r.uid, r.player, r.status);
}

// Status per uid from the latest stored week before `week`.
export function previousWeekStatus(week) {
  ensureActivityTables();
  const row = prepare('SELECT MAX(week) AS week FROM activity_weekly WHERE week < ?').get(week);
  if (!row?.week) return new Map();
  return new Map(prepare('SELECT uid, status FROM activity_weekly WHERE week = ?').all(row.week).map(r => [r.uid, r.status]));
}

// Daily population per uid since `fromDay` (ascending), from the map snapshots.
export function populationSeries(fromDay) {
  const rows = prepare('SELECT day, uid, population FROM alliance_pop_history WHERE day >= ? ORDER BY day').all(fromDay);
  const byUid = new Map();
  for (const r of rows) {
    const list = byUid.get(r.uid) ?? [];
    list.push({ day: r.day, population: r.population });
    byUid.set(r.uid, list);
  }
  return byUid;
}

// Last Travco "total sent" per village, to turn running totals into per-send amounts.
export function travcoDelta(villageKey, total) {
  exec(`CREATE TABLE IF NOT EXISTS activity_travco_totals (village TEXT PRIMARY KEY, total INTEGER NOT NULL)`);
  const prev = prepare('SELECT total FROM activity_travco_totals WHERE village = ?').get(villageKey)?.total ?? 0;
  prepare('INSERT OR REPLACE INTO activity_travco_totals (village, total) VALUES (?, ?)').run(villageKey, total);
  // A lower total means a new push to the same village started.
  return total >= prev ? total - prev : total;
}
