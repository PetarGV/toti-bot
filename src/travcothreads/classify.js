// Works out which call a Travco feed message belongs to.
import { parseVillage } from '../pushrooms/parse.js';
import { roomNameFor } from '../leadership/rooms.js';

const INVISIBLE = /[​-‏‪-‮⁠-⁤﻿]/g;
// Strips invisible characters and markdown links ("[61/29 - Eros](https://...)" -> "61/29 - Eros").
const clean = s => String(s ?? '').replace(INVISIBLE, '').replace(/\[([^\]]*)\]\(<?https?:\/\/[^)]*>?\)/g, '$1').trim();

function fieldValue(embed, test) {
  const f = (embed?.fields ?? []).find(x => test(clean(x.name).toLowerCase()));
  return f ? clean(f.value) : null;
}

// Follow-ups ("Update troops sent", "resources sent", "In-between ...") go
// into the call's thread; anything else starts (or joins) a call.
export function isUpdateTitle(title) {
  return /\b(sent|update|updated|in-?between|cancel+ed|closed|done|finished|completed)\b/i.test(clean(title));
}

export function emojiFor(title, channelName = '') {
  const t = `${clean(title)} ${channelName}`.toLowerCase();
  if (/resource|push/.test(t)) return '🌾';
  if (/perma|static/.test(t)) return '🧱';
  if (/incoming|attack/.test(t)) return '⚔️';
  return '🛡️';
}

// -> { key, kind: 'call'|'update', village, title, total } or null
export function classifyEmbed(embed) {
  const title = clean(embed?.title ?? embed?.author?.name);
  const villageText = fieldValue(embed, n => n.includes('village') || n.includes('target'));
  const village = villageText ? parseVillage(villageText) : null;
  const total = fieldValue(embed, n => n.includes('total'));
  const kind = isUpdateTitle(title) ? 'update' : 'call';
  if (village?.x != null) return { key: `${village.x}|${village.y}`, kind, village, title, total };
  if (villageText) return { key: `v:${villageText.toLowerCase()}`, kind, village, title, total };
  if (title) return { key: `t:${title.toLowerCase().replace(/\s+/g, ' ')}`, kind, village: null, title, total };
  return null;
}

export function classifyMessage(message) {
  for (const embed of message?.embeds ?? []) {
    const c = classifyEmbed(embed);
    if (c) return c;
  }
  return null;
}

export function threadName(c, channelName) {
  const emoji = emojiFor(c.title, channelName);
  const where = c.village
    ? `${c.village.x != null ? `${c.village.x}|${c.village.y} ` : ''}${c.village.name || (c.village.x == null ? c.village.label : '')}`.trim()
    : c.title;
  return `${emoji} ${where || 'Travco'}`.slice(0, 100);
}

// Room name in the "Def calls" category: "def-61-29-eros", "perma-...", "incoming-...".
export function roomName(c, channelName = '') {
  const emoji = emojiFor(c.title, channelName);
  const prefix = { '🌾': 'push', '🧱': 'perma', '⚔️': 'incoming' }[emoji] ?? 'def';
  const where = c.village
    ? `${c.village.x != null ? `${c.village.x} ${c.village.y} ` : ''}${c.village.name || (c.village.x == null ? c.village.label : '')}`
    : c.title;
  return roomNameFor(`${prefix} ${where || 'call'}`).slice(0, 100);
}

export function starterText(c, channelName, { updates = 0, last = null, now = Math.floor(Date.now() / 1000), roomId = null } = {}) {
  const lines = [`${emojiFor(c.title, channelName)} **${c.title || 'Travco'}**${c.village ? ` · ${c.village.label}` : ''}${roomId ? ` → <#${roomId}>` : ''}`];
  const bits = [];
  if (last?.total) bits.push(`total ${last.total}`);
  if (updates) bits.push(`${updates} update${updates === 1 ? '' : 's'}, last <t:${now}:R>`);
  if (bits.length) lines.push(`-# ${bits.join(' · ')}`);
  return lines.join('\n');
}
