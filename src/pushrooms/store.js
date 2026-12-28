import { prepare, exec } from '../db/client.js';

export function ensurePushTables() {
  exec(`
    CREATE TABLE IF NOT EXISTS push_rooms (
      channel_id     TEXT PRIMARY KEY,
      feed_message_id TEXT,
      village        TEXT NOT NULL,
      x              INTEGER,
      y              INTEGER,
      target         INTEGER NOT NULL,
      requester      TEXT,
      travco_total   INTEGER NOT NULL DEFAULT 0,
      status         TEXT NOT NULL DEFAULT 'open',
      created_at     INTEGER DEFAULT (unixepoch()),
      closed_at      INTEGER
    )
  `);
  exec(`
    CREATE TABLE IF NOT EXISTS push_entries (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_id      TEXT NOT NULL,
      message_id      TEXT NOT NULL,
      author_id       TEXT NOT NULL,
      contributor_key TEXT NOT NULL,
      contributor_name TEXT NOT NULL,
      amount          INTEGER NOT NULL,
      created_at      INTEGER DEFAULT (unixepoch())
    )
  `);
  const cols = prepare('PRAGMA table_info(push_rooms)').all().map(c => c.name);
  if (!cols.includes('closed_by')) exec('ALTER TABLE push_rooms ADD COLUMN closed_by TEXT');
  exec('CREATE INDEX IF NOT EXISTS idx_push_entries_channel ON push_entries(channel_id)');
  exec('CREATE INDEX IF NOT EXISTS idx_push_entries_message ON push_entries(message_id)');
}

export function createRoom(row) {
  ensurePushTables();
  prepare(`INSERT OR REPLACE INTO push_rooms (channel_id, feed_message_id, village, x, y, target, requester)
           VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(row.channelId, row.feedMessageId ?? null, row.village, row.x, row.y, row.target, row.requester ?? null);
}

export function getRoom(channelId) {
  ensurePushTables();
  return prepare('SELECT * FROM push_rooms WHERE channel_id = ?').get(channelId) ?? null;
}

export function findOpenRoomByVillage(x, y, village) {
  ensurePushTables();
  if (x != null && y != null) {
    const r = prepare("SELECT * FROM push_rooms WHERE status = 'open' AND x = ? AND y = ? ORDER BY created_at DESC LIMIT 1").get(x, y);
    if (r) return r;
  }
  return prepare("SELECT * FROM push_rooms WHERE status = 'open' AND village = ? ORDER BY created_at DESC LIMIT 1").get(village) ?? null;
}

export function setTravcoTotal(channelId, total) {
  prepare('UPDATE push_rooms SET travco_total = MAX(travco_total, ?) WHERE channel_id = ?').run(total, channelId);
}

export function reopenRoom(channelId) {
  prepare("UPDATE push_rooms SET status = 'open', closed_at = NULL, closed_by = NULL WHERE channel_id = ?").run(channelId);
}

export function closedRooms() {
  ensurePushTables();
  return prepare("SELECT * FROM push_rooms WHERE status != 'open'").all();
}

// by: 'leader' for /pushes close. Old automatic closures have NULL.
export function closeRoom(channelId, by = 'leader') {
  prepare("UPDATE push_rooms SET status = 'done', closed_at = unixepoch(), closed_by = ? WHERE channel_id = ?").run(by, channelId);
}

// message.createdTimestamp (ms): when it was posted, so an edited or re-read
// message keeps counting for the day it was sent.
export function replaceEntriesForMessage(channelId, message, entries) {
  ensurePushTables();
  prepare('DELETE FROM push_entries WHERE message_id = ?').run(message.id);
  const ins = prepare(`INSERT INTO push_entries (channel_id, message_id, author_id, contributor_key, contributor_name, amount, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, unixepoch()))`);
  const createdAt = message.createdTimestamp ? Math.floor(message.createdTimestamp / 1000) : null;
  for (const e of entries) ins.run(channelId, message.id, message.authorId, e.key, e.name, e.amount, createdAt);
}

export function deleteEntriesForMessage(messageId) {
  ensurePushTables();
  return prepare('DELETE FROM push_entries WHERE message_id = ?').run(messageId).changes;
}

export function discordTotal(channelId) {
  return prepare('SELECT COALESCE(SUM(amount), 0) AS t FROM push_entries WHERE channel_id = ?').get(channelId).t;
}

// since: unix seconds or 0 for all time
export function leaderboard(since = 0, limit = 15) {
  ensurePushTables();
  return prepare(`
    SELECT contributor_key AS key, MAX(contributor_name) AS name, SUM(amount) AS total,
           COUNT(*) AS entries, COUNT(DISTINCT channel_id) AS pushes
    FROM push_entries WHERE created_at >= ?
    GROUP BY contributor_key ORDER BY total DESC LIMIT ?
  `).all(since, limit);
}

// Every logged send in one push room, oldest first (for the per-player view).
export function entriesForRoom(channelId) {
  ensurePushTables();
  return prepare(`
    SELECT contributor_key AS key, contributor_name AS name, amount, created_at
    FROM push_entries WHERE channel_id = ? ORDER BY created_at, id
  `).all(channelId);
}

export function entriesForMessage(messageId) {
  ensurePushTables();
  return prepare('SELECT contributor_key, amount FROM push_entries WHERE message_id = ? ORDER BY id').all(messageId);
}
