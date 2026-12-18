import test from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb } from './helpers/testDb.js';
import { exec } from '../src/db/client.js';
import { createRoom, getRoom, closeRoom, replaceEntriesForMessage, discordTotal, setTravcoTotal, ensurePushTables } from '../src/pushrooms/store.js';
import { closePushRoom, reopenPushRoom, reopenWronglyClosedRooms, handlePushMessage } from '../src/pushrooms/handler.js';

function fakeChannel(id, name, messages = []) {
  const reacted = [];
  const ch = {
    id, name, sent: [],
    guild: { members: { cache: new Map() } },
    async setName(n) { ch.name = n; },
    async send(p) { ch.sent.push(p); },
    messages: { fetch: async () => new Map(messages.map(m => [m.id, { ...m, react: async e => reacted.push([m.id, e]) }])) },
    reacted,
  };
  return ch;
}

async function fresh() {
  await setupTestDb();
  ensurePushTables();
  exec('DELETE FROM push_rooms'); exec('DELETE FROM push_entries');
}

test('reaching the target no longer closes the push', async () => {
  await fresh();
  createRoom({ channelId: 'r1', village: 'Spawn', x: 15, y: 41, target: 10000 });
  const channel = fakeChannel('r1', 'push-15-41-spawn');
  const replies = [];
  const message = {
    id: 'm1', guild: { members: { cache: new Map() } }, channel, channelId: 'r1', content: 'sent 20k',
    author: { id: 'u1', bot: false, username: 'anna' }, member: null,
    reply: async p => replies.push(p),
  };
  await handlePushMessage(message);
  assert.equal(getRoom('r1').status, 'open');
  assert.equal(channel.name, 'push-15-41-spawn');
  assert.equal(replies.length, 1);
  assert.doesNotMatch(channel.sent.map(s => s.content).join('\n'), /closed/i);
});

test('close and reopen by a leader; reopen counts new sends and edited messages', async () => {
  await fresh();
  createRoom({ channelId: 'r2', village: 'Spawn', x: 15, y: 41, target: 2000000 });
  // "Send 9800k" was logged, then edited to "Send 9800" while the room was closed
  replaceEntriesForMessage('r2', { id: 'typo', authorId: 'u2' }, [{ key: 'u2', name: 'Twix', amount: 9800000 }]);
  replaceEntriesForMessage('r2', { id: 'ok', authorId: 'u5' }, [{ key: 'u5', name: 'Javon', amount: 15000 }]);
  const now = Date.now();
  const channel = fakeChannel('r2', 'push-15-41-spawn', [
    { id: 'ok', content: 'Send 15k', createdTimestamp: now - 9000, author: { id: 'u5', bot: false, username: 'javon' } },
    { id: 'typo', content: 'Send 9800', createdTimestamp: now - 5000, author: { id: 'u2', bot: false, username: 'twix' } },
    { id: 'a', content: 'Send 9000', createdTimestamp: now + 5000, author: { id: 'u3', bot: false, username: 'archer' } },
    { id: 'b', content: 'thanks all', createdTimestamp: now + 6000, author: { id: 'u4', bot: false, username: 'x' } },
    { id: 'c', content: 'Added 1', createdTimestamp: now + 7000, author: { id: 'bot', bot: true } },
  ]);
  await closePushRoom(channel);
  assert.equal(getRoom('r2').status, 'done');
  assert.equal(getRoom('r2').closed_by, 'leader');
  assert.equal(channel.name, 'done-push-15-41-spawn');
  const res = await reopenPushRoom(channel);
  assert.equal(res.room.status, 'open');
  assert.equal(res.room.closed_by, null);
  assert.equal(channel.name, 'push-15-41-spawn');
  assert.equal(res.recovered, 1);
  assert.equal(res.corrected, 1);
  assert.equal(discordTotal('r2'), 15000 + 9800 + 9000);
  assert.deepEqual(channel.reacted, [['a', '✅']]);
  assert.equal(channel.sent.length, 0, 'reopen posts nothing in the room');
});

test('startup reopens rooms the old code auto-closed, not leader-closed ones', async () => {
  await fresh();
  for (const id of ['auto', 'leader', 'gone']) createRoom({ channelId: id, village: id, x: null, y: null, target: 100000 });
  replaceEntriesForMessage('auto', { id: 'big', authorId: 'u' }, [{ key: 'u', name: 'U', amount: 9800000 }]);
  closeRoom('auto', null); // what the old automatic closure left behind
  closeRoom('leader');
  closeRoom('gone', null);
  const channels = new Map(['auto', 'leader'].map(id => [id, fakeChannel(id, `done-push-${id}`)]));
  const reopened = await reopenWronglyClosedRooms({ channels: { cache: channels } });
  assert.deepEqual(reopened.map(r => r.channel.id), ['auto']);
  assert.equal(getRoom('auto').status, 'open');
  assert.equal(getRoom('leader').status, 'done');
  assert.equal(getRoom('gone').status, 'done');
  // the 9.8M message is no longer in the room's recent messages: its entry stays
  // (only messages the bot can still read are re-checked)
});
