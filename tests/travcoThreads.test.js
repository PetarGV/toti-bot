import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, ComponentType, ButtonStyle } from 'discord.js';
import { classifyEmbed, threadName, starterText, isUpdateTitle, roomName } from '../src/travcothreads/classify.js';
import { isTravcoThreadChannel, isTravcoPost, repostPayload, travcoThreadsConfig, roomOverwrites, cleanupTravcoRooms } from '../src/travcothreads/handler.js';
import { PermissionFlagsBits, SnowflakeUtil } from 'discord.js';
import { setupTestDb } from './helpers/testDb.js';
import { findThread, saveThread, touchThread, saveMoved, getMoved } from '../src/travcothreads/store.js';

const defCall = {
  title: 'New defense call',
  fields: [
    { name: 'Village', value: '(0|0) Natars' },
    { name: 'Impact time', value: '22:39:51, 16.12. - UTC+0' },
    { name: 'Troops needed', value: '10000' },
  ],
  footer: { text: 'Natars' },
};
const defSent = { title: 'Update troops sent', fields: [{ name: 'Village', value: '(0|0) Natars' }, { name: 'Total', value: '4000/10000' }], footer: { text: 'ReginaRage - Def sent: 4000' } };
const push = { title: 'New resource push', fields: [{ name: 'Village', value: '-45/-58 - 02. Amaterasu' }, { name: 'Amount', value: '150000' }] };
const pushSent = { title: 'resources sent', fields: [{ name: 'Village', value: '-45/-58 - 02. Amaterasu' }, { name: 'total sent', value: '19200/150000' }] };

test('calls and their follow-ups share a key', () => {
  const call = classifyEmbed(defCall);
  const sent = classifyEmbed(defSent);
  assert.equal(call.kind, 'call');
  assert.equal(sent.kind, 'update');
  assert.equal(call.key, '0|0');
  assert.equal(sent.key, call.key);
  assert.equal(sent.total, '4000/10000');
  assert.equal(classifyEmbed(push).key, classifyEmbed(pushSent).key);
  assert.equal(classifyEmbed(push).kind, 'call');
  assert.equal(classifyEmbed(pushSent).kind, 'update');
  assert.equal(classifyEmbed({ title: 'Something new' }).key, 't:something new');
  assert.equal(classifyEmbed({}), null);
  assert.ok(isUpdateTitle('In-between update'));
  assert.ok(!isUpdateTitle('Permanent defense'));
});

test('markdown links in the village field are read as plain text', () => {
  const c = classifyEmbed({ title: 'Update troops sent', fields: [{ name: 'Defender village', value: '[61/29 - Eros never die](https://travcotools.com/x)' }, { name: 'total sent', value: '2465/3000' }] });
  assert.equal(c.key, '61|29');
  assert.equal(c.village.name, 'Eros never die');
  assert.equal(threadName(c, 'def-call'), '🛡️ 61|29 Eros never die');
  const brackets = classifyEmbed({ title: 'New defense call', fields: [{ name: 'Village', value: '[69/49 - [01] One](https://ts8.x1.europe.travian.com/karte.php?d=1)' }] });
  assert.equal(roomName(brackets, 'def-call'), 'def-69-49-01-one');
});

test('thread names and starter lines', () => {
  assert.equal(threadName(classifyEmbed(defCall), 'def-call'), '🛡️ 0|0 Natars');
  assert.equal(threadName(classifyEmbed(push), 'push-req'), '🌾 -45|-58 02. Amaterasu');
  assert.equal(threadName(classifyEmbed({ title: 'Incoming attack', fields: [{ name: 'Target', value: '(5|6) Home' }] }), 'incoming'), '⚔️ 5|6 Home');
  const text = starterText(classifyEmbed(defCall), 'def-call', { updates: 2, last: classifyEmbed(defSent), now: 100 });
  assert.match(text, /New defense call/);
  assert.match(text, /total 4000\/10000 · 2 updates, last <t:100:R>/);
});

test('only Travco posts in the configured channels are moved', () => {
  const cfg = travcoThreadsConfig({ TRAVCO_CALL_MODE: 'threads' });
  const chan = name => ({ name, type: ChannelType.GuildText });
  assert.ok(isTravcoThreadChannel(chan('🔔def-call🔔'), cfg));
  assert.ok(isTravcoThreadChannel(chan('🌾push-req🌾'), cfg));
  assert.ok(!isTravcoThreadChannel(chan('general'), cfg));
  assert.ok(!isTravcoThreadChannel({ name: 'def-call', type: ChannelType.PublicThread }, cfg));
  const client = { user: { id: 'me' } };
  const base = { guild: {}, client, embeds: [defCall] };
  assert.ok(isTravcoPost({ ...base, author: { id: 'travco', bot: true } }));
  assert.ok(!isTravcoPost({ ...base, author: { id: 'me', bot: true } }));
  assert.ok(!isTravcoPost({ ...base, author: { id: 'u', bot: false } }));
  assert.ok(!isTravcoPost({ ...base, author: { id: 'travco', bot: true }, embeds: [] }));
});

test('repost keeps embeds and link buttons, drops pings and Travco-only buttons', () => {
  const p = repostPayload({
    content: '<@&123> def needed',
    embeds: [defCall],
    components: [{ components: [
      { type: ComponentType.Button, style: ButtonStyle.Link, label: 'Send', url: 'https://travcotools.com/x' },
      { type: ComponentType.Button, style: ButtonStyle.Primary, label: 'Join', customId: 'travco:join' },
    ] }],
    attachments: new Map(),
  });
  assert.equal(p.content, '<@&123> def needed');
  assert.deepEqual(p.allowedMentions, { parse: [] });
  assert.equal(p.embeds.length, 1);
  assert.equal(p.components.length, 1);
  assert.equal(p.components[0].components.length, 1);
  assert.equal(p.components[0].components[0].url, 'https://travcotools.com/x');
});

test('store finds the active thread for a call', async () => {
  await setupTestDb();
  saveThread({ threadId: 't1', channelId: 'c', key: '0|0', starterId: 's1', title: 'New defense call', now: 1000 });
  assert.equal(findThread('c', '0|0', 500).thread_id, 't1');
  assert.equal(findThread('c', '0|0', 1500), null);
  assert.equal(findThread('c', '1|1', 0), null);
  const row = touchThread('t1', 2000);
  assert.equal(row.updates, 1);
  assert.equal(findThread('c', '0|0', 1500).thread_id, 't1');
  saveMoved({ messageId: 'm1', threadId: 't1', repostId: 'r1', now: 2000 });
  assert.equal(getMoved('m1').repost_id, 'r1');
  assert.equal(getMoved('m2'), null);
});

test('rooms mode is the default and leaves #push-req and #incoming alone', () => {
  const cfg = travcoThreadsConfig({});
  assert.equal(cfg.mode, 'rooms');
  assert.equal(cfg.categoryName, 'Def calls');
  assert.equal(cfg.deleteHours, 48);
  const chan = name => ({ name, type: ChannelType.GuildText });
  assert.ok(isTravcoThreadChannel(chan('🔔def-call🔔'), cfg));
  assert.ok(isTravcoThreadChannel(chan('static-def'), cfg));
  assert.ok(!isTravcoThreadChannel(chan('incoming'), cfg));
  assert.ok(!isTravcoThreadChannel(chan('push-req'), cfg));
  assert.equal(travcoThreadsConfig({ TRAVCO_CALL_MODE: 'threads' }).mode, 'threads');
});

test('room names and the pointer line', () => {
  assert.equal(roomName(classifyEmbed(defCall), 'def-call'), 'def-0-0-natars');
  assert.equal(roomName(classifyEmbed({ title: 'Permanent defense', fields: [{ name: 'Village', value: '(61|29) Eros never die' }] }), 'static-def'), 'perma-61-29-eros-never-die');
  assert.equal(roomName(classifyEmbed({ title: 'Incoming attack', fields: [{ name: 'Target', value: '(5|6) Home' }] }), 'incoming'), 'incoming-5-6-home');
  assert.match(starterText(classifyEmbed(defCall), 'def-call', { roomId: '42' }), /New defense call\*\* · .*→ <#42>/);
});

test('room permissions follow who can see the feed channel', () => {
  const VIEW = PermissionFlagsBits.ViewChannel;
  const sees = new Set(['axe', 'lgn']);
  const feed = {
    guild: { roles: { everyone: { id: 'everyone' } } },
    permissionOverwrites: { cache: new Map([['everyone', { id: 'everyone' }], ['axe', { id: 'axe' }], ['lgn', { id: 'lgn' }], ['off', { id: 'off' }], ['me', { id: 'me' }]]) },
    permissionsFor: id => ({ has: bit => bit === VIEW && sees.has(id) }),
  };
  const ow = roomOverwrites(feed, 'me');
  assert.deepEqual(ow[0], { id: 'everyone', deny: [VIEW] });
  assert.deepEqual(ow.map(o => o.id), ['everyone', 'axe', 'lgn', 'me']);
  assert.ok(ow[1].allow.includes(PermissionFlagsBits.SendMessages));
  sees.add('everyone');
  assert.ok(roomOverwrites(feed, 'me')[0].allow.includes(VIEW));
});

test('inactive rooms are deleted and their pointer says so', async () => {
  await setupTestDb();
  const now = 1_800_000_000_000;
  const hour = 3600 * 1000;
  saveThread({ threadId: 'old', channelId: 'feed', key: '1|1', starterId: 's-old', title: 'New defense call', now: (now - 72 * hour) / 1000 });
  saveThread({ threadId: 'busy', channelId: 'feed', key: '2|2', starterId: 's-busy', title: 'New defense call', now: (now - 72 * hour) / 1000 });
  const deletedIds = [];
  const room = (id, lastMs) => ({ id, name: `def-${id}`, type: ChannelType.GuildText, lastMessageId: String(SnowflakeUtil.generate({ timestamp: lastMs })), delete: async () => { deletedIds.push(id); } });
  let edited = null;
  const starter = { content: '🛡️ **New defense call** · (1|1) X → <#123>', edit: async p => { edited = p.content; } };
  const channels = new Map([['old', room('old', now - 60 * hour)], ['busy', room('busy', now - 2 * hour)], ['feed', { messages: { fetch: async () => starter } }]]);
  const guild = { channels: { cache: channels, fetch: async id => channels.get(id) } };
  const out = await cleanupTravcoRooms(guild, { cfg: travcoThreadsConfig({}), now });
  assert.deepEqual(deletedIds, ['old']);
  assert.deepEqual(out, ['def-old']);
  assert.equal(edited, '🛡️ **New defense call** · (1|1) X · room closed');
  assert.equal(findThread('feed', '1|1', 0), null);
  assert.equal(findThread('feed', '2|2', 0).thread_id, 'busy');
});
