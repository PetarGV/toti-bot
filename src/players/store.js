import { prepare, exec } from '../db/client.js';

export function ensurePlayerTables() {
  exec(`CREATE TABLE IF NOT EXISTS player_checkins (
    message_id TEXT PRIMARY KEY, uid INTEGER, player TEXT NOT NULL, discord_id TEXT, channel_id TEXT,
    fields TEXT NOT NULL, attachments TEXT, created_at INTEGER DEFAULT (unixepoch()))`);
  exec(`CREATE TABLE IF NOT EXISTS player_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER, player TEXT NOT NULL, author_id TEXT, author_name TEXT,
    text TEXT NOT NULL, created_at INTEGER DEFAULT (unixepoch()))`);
}

export function saveCheckin({ messageId, uid, player, discordId, channelId, fields, attachments = {}, createdAt }) {
  ensurePlayerTables();
  prepare(`INSERT OR REPLACE INTO player_checkins (message_id, uid, player, discord_id, channel_id, fields, attachments, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, unixepoch()))`)
    .run(messageId, uid ?? null, player, discordId ?? null, channelId ?? null, JSON.stringify(fields), JSON.stringify(attachments), createdAt ?? null);
}

export function checkinsFor(uid, player, limit = 5) {
  ensurePlayerTables();
  return prepare(`SELECT * FROM player_checkins WHERE (uid = ? OR LOWER(player) = LOWER(?)) ORDER BY created_at DESC LIMIT ?`)
    .all(uid ?? -1, player, limit)
    .map(r => ({ ...r, fields: JSON.parse(r.fields), attachments: JSON.parse(r.attachments || '{}') }));
}

export function addNote({ uid, player, authorId, authorName, text }) {
  ensurePlayerTables();
  prepare('INSERT INTO player_notes (uid, player, author_id, author_name, text) VALUES (?, ?, ?, ?, ?)')
    .run(uid ?? null, player, authorId, authorName, text);
}

export function notesFor(uid, player, limit = 5) {
  ensurePlayerTables();
  return prepare(`SELECT * FROM player_notes WHERE (uid = ? OR LOWER(player) = LOWER(?)) ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(uid ?? -1, player, limit);
}
