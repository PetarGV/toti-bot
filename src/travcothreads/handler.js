// Travco calls: every Travco call (def call, permanent def)
// gets its own room (a text channel in the "Def calls" category) or, in
// threads mode, its own thread under its feed channel. TotiBot reposts the
// Travco message there, leaves a one-line pointer in the feed channel and
// deletes the original; follow-ups for the same village ("troops sent",
// "in-between"...) go into the same room.
import { ChannelType, PermissionFlagsBits, ComponentType, ButtonStyle, SnowflakeUtil } from 'discord.js';
import { logger } from '../utils/logger.js';
import { looseName } from '../pushrooms/handler.js';
import { classifyMessage, threadName, starterText, roomName } from './classify.js';
import { findThread, saveThread, touchThread, forgetThread, getMoved, saveMoved, allThreads } from './store.js';

function list(raw, fallback) {
  const value = raw == null || raw.trim() === '' ? fallback : raw;
  return value.split(',').map(s => s.trim()).filter(Boolean);
}

export function travcoThreadsConfig(env = process.env) {
  const mode = /^threads?$/i.test(String(env.TRAVCO_CALL_MODE ?? '').trim()) ? 'threads' : 'rooms';
  return {
    mode,
    // Push requests already get their own room (feature 'pushrooms'), so
    // #push-req is only in the list by default in threads mode. Incoming attacks
    // stay as posts in #incoming: an enemy op would open a room per village.
    channelNames: list(env.TRAVCO_THREAD_CHANNELS, mode === 'rooms' ? 'def-call,static-def' : 'def-call,static-def,push-req,incoming'),
    categoryName: (env.TRAVCO_ROOMS_CATEGORY_NAME ?? 'Def calls').trim() || 'Def calls',
    // A room with no message for this many hours is deleted (0 = never).
    deleteHours: Number.parseFloat(env.TRAVCO_ROOM_DELETE_HOURS ?? '48'),
    // A follow-up (or a repeat call for the same village) joins the thread if
    // the thread had activity within this many hours; else a new one opens.
    reuseHours: Number.parseFloat(env.TRAVCO_THREAD_REUSE_HOURS ?? '48') || 48,
    archiveMinutes: Number.parseInt(env.TRAVCO_THREAD_ARCHIVE_MINUTES ?? '4320', 10) || 4320,
  };
}

const BASE = [
  ['View Channel', PermissionFlagsBits.ViewChannel],
  ['Send Messages', PermissionFlagsBits.SendMessages],
  ['Manage Messages', PermissionFlagsBits.ManageMessages],
  ['Read Message History', PermissionFlagsBits.ReadMessageHistory],
];
const NEEDED = {
  threads: [...BASE,
    ['Create Public Threads', PermissionFlagsBits.CreatePublicThreads],
    ['Send Messages in Threads', PermissionFlagsBits.SendMessagesInThreads]],
  rooms: [...BASE, ['Manage Channels', PermissionFlagsBits.ManageChannels]],
};

export function isTravcoThreadChannel(channel, cfg = travcoThreadsConfig()) {
  if (!channel?.name || channel.type !== ChannelType.GuildText) return false;
  const name = looseName(channel.name);
  return cfg.channelNames.some(n => looseName(n) === name);
}

export function missingPermissions(channel, mode = 'threads') {
  const needed = NEEDED[mode] ?? NEEDED.threads;
  const me = channel.guild?.members?.me;
  const perms = me ? channel.permissionsFor(me) : null;
  if (!perms) return needed.map(([n]) => n);
  // Manage Channels is checked server-wide: the room goes in another category.
  return needed.filter(([n, bit]) => !(n === 'Manage Channels' ? me.permissions?.has(bit) : perms.has(bit))).map(([n]) => n);
}

// Who sees a call room: whoever sees the feed channel (so rooms of a
// leaders-only feed stay leaders-only), and they can talk there. Built from scratch so TotiBot only
// grants what it has itself.
const ROOM_ALLOW = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory];
export function roomOverwrites(feed, meId) {
  const everyoneId = feed.guild.roles.everyone.id;
  const out = [];
  let everyoneSees = false;
  for (const ow of feed.permissionOverwrites?.cache?.values() ?? []) {
    if (ow.id === meId) continue;
    const perms = feed.permissionsFor(ow.id);
    if (!perms?.has(PermissionFlagsBits.ViewChannel)) continue;
    if (ow.id === everyoneId) { everyoneSees = true; continue; }
    out.push({ id: ow.id, allow: ROOM_ALLOW });
  }
  if (!everyoneSees && feed.permissionsFor(everyoneId)?.has(PermissionFlagsBits.ViewChannel)) everyoneSees = true;
  out.unshift(everyoneSees ? { id: everyoneId, allow: ROOM_ALLOW } : { id: everyoneId, deny: [PermissionFlagsBits.ViewChannel] });
  out.push({ id: meId, allow: [...ROOM_ALLOW, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ManageChannels] });
  return out.slice(0, 100);
}

const CATEGORY_LIMIT = 50;
// First category named "Def calls" (or "Def calls 2", ...) with room left; one is created if needed.
async function roomCategory(guild, feed, cfg) {
  const base = cfg.categoryName.toLowerCase();
  const cats = [...guild.channels.cache.values()]
    .filter(c => c.type === ChannelType.GuildCategory && (c.name.toLowerCase() === base || (c.name.toLowerCase().startsWith(`${base} `) && /^\d+$/.test(c.name.slice(base.length + 1)))))
    .sort((a, b) => a.position - b.position);
  const free = cats.find(c => guild.channels.cache.filter(ch => ch.parentId === c.id).size < CATEGORY_LIMIT);
  if (free) return free;
  const me = guild.members.me;
  const cat = await guild.channels.create({
    name: cats.length ? `${cfg.categoryName} ${cats.length + 1}` : cfg.categoryName,
    type: ChannelType.GuildCategory,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: me.id, allow: [...ROOM_ALLOW, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ManageChannels] },
    ],
    reason: 'Category for Travco call rooms',
  });
  if (feed?.parent) await cat.setPosition(feed.parent.position + 1).catch(() => {});
  logger.info(`Travco rooms: created category ${cat.name}`);
  return cat;
}

// A Travco post we should move: a bot/webhook message (not TotiBot) with an embed.
export function isTravcoPost(message) {
  if (!message?.guild || (!message.author?.bot && !message.webhookId)) return false;
  if (message.author?.id && message.author.id === message.client?.user?.id) return false;
  return (message.embeds ?? []).length > 0;
}

// Copy of the message for the thread: content, embeds and link buttons
// (Travco's own buttons only work on Travco's messages).
export function repostPayload(message) {
  const rows = [];
  for (const row of message.components ?? []) {
    const links = (row.components ?? []).filter(c => c.type === ComponentType.Button && c.style === ButtonStyle.Link && c.url);
    if (links.length) rows.push({ type: ComponentType.ActionRow, components: links.map(c => ({ type: ComponentType.Button, style: ButtonStyle.Link, label: c.label ?? 'Open', url: c.url, ...(c.emoji ? { emoji: c.emoji } : {}) })) });
  }
  const files = [...(message.attachments?.values?.() ?? [])].map(a => ({ attachment: a.url, name: a.name }));
  return {
    content: message.content ? String(message.content).slice(0, 2000) : undefined,
    embeds: (message.embeds ?? []).slice(0, 10).map(e => (typeof e.toJSON === 'function' ? e.toJSON() : e)),
    components: rows.slice(0, 5),
    files,
    allowedMentions: { parse: [] }, // Travco already pinged when it posted
  };
}

const warned = new Set();
const inflight = new Map(); // message id -> promise, so create + late-embed update run once
const queues = new Map();   // channel id -> tail promise: one move at a time per channel

async function fetchThread(guild, id) {
  try { return guild.channels.cache.get(id) ?? await guild.channels.fetch(id); } catch { return null; }
}

async function threadFor(message, c, cfg, now) {
  const channel = message.channel;
  const row = findThread(channel.id, c.key, now - cfg.reuseHours * 3600);
  if (row) {
    const thread = await fetchThread(message.guild, row.thread_id);
    if (thread) {
      if (thread.archived) await thread.setArchived(false).catch(() => {});
      return { thread, row, created: false };
    }
    forgetThread(row.thread_id);
  }
  if (cfg.mode === 'rooms') {
    const category = await roomCategory(message.guild, channel, cfg);
    const room = await message.guild.channels.create({
      name: roomName(c, channel.name),
      type: ChannelType.GuildText,
      parent: category.id,
      topic: `${c.title || 'Travco call'}${c.village ? ` · ${c.village.label}` : ''} · from #${channel.name}`.slice(0, 1024),
      permissionOverwrites: roomOverwrites(channel, message.guild.members.me.id),
      reason: 'Travco call room',
    });
    const starter = await channel.send({ content: starterText(c, channel.name, { roomId: room.id }), allowedMentions: { parse: [] } });
    saveThread({ threadId: room.id, channelId: channel.id, key: c.key, starterId: starter.id, title: c.title, now });
    return { thread: room, row: null, created: true, starter };
  }
  const starter = await channel.send({ content: starterText(c, channel.name), allowedMentions: { parse: [] } });
  const thread = await starter.startThread({ name: threadName(c, channel.name), autoArchiveDuration: cfg.archiveMinutes, reason: 'Travco call thread' });
  saveThread({ threadId: thread.id, channelId: channel.id, key: c.key, starterId: starter.id, title: c.title, now });
  return { thread, row: null, created: true, starter };
}

async function move(message, cfg, { deleteOriginal = true } = {}) {
  const done = getMoved(message.id);
  if (done) return { thread: await fetchThread(message.guild, done.thread_id), repost: null, already: true };
  const c = classifyMessage(message);
  if (!c) return null;
  const missing = missingPermissions(message.channel, cfg.mode);
  if (missing.length) {
    if (!warned.has(message.channelId)) {
      warned.add(message.channelId);
      logger.warn(`Travco threads: can't move posts in #${message.channel.name}, TotiBot is missing: ${missing.join(', ')}`);
    }
    return null;
  }
  const now = Math.floor((message.createdTimestamp ?? Date.now()) / 1000);
  const { thread, row, created } = await threadFor(message, c, cfg, now);
  const repost = await thread.send(repostPayload(message));
  saveMoved({ messageId: message.id, threadId: thread.id, repostId: repost.id, now });
  const fresh = touchThread(thread.id, now);
  if (!created && fresh?.starter_id) {
    const starter = await message.channel.messages.fetch(fresh.starter_id).catch(() => null);
    const first = { title: fresh.title, village: c.village };
    if (starter) await starter.edit({ content: starterText(first, message.channel.name, { updates: Math.max(0, fresh.updates - 1), last: c, now, roomId: cfg.mode === 'rooms' ? thread.id : null }), allowedMentions: { parse: [] } }).catch(() => {});
  }
  if (deleteOriginal) await message.delete().catch(err => logger.warn(`Travco threads: couldn't delete ${message.id}: ${err.message}`));
  logger.info(`Travco ${cfg.mode}: moved ${c.kind} "${c.title}" (${c.key}) from #${message.channel.name} into ${thread.name}${created ? ' (new)' : ''}`);
  return { thread, repost, created, call: c, isThread: !!thread.isThread?.() };
}

// Moves one Travco post into its call's thread. Returns { thread, repost } or
// null if the message isn't one (or can't be moved). Safe to call more than
// once for the same message.
export function relayTravcoMessage(message, cfg = travcoThreadsConfig()) {
  if (!isTravcoPost(message) || !isTravcoThreadChannel(message.channel, cfg)) return Promise.resolve(null);
  if (inflight.has(message.id)) return inflight.get(message.id);
  const tail = queues.get(message.channelId) ?? Promise.resolve();
  const p = tail.then(() => move(message, cfg)).catch(err => { logger.error('Travco threads: move failed:', err); return null; });
  queues.set(message.channelId, p);
  inflight.set(message.id, p);
  setTimeout(() => inflight.delete(message.id), 10 * 60 * 1000).unref?.();
  return p;
}

// /leaders travco-threads: move the Travco posts already in the feed channels
// (oldest first), plus TotiBot's own replies to them.
export async function backfillTravcoThreads(guild, { limit = 100, cfg = travcoThreadsConfig() } = {}) {
  const out = [];
  const channels = [...guild.channels.cache.values()].filter(ch => isTravcoThreadChannel(ch, cfg));
  for (const channel of channels) {
    const missing = missingPermissions(channel, cfg.mode);
    if (missing.length) { out.push({ channel, moved: 0, missing }); continue; }
    const fetched = await channel.messages.fetch({ limit: Math.min(100, limit) });
    const msgs = [...fetched.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    let moved = 0;
    const threadOf = new Map();
    for (const m of msgs) {
      if (!isTravcoPost(m)) continue;
      const res = await relayTravcoMessage(m, cfg);
      if (res?.thread) { threadOf.set(m.id, res.thread); moved++; }
    }
    for (const m of msgs) {
      const ref = m.reference?.messageId;
      if (m.author?.id !== guild.client.user.id || !ref || !threadOf.has(ref)) continue;
      const thread = threadOf.get(ref);
      await thread.send({ content: m.content?.slice(0, 2000) || undefined, embeds: m.embeds.map(e => e.toJSON()), allowedMentions: { parse: [] } }).catch(() => {});
      await m.delete().catch(() => {});
    }
    out.push({ channel, moved, missing: [] });
  }
  return out;
}

// Rooms with no message for cfg.deleteHours are deleted and their pointer line
// in the feed channel says so. Threads are left alone (they auto-archive).
export async function cleanupTravcoRooms(guild, { cfg = travcoThreadsConfig(), now = Date.now() } = {}) {
  if (cfg.mode !== 'rooms' || !(cfg.deleteHours > 0)) return [];
  const deleted = [];
  for (const row of allThreads()) {
    const room = await fetchThread(guild, row.thread_id);
    if (!room) { forgetThread(row.thread_id); continue; }
    if (room.type !== ChannelType.GuildText) continue; // a thread from threads mode
    const lastMs = room.lastMessageId ? SnowflakeUtil.timestampFrom(room.lastMessageId) : row.last_at * 1000;
    if (now - Math.max(lastMs, row.last_at * 1000) < cfg.deleteHours * 3600 * 1000) continue;
    const name = room.name;
    try {
      await room.delete('Travco call room inactive');
    } catch (err) {
      logger.warn(`Travco rooms: couldn't delete #${name}: ${err.message}`);
      continue;
    }
    forgetThread(row.thread_id);
    deleted.push(name);
    const feed = guild.channels.cache.get(row.channel_id);
    const starter = row.starter_id && feed ? await feed.messages.fetch(row.starter_id).catch(() => null) : null;
    if (starter) await starter.edit({ content: `${starter.content.replace(/\s*→ <#\d+>/, '')} · room closed`.slice(0, 2000), allowedMentions: { parse: [] } }).catch(() => {});
  }
  if (deleted.length) logger.info(`Travco rooms: deleted ${deleted.length} inactive room(s): ${deleted.join(', ')}`);
  return deleted;
}
