// Contributions read from the Travco def feed (def sent) and the
// weekly activity status per player, so "red two weeks running" can be seen.
import { prepare, exec } from '../db/client.js';

// activity_contrib may still hold old kind = 'push' rows. They credit the player
// who received the push, so nothing reads them.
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

export function hasContribution(messageId, kind) {
  ensureActivityTables();
  return !!prepare('SELECT 1 AS x FROM activity_contrib WHERE message_id = ? AND kind = ?').get(messageId, kind);
}

function ensureDefTotals() {
  exec(`CREATE TABLE IF NOT EXISTS activity_def_totals (call_key TEXT PRIMARY KEY, total INTEGER NOT NULL, opened_by TEXT)`);
}

// A new call for the village starts again from zero (once per call post).
export function resetDefTotal(callKey, messageId) {
  ensureDefTotals();
  const row = prepare('SELECT opened_by FROM activity_def_totals WHERE call_key = ?').get(callKey);
  if (row?.opened_by === messageId) return;
  prepare('INSERT OR REPLACE INTO activity_def_totals (call_key, total, opened_by) VALUES (?, 0, ?)').run(callKey, messageId);
}

// How much a def call's "total sent" rose since the last post about it.
export function defRise(callKey, total) {
  ensureDefTotals();
  const prev = prepare('SELECT total FROM activity_def_totals WHERE call_key = ?').get(callKey)?.total ?? 0;
  prepare(`INSERT INTO activity_def_totals (call_key, total) VALUES (?, ?)
           ON CONFLICT(call_key) DO UPDATE SET total = excluded.total`).run(callKey, total);
  // A lower total means a new call the bot didn't see open.
  return total >= prev ? total - prev : total;
}
