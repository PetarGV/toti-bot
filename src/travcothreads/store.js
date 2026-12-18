// Which thread each Travco call lives in, and which feed messages were moved.
import { prepare, exec } from '../db/client.js';

export function ensureTravcoThreadTables() {
  exec(`
    CREATE TABLE IF NOT EXISTS travco_threads (
      thread_id  TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL,
      call_key   TEXT NOT NULL,
      starter_id TEXT,
      title      TEXT,
      created_at INTEGER NOT NULL,
      last_at    INTEGER NOT NULL,
      updates    INTEGER NOT NULL DEFAULT 0
    )
  `);
  exec('CREATE INDEX IF NOT EXISTS idx_travco_threads_key ON travco_threads (channel_id, call_key, last_at)');
  exec(`
    CREATE TABLE IF NOT EXISTS travco_moved (
      message_id TEXT PRIMARY KEY,
      thread_id  TEXT NOT NULL,
      repost_id  TEXT,
      moved_at   INTEGER NOT NULL
    )
  `);
}

// Newest thread for this call in the channel, active since `since`.
export function findThread(channelId, key, since) {
  ensureTravcoThreadTables();
  return prepare('SELECT * FROM travco_threads WHERE channel_id = ? AND call_key = ? AND last_at >= ? ORDER BY last_at DESC LIMIT 1')
    .get(channelId, key, since) ?? null;
}

export function saveThread({ threadId, channelId, key, starterId, title, now }) {
  ensureTravcoThreadTables();
  prepare('INSERT OR REPLACE INTO travco_threads (thread_id, channel_id, call_key, starter_id, title, created_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(threadId, channelId, key, starterId ?? null, title ?? null, now, now);
}

// Records one more message in the thread; returns the fresh row.
export function touchThread(threadId, now) {
  ensureTravcoThreadTables();
  prepare('UPDATE travco_threads SET last_at = ?, updates = updates + 1 WHERE thread_id = ?').run(now, threadId);
  return prepare('SELECT * FROM travco_threads WHERE thread_id = ?').get(threadId) ?? null;
}

export function forgetThread(threadId) {
  ensureTravcoThreadTables();
  prepare('DELETE FROM travco_threads WHERE thread_id = ?').run(threadId);
}

export function getMoved(messageId) {
  ensureTravcoThreadTables();
  return prepare('SELECT * FROM travco_moved WHERE message_id = ?').get(messageId) ?? null;
}

export function saveMoved({ messageId, threadId, repostId, now }) {
  ensureTravcoThreadTables();
  prepare('INSERT OR REPLACE INTO travco_moved (message_id, thread_id, repost_id, moved_at) VALUES (?, ?, ?, ?)')
    .run(messageId, threadId, repostId ?? null, now);
}

export function allThreads() {
  ensureTravcoThreadTables();
  return prepare('SELECT * FROM travco_threads ORDER BY last_at').all();
}
