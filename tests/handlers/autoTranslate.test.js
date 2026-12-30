import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MessageFlags } from 'discord.js';
import { translateToday, handleAutoTranslate, handleAutoTranslateDelete, _resetAutoTranslate } from '../../src/handlers/autoTranslate.js';
import { needsTranslation } from '../../src/utils/translation/english.js';
import { translationCache } from '../../src/utils/translation/cache.js';
import { _resetRateLimit } from '../../src/utils/translation/rateLimit.js';

const env = { DEEPL_API_KEY: 'k', AUTO_TRANSLATE_CHANNELS: 'general-game-chat, chat-def' };
const originalFetch = globalThis.fetch;
let calls;

function mockDeepl(text, lang, status = 200) {
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ translations: [{ text, detected_source_language: lang }] }), { status });
  };
}

beforeEach(() => {
  calls = 0;
  translationCache.clear();
  _resetRateLimit();
  _resetAutoTranslate();
  mockDeepl('Can someone send troops?', 'SR');
});
afterEach(() => { globalThis.fetch = originalFetch; });

function msg(content, { id = 'm1', channel = { name: '💬general-game-chat💬' }, author = { id: 'u1' }, canSend = true, ...rest } = {}) {
  const m = {
    id, content, author, guild: {}, replies: [], deleted: 0,
    channel: { id: 'c1', isThread: () => false, permissionsFor: () => ({ has: () => canSend }), ...channel },
    async reply(p) { m.replies.push(p); return { delete: async () => { m.deleted++; } }; },
    ...rest,
  };
  return m;
}
const SERBIAN = 'da li neko moze da mi posalje trupe';

test('needsTranslation: English chat stays local, other languages do not', () => {
  for (const s of ['ok thanks', 'gg wp bro', 'I will send def in 5 min', 'need 2k praets at 43|20 asap', 'who is online now?',
    'anyone can snipe between waves', 'incoming on Twix capital, 4 waves, 21:03:11', 'sent 5000', 'lol', '43|20',
    'https://ts8.x1.europe.travian.com/karte.php?x=1&y=2', '<@123> <:axe:456>', '']) {
    assert.equal(needsTranslation(s), false, s);
  }
  for (const s of [SERBIAN, 'Wer kann mir Truppen schicken?', 'ich komme heute abend', 'может кто-нибудь помочь', 'Ще пратя войски довечера',
    'shte pratq voiski dovechera', 'Bana asker gönderir misiniz', 'merci beaucoup', 'hvem kan sende tropper i aften',
    'Kan iemand graan sturen', 'Am trimis trupe acum', 'potrzebuję surowców na jutro']) {
    assert.equal(needsTranslation(s), true, s);
  }
});

test('replies silently with the English text', async () => {
  const m = msg(SERBIAN);
  await handleAutoTranslate(m, { env });
  assert.equal(m.replies.length, 1);
  assert.equal(m.replies[0].content, '🌐 Can someone send troops?\n-# Automatic translation');
  assert.deepEqual(m.replies[0].allowedMentions, { parse: [], repliedUser: false });
  assert.ok(m.replies[0].flags & MessageFlags.SuppressNotifications);
});

test('does nothing outside listed channels, for bots, or when off', async () => {
  const cases = [
    [msg(SERBIAN, { channel: { name: 'lntn' } }), env],
    [msg(SERBIAN, { author: { id: 'b', bot: true } }), env],
    [msg(SERBIAN, { webhookId: 'w' }), env],
    [msg(SERBIAN, { canSend: false }), env],
    [msg(SERBIAN), { DEEPL_API_KEY: 'k' }],
    [msg(SERBIAN), { AUTO_TRANSLATE_CHANNELS: 'general-game-chat' }],
  ];
  for (const [m, e] of cases) {
    await handleAutoTranslate(m, { env: e });
    assert.equal(m.replies.length, 0);
  }
  assert.equal(calls, 0);
});

test('threads count as their parent channel', async () => {
  const m = msg(SERBIAN, { channel: { name: 'some topic', isThread: () => true, parent: { name: 'chat-def' } } });
  await handleAutoTranslate(m, { env });
  assert.equal(m.replies.length, 1);
});

test('rooms in a listed category are covered, other categories are not', async () => {
  const e = { DEEPL_API_KEY: 'k', AUTO_TRANSLATE_CATEGORIES: 'Def calls,Pushes' };
  const run = async (category) => {
    const m = msg(SERBIAN, { channel: { name: 'def-27-19', parent: { name: category } } });
    await handleAutoTranslate(m, { env: e });
    return m.replies.length;
  };
  assert.equal(await run('Def calls'), 1);
  assert.equal(await run('Def calls 2'), 1);
  assert.equal(await run('Pushes'), 1);
  assert.equal(await run('Personal rooms AXE 1'), 0);
  assert.equal(await run(undefined), 0);
});

test('"*" covers every channel except the listed channels and categories', async () => {
  const e = { DEEPL_API_KEY: 'k', AUTO_TRANSLATE_CHANNELS: '*', AUTO_TRANSLATE_EXCEPT: 'Personal rooms,Admin,rules' };
  const run = async (name, category, thread = false) => {
    const home = { name, parent: category ? { name: category } : null };
    const channel = thread ? { name: 'topic', isThread: () => true, parent: home } : home;
    const m = msg(SERBIAN, { channel });
    await handleAutoTranslate(m, { env: e });
    return m.replies.length;
  };
  assert.equal(await run('💩fun-spam💩', 'Non game related'), 1);
  assert.equal(await run('brand-new-room', undefined), 1);
  assert.equal(await run('ops', 'OFF⚔', true), 1);
  assert.equal(await run('lntn', 'Personal rooms AXE 1'), 0);
  assert.equal(await run('lntn', 'Personal rooms LGN 2', true), 0);
  assert.equal(await run('leadership', 'Admin'), 0);
  assert.equal(await run('‼rules‼', 'Welcome'), 0);
});

test('stays quiet when DeepL says English, changes nothing, or fails', async () => {
  mockDeepl('Zorp blarg', 'EN');
  const a = msg('zorp blarg');
  await handleAutoTranslate(a, { env });
  mockDeepl('Twix Lntn', 'DE');
  const b = msg('twix lntn');
  await handleAutoTranslate(b, { env });
  mockDeepl('', 'DE', 456);
  const c = msg(SERBIAN);
  await handleAutoTranslate(c, { env });
  assert.equal(calls, 3);
  assert.equal(a.replies.length + b.replies.length + c.replies.length, 0);
});

test('daily character limit stops sending and resets the next day', async () => {
  const e = { ...env, AUTO_TRANSLATE_DAILY_CHARS: '40' };
  const day1 = new Date('2026-12-29T10:00:00Z');
  await handleAutoTranslate(msg(SERBIAN), { env: e, now: day1 });
  await handleAutoTranslate(msg(`${SERBIAN} molim`), { env: e, now: day1 });
  assert.equal(calls, 1);
  await handleAutoTranslate(msg('moze li neko pomoci'), { env: e, now: new Date('2026-12-30T10:00:00Z') });
  assert.equal(calls, 2);
});

test('deleting the original deletes the translation once', async () => {
  const m = msg(SERBIAN);
  await handleAutoTranslate(m, { env });
  await handleAutoTranslateDelete({ id: 'm1' });
  await handleAutoTranslateDelete({ id: 'm1' });
  await handleAutoTranslateDelete({ id: 'other' });
  assert.equal(m.deleted, 1);
});

function channelWith(list) {
  const posts = [];
  return {
    posts, id: 'c1', isThread: () => false, guild: { members: { me: { id: 'bot' } } }, permissionsFor: () => ({ has: () => true }),
    messages: { fetch: async ({ before } = {}) => new Map([...list].reverse().filter(m => !before || m.id < before).slice(0, 100).map(m => [m.id, m])) },
    send: async p => { posts.push(p); },
  };
}
let nextId = 100;
const past = (content, at, extra = {}) => {
  const id = String(nextId++);
  return { id, content, createdTimestamp: Date.parse(at), author: { id: 'u1', username: 'jelic' }, member: { displayName: 'Jelic_76' }, url: `https://discord.com/channels/1/2/${id}`, ...extra };
};
const today = { env, now: new Date('2026-12-29T10:00:00Z'), timeZone: 'Europe/Sofia' };

test('translateToday puts today\'s messages in one silent post and skips them next time', async () => {
  const list = [
    past(SERBIAN, '2026-12-28T21:59:00Z'),            // 23:59 yesterday in Sofia
    past(`${SERBIAN} brate`, '2026-12-28T22:01:00Z'), // 00:01 today in Sofia
    past('who is online now?', '2026-12-29T08:00:00Z'),
    past(SERBIAN, '2026-12-29T09:09:00Z'),
  ];
  const already = past('nemoze ga izbrisati', '2026-12-29T09:20:00Z');
  list.push(already, past('🌐 It cannot', '2026-12-29T09:21:00Z', { author: { id: 'bot', bot: true }, reference: { messageId: already.id } }));
  const ch = channelWith(list);
  assert.equal(await translateToday(ch, today), 2);
  assert.equal(ch.posts.length, 1);
  assert.match(ch.posts[0].content, /^🌐 \*\*Today's messages in English\*\*\n\[00:01\]\(<https.*>\) \*\*Jelic\\_76:\*\* Can someone send troops\?\n\[11:09\]/);
  assert.ok(ch.posts[0].flags & MessageFlags.SuppressNotifications);

  list.push(past(ch.posts[0].content, '2026-12-29T10:00:00Z', { author: { id: 'bot', bot: true } }));
  assert.equal(await translateToday(ch, today), 0);
  assert.equal(ch.posts.length, 1);
});

test('translateToday reads past 100 messages and splits long posts under 2000 characters', async () => {
  mockDeepl('x'.repeat(300), 'SR');
  const list = Array.from({ length: 150 }, (_, i) => past(i < 20 ? `${SERBIAN} broj${'a'.repeat(i)}` : 'ok thanks', '2026-12-29T09:00:00Z'));
  const ch = channelWith(list);
  assert.equal(await translateToday(ch, today), 20);
  assert.ok(ch.posts.length > 1);
  assert.ok(ch.posts.every(p => p.content.length <= 2000 && p.content.startsWith('🌐')));
});

function mockClaude(answer, { status = 200, stop = 'end_turn' } = {}) {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('deepl')) { calls++; return new Response(JSON.stringify({ translations: [{ text: 'from deepl', detected_source_language: 'SL' }] })); }
    sent.push(JSON.parse(init.body));
    const body = status === 200
      ? { id: 'x', type: 'message', role: 'assistant', model: 'm', stop_reason: stop, usage: {}, content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: JSON.stringify(answer) }] }
      : { type: 'error', error: { type: 'invalid_request_error', message: 'no' } };
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return sent;
}
const claudeEnv = { ...env, ANTHROPIC_API_KEY: 'a' };

test('with an Anthropic key Claude translates, with earlier chat as context', async () => {
  const sent = mockClaude({ already_english: false, translation: "What's up, bot" });
  const at = Date.parse('2026-12-29T09:48:00Z');
  const before = [
    { id: '1', author: { username: 'old' }, content: 'too old', createdTimestamp: at - 2 * 3600_000 },
    { id: '2', author: { username: 'twix' }, content: 'incoming <b>', createdTimestamp: at - 60_000 },
    { id: '3', author: { username: 'TotiBot', bot: true }, content: '🌐 hi', createdTimestamp: at - 30_000 },
  ];
  const m = msg('desi bote', { createdTimestamp: at, member: { displayName: 'Obsession' } });
  m.channel.messages = { fetch: async () => new Map(before.map(b => [b.id, b])) };
  await handleAutoTranslate(m, { env: claudeEnv });
  assert.match(m.replies[0].content, /What's up, bot/);
  assert.equal(calls, 0);
  assert.equal(sent[0].model, 'claude-haiku-5-5');
  const prompt = sent[0].messages[0].content;
  assert.equal(prompt, '<earlier>\ntwix: incoming ‹b›\n</earlier>\n<message from="Obsession">\ndesi bote\n</message>');
});

test('Claude says already English: no reply, no DeepL, answer cached', async () => {
  const sent = mockClaude({ already_english: true, translation: '' });
  const a = msg(SERBIAN);
  await handleAutoTranslate(a, { env: claudeEnv });
  await handleAutoTranslate(a, { env: claudeEnv });
  assert.equal(a.replies.length, 0);
  assert.equal(sent.length, 1);
  assert.equal(calls, 0);
});

test('DeepL takes over when Claude errors or refuses', async () => {
  for (const opts of [{ status: 400 }, { stop: 'refusal' }, { stop: 'max_tokens' }]) {
    translationCache.clear();
    mockClaude({ already_english: false, translation: 'x' }, opts);
    const m = msg(SERBIAN);
    await handleAutoTranslate(m, { env: claudeEnv });
    assert.match(m.replies[0].content, /from deepl/);
  }
});
