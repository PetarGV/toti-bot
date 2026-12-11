// Def calls, who could reach them, and who answered: the base for def analytics.
import { prepare, exec } from '../db/client.js';

export function ensureDefTables() {
  exec(`
    CREATE TABLE IF NOT EXISTS def_calls (
      message_id  TEXT PRIMARY KEY,
      channel_id  TEXT,
      village     TEXT,
      x           INTEGER NOT NULL,
      y           INTEGER NOT NULL,
      defender_uid INTEGER,
      defender    TEXT,
      requester   TEXT,
      impact_at   INTEGER,
      impact_text TEXT,
      needed      INTEGER,
      sent_total  INTEGER NOT NULL DEFAULT 0,
      created_at  INTEGER DEFAULT (unixepoch())
    )
  `);
  exec(`
    CREATE TABLE IF NOT EXISTS def_call_reach (
      call_id    TEXT    NOT NULL,
      uid        INTEGER NOT NULL,
      player     TEXT    NOT NULL,
      distance   REAL    NOT NULL,
      inf_sec    INTEGER NOT NULL,
      cav_sec    INTEGER NOT NULL,
      lands_inf  INTEGER,
      lands_cav  INTEGER,
      pinged     INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (call_id, uid)
    )
  `);
  exec(`
    CREATE TABLE IF NOT EXISTS def_call_responses (
      message_id TEXT PRIMARY KEY,
      call_id    TEXT,
      name       TEXT NOT NULL,
      name_key   TEXT NOT NULL,
      amount     INTEGER NOT NULL,
      created_at INTEGER DEFAULT (unixepoch())
    )
  `);
}

export function getCall(messageId) {
  ensureDefTables();
  return prepare('SELECT * FROM def_calls WHERE message_id = ?').get(messageId) ?? null;
}

export function saveCall(call, reach, pingedUids = new Set()) {
  ensureDefTables();
  prepare(`INSERT OR REPLACE INTO def_calls (message_id, channel_id, village, x, y, defender_uid, defender, requester, impact_at, impact_text, needed)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(call.messageId, call.channelId ?? null, call.village.label, call.village.x, call.village.y, call.defenderUid ?? null,
      call.defender ?? null, call.requester ?? null, call.impactAt ?? null, call.impactText ?? null, call.needed ?? null);
  prepare('DELETE FROM def_call_reach WHERE call_id = ?').run(call.messageId);
  const ins = prepare(`INSERT INTO def_call_reach (call_id, uid, player, distance, inf_sec, cav_sec, lands_inf, lands_cav, pinged)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const r of reach) {
    ins.run(call.messageId, r.uid, r.player, r.distance, r.infSec, r.cavSec,
      r.landsInf == null ? null : +r.landsInf, r.landsCav == null ? null : +r.landsCav, pingedUids.has(r.uid) ? 1 : 0);
  }
}

// Latest call for these coordinates in the last `withinSec` seconds.
export function findRecentCall(x, y, now = Math.floor(Date.now() / 1000), withinSec = 2 * 86400) {
  ensureDefTables();
  return prepare('SELECT * FROM def_calls WHERE x = ? AND y = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1')
    .get(x, y, now - withinSec) ?? null;
}

export function recordResponse({ messageId, callId, name, nameKey, amount, total }) {
  ensureDefTables();
  prepare(`INSERT OR REPLACE INTO def_call_responses (message_id, call_id, name, name_key, amount) VALUES (?, ?, ?, ?, ?)`)
    .run(messageId, callId ?? null, name, nameKey, amount);
  if (callId && total != null) prepare('UPDATE def_calls SET sent_total = MAX(sent_total, ?) WHERE message_id = ?').run(total, callId);
}

// Per call: how many could reach, how many were pinged, how many answered.
export function callStats(since = 0) {
  ensureDefTables();
  return prepare(`
    SELECT c.message_id, c.village, c.x, c.y, c.needed, c.sent_total, c.created_at,
      (SELECT COUNT(*) FROM def_call_reach r WHERE r.call_id = c.message_id AND (r.lands_inf = 1 OR r.lands_cav = 1)) AS could,
      (SELECT COUNT(*) FROM def_call_reach r WHERE r.call_id = c.message_id AND r.pinged = 1) AS pinged,
      (SELECT COUNT(DISTINCT name_key) FROM def_call_responses d WHERE d.call_id = c.message_id) AS answered
    FROM def_calls c WHERE c.created_at >= ? ORDER BY c.created_at DESC
  `).all(since);
}
