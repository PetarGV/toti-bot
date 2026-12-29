// Automatic translation: a message in another language, in one of the
// AUTO_TRANSLATE_CHANNELS or any channel of the AUTO_TRANSLATE_CATEGORIES
// (rooms opened for each call), gets a quiet reply with the English text.
// Nothing happens anywhere else.
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { logger } from '../utils/logger.js';
import { looseName } from '../pushrooms/handler.js';
import { DeeplError, translate } from '../utils/translation/deepl.js';
import { LruCache, cacheKeyFor, translationCache } from '../utils/translation/cache.js';
import { checkRateLimit } from '../utils/translation/rateLimit.js';
import { needsTranslation } from '../utils/translation/english.js';

const TARGET = 'EN-GB';
const MAX_CHARS = 1500;
const MAX_REPLY = 1900;
const DEFAULT_DAILY_CHARS = 15_000;

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });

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

  const key = cacheKeyFor(TARGET, text);
  let result = translationCache.get(key);
  if (!result) {
    // Own bucket: automatic translations don't eat a member's /translate limit
    if (!checkRateLimit(`auto:${message.author.id}`).allowed) return;
    if (!spend(text.length, cfg.dailyChars, now)) {
      logger.warn('auto-translate daily character limit reached:', cfg.dailyChars);
      return;
    }
    try {
      result = await translate({ text, targetLang: TARGET, apiKey });
      translationCache.set(key, result);
    } catch (err) {
      if (err instanceof DeeplError) logger.warn('auto-translate DeepL failure:', err.kind, err.message);
      else logger.error('auto-translate failed:', err);
      return;
    }
  }

  const source = result.detectedSourceLang.toUpperCase();
  if (source.startsWith('EN')) return;
  if (result.translation.trim().toLowerCase() === text.toLowerCase()) return;

  try {
    const reply = await message.reply({
      content: format(result.translation, source),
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

function format(translation, source) {
  const body = translation.length > MAX_REPLY ? `${translation.slice(0, MAX_REPLY - 1)}…` : translation;
  return `🌐 ${body}\n-# Translated${source ? ` from ${languageName(source)}` : ''}`;
}

function languageName(code) {
  try { return languageNames.of(code); } catch { return code; }
}
