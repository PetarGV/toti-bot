import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, parseSentLine, parseSentMessage, parseTravcoEmbed, parseVillage } from '../src/pushrooms/parse.js';
import { resolveContributor, totalsLine } from '../src/pushrooms/handler.js';
import { setupTestDb } from './helpers/testDb.js';
import { exec } from '../src/db/client.js';
import { createRoom, replaceEntriesForMessage, deleteEntriesForMessage, discordTotal, leaderboard, findOpenRoomByVillage, setTravcoTotal, getRoom, ensurePushTables } from '../src/pushrooms/store.js';

test('parseAmount handles separators and suffixes', () => {
  assert.equal(parseAmount('150000'), 150000);
  assert.equal(parseAmount('1,000,000'), 1000000);
  assert.equal(parseAmount('137 000'), 137000);
  assert.equal(parseAmount('7.581'), 7581);
  assert.equal(parseAmount('2k'), 2000);
  assert.equal(parseAmount('1.5k'), 1500);
  assert.equal(parseAmount('1m'), 1000000);
  assert.equal(parseAmount('abc'), null);
});

test('parseSentLine understands the common ways of saying it', () => {
  const cases = {
    '2k sent': [2000, null],
    'sent 2000': [2000, null],
    'Sent 14250': [14250, null],
    '2000 from Jester': [2000, 'Jester'],
    'Jester sent 2.5k': [2500, 'Jester'],
    'Diavolo sent 137 000': [137000, 'Diavolo'],
    'I sent 3k': [3000, null],
    '+5000': [5000, null],
    '11200': [11200, null],
    'pushed 15k to -8/-65': [15000, null],
    'Sent ‭‭7,581‬': [7581, null],
  };
  for (const [text, [amount, name]] of Object.entries(cases)) {
    assert.deepEqual(parseSentLine(text), { amount, name }, text);
  }
  for (const text of ['will send 50k tomorrow', 'need 20k more at 10|20', 'thanks guys', 'sent 2k and 3k']) {
    assert.equal(parseSentLine(text), null, text);
  }
  assert.equal(parseSentMessage('sent 2k\nJester sent 1k').length, 2);
});

test('parseTravcoEmbed reads request and sent feeds', () => {
  const req = parseTravcoEmbed({ title: 'New resource push', fields: [{ name: 'Village', value: '-45/-58 - 02. Amaterasu' }, { name: 'Amount', value: '150000' }], footer: { text: 'Reaperstar' } });
  assert.equal(req.kind, 'request');
  assert.equal(req.amount, 150000);
  assert.deepEqual([req.village.x, req.village.y, req.village.name], [-45, -58, '02. Amaterasu']);
  assert.equal(req.requester, 'Reaperstar');
  const sent = parseTravcoEmbed({ title: 'resources sent', fields: [{ name: 'Village', value: '-124/-95 - Darth Zannah' }, { name: 'total sent', value: '19200/1000000' }, { name: 'Fill percentage', value: '2%' }] });
  assert.deepEqual([sent.kind, sent.total, sent.target], ['sent', 19200, 1000000]);
  assert.equal(parseTravcoEmbed({ title: 'Incoming attack', fields: [] }), null);
  assert.deepEqual([parseVillage('(12|-3) Home').x, parseVillage('(12|-3) Home').y], [12, -3]);
});

test('a linked village gives a clean name, also with brackets in it', () => {
  const link = 'https://ts8.x1.europe.travian.com/karte.php?d=76869';
  const req = parseTravcoEmbed({ title: 'New resource push', fields: [{ name: 'Village', value: `[77/9 - DEATH PARADE](${link})` }, { name: 'Amount', value: '2000000' }] });
  assert.deepEqual(req.village, { x: 77, y: 9, name: 'DEATH PARADE', label: '77/9 - DEATH PARADE' });
  assert.equal(parseVillage(`[69/49 - [01] One](${link})`).name, '[01] One');
  assert.equal(parseVillage('69/49 - [01] One').name, '[01] One');
});

test('resolveContributor credits named members, else the author', () => {
  const members = [{ id: '1', displayName: 'Jester' }, { id: '2', displayName: 'Utto I PLOP' }];
  const author = { id: '9', displayName: 'Petar' };
  assert.deepEqual(resolveContributor(null, author, members), { key: '9', name: 'Petar' });
  assert.deepEqual(resolveContributor('jester', author, members), { key: '1', name: 'Jester' });
  assert.deepEqual(resolveContributor('PLOP', author, members), { key: '2', name: 'Utto I PLOP' });
  assert.deepEqual(resolveContributor('Diavolo', author, members), { key: 'name:diavolo', name: 'Diavolo' });
});

test('push store tallies entries, edits, deletes and the leaderboard', async () => {
  await setupTestDb();
  ensurePushTables();
  exec('DELETE FROM push_entries'); exec('DELETE FROM push_rooms');
  createRoom({ channelId: 'c1', village: '-8/-65 - 000', x: -8, y: -65, target: 100000 });
  assert.equal(findOpenRoomByVillage(-8, -65, 'x').channel_id, 'c1');
  replaceEntriesForMessage('c1', { id: 'm1', authorId: 'a' }, [{ key: 'a', name: 'A', amount: 20000 }]);
  replaceEntriesForMessage('c1', { id: 'm2', authorId: 'a' }, [{ key: 'b', name: 'B', amount: 5000 }]);
  replaceEntriesForMessage('c1', { id: 'm1', authorId: 'a' }, [{ key: 'a', name: 'A', amount: 25000 }]); // edit
  assert.equal(discordTotal('c1'), 30000);
  assert.equal(deleteEntriesForMessage('m2'), 1);
  assert.equal(discordTotal('c1'), 25000);
  setTravcoTotal('c1', 10000);
  setTravcoTotal('c1', 5000); // never goes down
  const room = getRoom('c1');
  assert.equal(room.travco_total, 10000);
  assert.match(totalsLine(room, 25000), /35,000 \/ 100,000\*\* \(35%\)/);
  assert.deepEqual(leaderboard(0).map(r => [r.name, r.total]), [['A', 25000]]);
});

test('feed channel matches names with emoji', async () => {
  const { isFeedChannel } = await import('../src/pushrooms/handler.js');
  assert.equal(isFeedChannel({ name: '🌾push-req🌾' }, { feedChannelName: 'push-req' }), true);
  assert.equal(isFeedChannel({ name: 'push-requests-old' }, { feedChannelName: 'push-req' }), false);
});

test('entries keep the day the message was posted', async () => {
  await setupTestDb();
  ensurePushTables();
  exec('DELETE FROM push_entries');
  const posted = 1_760_000_000;
  replaceEntriesForMessage('c1', { id: 'm9', authorId: 'a', createdTimestamp: posted * 1000 }, [{ key: 'a', name: 'A', amount: 100 }]);
  assert.equal(leaderboard(posted).length, 1);
  assert.equal(leaderboard(posted + 1).length, 0);
});
