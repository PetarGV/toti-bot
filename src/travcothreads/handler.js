// Travco threads: every Travco call (def call, push request, permanent def,
// incoming attack) gets its own thread under its feed channel. TotiBot reposts
// the Travco message there and deletes the original; follow-ups for the same
// village ("troops sent", "resources sent"...) go into the same thread.
import { ChannelType, PermissionFlagsBits, ComponentType, ButtonStyle } from 'discord.js';
import { logger } from '../utils/logger.js';
import { looseName } from '../pushrooms/handler.js';
import { classifyMessage, threadName, starterText } from './classify.js';
import { findThread, saveThread, touchThread, forgetThread, getMoved, saveMoved } from './store.js';

function list(raw, fallback) {
  const value = raw == null || raw.trim() === '' ? fallback : raw;
  return value.split(',').map(s => s.trim()).filter(Boolean);
}

export function travcoThreadsConfig(env = process.env) {
  return {
    channelNames: list(env.TRAVCO_THREAD_CHANNELS, 'def-call,static-def,push-req,incoming'),
    // A follow-up (or a repeat call for the same village) joins the thread if
    // the thread had activity within this many hours; else a new one opens.
    reuseHours: Number.parseFloat(env.TRAVCO_THREAD_REUSE_HOURS ?? '48') || 48,
    archiveMinutes: Number.parseInt(env.TRAVCO_THREAD_ARCHIVE_MINUTES ?? '4320', 10) || 4320,
  };
}

const NEEDED = [
  ['View Channel', PermissionFlagsBits.ViewChannel],
  ['Send Messages', PermissionFlagsBits.SendMessages],
  ['Manage Messages', PermissionFlagsBits.ManageMessages],
  ['Create Public Threads', PermissionFlagsBits.CreatePublicThreads],
  ['Send Messages in Threads', PermissionFlagsBits.SendMessagesInThreads],
  ['Read Message History', PermissionFlagsBits.ReadMessageHistory],
];

export function isTravcoThreadChannel(channel, cfg = travcoThreadsConfig()) {
  if (!channel?.name || channel.type !== ChannelType.GuildText) return false;
  const name = looseName(channel.name);
  return cfg.channelNames.some(n => looseName(n) === name);
}

export function missingPermissions(channel) {
  const me = channel.guild?.members?.me;
  const perms = me ? channel.permissionsFor(me) : null;
  if (!perms) return NEEDED.map(([n]) => n);
  return NEEDED.filter(([, bit]) => !perms.has(bit)).map(([n]) => n);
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
  const missing = missingPermissions(message.channel);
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
    if (starter) await starter.edit({ content: starterText(first, message.channel.name, { updates: Math.max(0, fresh.updates - 1), last: c, now }), allowedMentions: { parse: [] } }).catch(() => {});
  }
  if (deleteOriginal) await message.delete().catch(err => logger.warn(`Travco threads: couldn't delete ${message.id}: ${err.message}`));
  logger.info(`Travco threads: moved ${c.kind} "${c.title}" (${c.key}) from #${message.channel.name} into ${thread.name}${created ? ' (new)' : ''}`);
  return { thread, repost, created, call: c };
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
    const missing = missingPermissions(channel);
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
