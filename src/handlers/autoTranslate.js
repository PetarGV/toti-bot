// Automatic translation: a message in another language, in one of the
// AUTO_TRANSLATE_CHANNELS or any channel of the AUTO_TRANSLATE_CATEGORIES
// (rooms opened for each call), gets a quiet reply with the English text.
// Nothing happens anywhere else.
import { MessageFlags, PermissionFlagsBits, escapeMarkdown } from 'discord.js';
import { logger } from '../utils/logger.js';
import { looseName } from '../pushrooms/handler.js';
import { DeeplError, translate } from '../utils/translation/deepl.js';
import { LruCache, cacheKeyFor, translationCache } from '../utils/translation/cache.js';
import { checkRateLimit } from '../utils/translation/rateLimit.js';
import { needsTranslation } from '../utils/translation/english.js';

const TARGET = 'EN-GB';
const MAX_CHARS = 1500;
const MAX_REPLY = 1900;
const MAX_PAGES = 10;
const DEFAULT_DAILY_CHARS = 15_000;

// original message id -> our reply, so deleting the original removes both
const replies = new LruCache(500);
let usage = { day: '', chars: 0 };

export function _resetAutoTranslate() {
  replies.clear();
  usage = { day: '', chars: 0 };
}

export function autoTranslateConfig(env = process.env) {
  const daily = Number.parseInt(env.AUTO_TRANSLATE_DAILY_CHARS ?? '', 10);
  return {
    channels: looseList(env.AUTO_TRANSLATE_CHANNELS),
    categories: looseList(env.AUTO_TRANSLATE_CATEGORIES),
    dailyChars: Number.isInteger(daily) && daily >= 0 ? daily : DEFAULT_DAILY_CHARS,
  };
}

function looseList(raw) {
  return (raw ?? '').split(',').map(looseName).filter(Boolean);
}

// A thread counts as part of the channel it hangs under. A category covers its
// overflow series too: "Def calls" also means "Def calls 2".
function isListed(channel, cfg) {
  const home = channel?.isThread?.() ? channel.parent : channel;
  if (!home?.name) return false;
  if (cfg.channels.includes(looseName(home.name))) return true;
  const category = home.parent?.name;
  if (!category) return false;
  return cfg.categories.includes(looseName(category))
    || cfg.categories.includes(looseName(category.replace(/\s+\d+\s*$/, '')));
}

function canReply(channel) {
  const perms = channel.permissionsFor?.(channel.guild?.members?.me ?? null);
  if (!perms) return true;
  return perms.has(channel.isThread?.() ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages)
    && perms.has(PermissionFlagsBits.ReadMessageHistory);
}

function spend(chars, limit, now) {
  const day = now.toISOString().slice(0, 10);
  if (usage.day !== day) usage = { day, chars: 0 };
  if (usage.chars + chars > limit) return false;
  usage.chars += chars;
  return true;
}

// English text for a message, or null when there is nothing to post: already
// English, nothing changed, over a limit, or DeepL failed.
async function toEnglish(text, { cfg, apiKey, now, limitUser = null }) {
  const key = cacheKeyFor(TARGET, text);
  let result = translationCache.get(key);
  if (!result) {
    // Own bucket: automatic translations don't eat a member's /translate limit
    if (limitUser && !checkRateLimit(`auto:${limitUser}`).allowed) return null;
    if (!spend(text.length, cfg.dailyChars, now)) {
      logger.warn('auto-translate daily character limit reached:', cfg.dailyChars);
      return null;
    }
    try {
      result = await translate({ text, targetLang: TARGET, apiKey });
      translationCache.set(key, result);
    } catch (err) {
      if (err instanceof DeeplError) logger.warn('auto-translate DeepL failure:', err.kind, err.message);
      else logger.error('auto-translate failed:', err);
      return null;
    }
  }

  const source = result.detectedSourceLang.toUpperCase();
  if (source.startsWith('EN')) return null;
  if (result.translation.trim().toLowerCase() === text.toLowerCase()) return null;
  return result.translation;
}

export async function handleAutoTranslate(message, { env = process.env, now = new Date() } = {}) {
  const cfg = autoTranslateConfig(env);
  const apiKey = env.DEEPL_API_KEY;
  if ((!cfg.channels.length && !cfg.categories.length) || !apiKey) return;
  if (!message.guild || message.author?.bot || message.webhookId || message.system) return;
  if (!isListed(message.channel, cfg)) return;

  // cleanContent shows names instead of raw <@id> mentions
  const text = (message.cleanContent ?? message.content ?? '').trim();
  if (!text || text.length > MAX_CHARS || !needsTranslation(message.content ?? text)) return;
  if (!canReply(message.channel)) {
    logger.warn('auto-translate cannot reply in channel:', message.channel.id);
    return;
  }

  const english = await toEnglish(text, { cfg, apiKey, now, limitUser: message.author.id });
  if (!english) return;

  try {
    const reply = await message.reply({
      content: format(english),
      allowedMentions: { parse: [], repliedUser: false },
      flags: MessageFlags.SuppressNotifications | MessageFlags.SuppressEmbeds,
    });
    replies.set(message.id, reply);
  } catch (err) {
    logger.warn('auto-translate reply failed:', err);
  }
}

export async function handleAutoTranslateDelete(message) {
  const reply = replies.get(message.id);
  if (!reply) return;
  replies.delete(message.id);
  try {
    await reply.delete();
  } catch (err) {
    logger.warn('auto-translate reply delete failed:', err);
  }
}

// No source language here: DeepL mixes up close ones (it calls Serbian
// Slovenian), and a wrong label is worse than none.
function format(translation) {
  const body = translation.length > MAX_REPLY ? `${translation.slice(0, MAX_REPLY - 1)}…` : translation;
  return `🌐 ${body}\n-# Automatic translation`;
}

// /leaders translate-today: English for the messages already posted today in
// one channel, as one silent post instead of a reply under each. Messages the
// bot translated before (a reply, or a line in an earlier post) are skipped.
export async function translateToday(channel, { env = process.env, now = new Date(), timeZone = 'UTC' } = {}) {
  const apiKey = env.DEEPL_API_KEY;
  if (!apiKey) throw new Error('DEEPL_API_KEY is not set.');
  if (!canReply(channel)) throw new Error('TotiBot needs View Channel, Send Messages and Read Message History there.');
  const cfg = autoTranslateConfig(env);
  const dayOf = ts => new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(ts);
  const today = dayOf(now);

  const messages = [];
  for (let before, page = 0; page < MAX_PAGES; page++) {
    const batch = [...(await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) })).values()];
    messages.push(...batch.filter(m => dayOf(m.createdTimestamp) === today));
    const oldest = batch.at(-1);
    if (batch.length < 100 || dayOf(oldest.createdTimestamp) !== today) break;
    before = oldest.id;
  }
  messages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);

  const me = channel.guild?.members?.me?.id;
  const done = new Set();
  for (const m of messages) {
    if (m.author?.id !== me || !m.content?.startsWith('🌐')) continue;
    if (m.reference?.messageId) done.add(m.reference.messageId);
    for (const [, id] of m.content.matchAll(/\/(\d+)>?\)/g)) done.add(id);
  }

  const lines = [];
  for (const m of messages) {
    if (m.author?.bot || m.webhookId || m.system || done.has(m.id)) continue;
    const text = (m.cleanContent ?? m.content ?? '').trim();
    if (!text || text.length > MAX_CHARS || !needsTranslation(m.content ?? text)) continue;
    const english = await toEnglish(text, { cfg, apiKey, now });
    if (!english) continue;
    const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }).format(m.createdTimestamp);
    const name = escapeMarkdown(m.member?.displayName ?? m.author.username ?? '?');
    lines.push(`[${time}](<${m.url}>) **${name}:** ${english.replace(/\s*\n\s*/g, ' ')}`.slice(0, MAX_REPLY));
  }

  for (const content of chunk(lines, "🌐 **Today's messages in English**")) {
    await channel.send({ content, allowedMentions: { parse: [] }, flags: MessageFlags.SuppressNotifications | MessageFlags.SuppressEmbeds });
  }
  return lines.length;
}

// Every post starts with 🌐, so a later run recognises its lines.
function chunk(lines, title) {
  const posts = [];
  for (const line of lines) {
    const last = posts.at(-1);
    if (last !== undefined && last.length + 1 + line.length <= 2000) posts[posts.length - 1] = `${last}\n${line}`;
    else posts.push(`${posts.length ? '🌐' : title}\n${line}`);
  }
  return posts;
}
