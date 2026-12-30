// Automatic translation: a message in another language, in one of the
// AUTO_TRANSLATE_CHANNELS or any channel of the AUTO_TRANSLATE_CATEGORIES
// (rooms opened for each call), gets a quiet reply with the English text.
// AUTO_TRANSLATE_CHANNELS="*" means every channel TotiBot can see, except the
// channels and categories in AUTO_TRANSLATE_EXCEPT.
import { MessageFlags, PermissionFlagsBits, escapeMarkdown } from 'discord.js';
import { logger } from '../utils/logger.js';
import { looseName } from '../pushrooms/handler.js';
import { DeeplError, translate } from '../utils/translation/deepl.js';
import { LruCache, cacheKeyFor, translationCache } from '../utils/translation/cache.js';
import { checkRateLimit } from '../utils/translation/rateLimit.js';
import { translateWithClaude } from '../utils/translation/claude.js';
import { needsTranslation } from '../utils/translation/english.js';

const TARGET = 'EN-GB';
const MAX_CHARS = 1500;
const MAX_REPLY = 1900;
const EARLIER_MESSAGES = 6;
const EARLIER_MAX_AGE_MS = 60 * 60_000;
const DEFAULT_MODEL = 'claude-haiku-5-5';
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
    everywhere: (env.AUTO_TRANSLATE_CHANNELS ?? '').split(',').some(c => c.trim() === '*'),
    channels: looseList(env.AUTO_TRANSLATE_CHANNELS),
    categories: looseList(env.AUTO_TRANSLATE_CATEGORIES),
    except: looseList(env.AUTO_TRANSLATE_EXCEPT),
    claudeKey: env.ANTHROPIC_API_KEY || null,
    model: (env.AUTO_TRANSLATE_MODEL ?? '').trim() || DEFAULT_MODEL,
    deeplKey: env.DEEPL_API_KEY || null,
    dailyChars: Number.isInteger(daily) && daily >= 0 ? daily : DEFAULT_DAILY_CHARS,
  };
}

function looseList(raw) {
  return (raw ?? '').split(',').map(looseName).filter(Boolean);
}

// A thread counts as part of the channel it hangs under. A category covers its
// overflow series too: "Def calls" also means "Def calls 2", and "Personal
// rooms" means "Personal rooms AXE 1".
function isListed(channel, cfg) {
  const home = channel?.isThread?.() ? channel.parent : channel;
  if (!home?.name) return false;
  const name = looseName(home.name);
  const category = home.parent?.name ?? '';
  if (cfg.everywhere) return !cfg.except.includes(name) && !inCategories(category, cfg.except, { series: true });
  return cfg.channels.includes(name) || inCategories(category, cfg.categories);
}

function inCategories(category, list, { series = false } = {}) {
  const name = looseName(category);
  if (!name) return false;
  return list.includes(name)
    || list.includes(looseName(category.replace(/\s+\d+\s*$/, '')))
    || (series && /\d\s*$/.test(category) && list.some(c => name.startsWith(c)));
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
// English, nothing changed, over a limit, or the service failed. Claude does it
// when ANTHROPIC_API_KEY is set; DeepL is the backup, or does it alone.
async function toEnglish(text, { cfg, now, name, earlier, limitUser = null }) {
  const key = cacheKeyFor(`auto:${cfg.claudeKey ? cfg.model : 'deepl'}`, text);
  let english = translationCache.get(key);
  if (english === undefined) {
    // Own bucket: automatic translations don't eat a member's /translate limit
    if (limitUser && !checkRateLimit(`auto:${limitUser}`).allowed) return null;
    if (!spend(text.length, cfg.dailyChars, now)) {
      logger.warn('auto-translate daily character limit reached:', cfg.dailyChars);
      return null;
    }
    english = await askClaude(text, { cfg, name, earlier });
    if (english === undefined) english = await askDeepl(text, cfg);
    else translationCache.set(key, english);
  }
  if (!english || english.trim().toLowerCase() === text.toLowerCase()) return null;
  return english;
}

// undefined = no answer from this service
async function askClaude(text, { cfg, name, earlier }) {
  if (!cfg.claudeKey) return undefined;
  try {
    return await translateWithClaude({ text, name, earlier: await earlier(), apiKey: cfg.claudeKey, model: cfg.model });
  } catch (err) {
    logger.warn('auto-translate Claude failure:', err.message);
    return undefined;
  }
}

async function askDeepl(text, cfg) {
  if (!cfg.deeplKey) return null;
  const key = cacheKeyFor(TARGET, text);
  let result = translationCache.get(key);
  if (!result) {
    try {
      result = await translate({ text, targetLang: TARGET, apiKey: cfg.deeplKey });
      translationCache.set(key, result);
    } catch (err) {
      if (err instanceof DeeplError) logger.warn('auto-translate DeepL failure:', err.kind, err.message);
      else logger.error('auto-translate failed:', err);
      return null;
    }
  }
  return result.detectedSourceLang.toUpperCase().startsWith('EN') ? null : result.translation;
}

const nameOf = m => m.member?.displayName ?? m.author?.username ?? '?';
const textOf = m => (m.cleanContent ?? m.content ?? '').trim();

// What was said just before, oldest first, so "da, posalji" makes sense.
function contextFrom(messages, message) {
  return messages
    .filter(m => !m.author?.bot && textOf(m) && message.createdTimestamp - m.createdTimestamp < EARLIER_MAX_AGE_MS)
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
    .slice(-EARLIER_MESSAGES)
    .map(m => ({ name: nameOf(m), text: textOf(m).slice(0, 300) }));
}

async function fetchEarlier(message) {
  try {
    return contextFrom([...(await message.channel.messages.fetch({ before: message.id, limit: EARLIER_MESSAGES * 2 })).values()], message);
  } catch (err) {
    logger.debug('auto-translate context fetch failed:', err.message);
    return [];
  }
}

export async function handleAutoTranslate(message, { env = process.env, now = new Date() } = {}) {
  const cfg = autoTranslateConfig(env);
  if ((!cfg.everywhere && !cfg.channels.length && !cfg.categories.length) || !(cfg.claudeKey || cfg.deeplKey)) return;
  if (!message.guild || message.author?.bot || message.webhookId || message.system) return;
  if (!isListed(message.channel, cfg)) return;

  // cleanContent shows names instead of raw <@id> mentions
  const text = textOf(message);
  if (!text || text.length > MAX_CHARS || !needsTranslation(message.content ?? text)) return;
  if (!canReply(message.channel)) {
    logger.warn('auto-translate cannot reply in channel:', message.channel.id);
    return;
  }

  const english = await toEnglish(text, {
    cfg, now, name: nameOf(message), earlier: () => fetchEarlier(message), limitUser: message.author.id,
  });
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
  const cfg = autoTranslateConfig(env);
  if (!cfg.claudeKey && !cfg.deeplKey) throw new Error('Neither ANTHROPIC_API_KEY nor DEEPL_API_KEY is set.');
  if (!canReply(channel)) throw new Error('TotiBot needs View Channel, Send Messages and Read Message History there.');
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
    const text = textOf(m);
    if (!text || text.length > MAX_CHARS || !needsTranslation(m.content ?? text)) continue;
    const english = await toEnglish(text, {
      cfg, now, name: nameOf(m), earlier: async () => contextFrom(messages.filter(o => o.createdTimestamp < m.createdTimestamp), m),
    });
    if (!english) continue;
    const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }).format(m.createdTimestamp);
    const name = escapeMarkdown(nameOf(m));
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
