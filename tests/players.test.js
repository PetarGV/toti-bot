import test from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb } from './helpers/testDb.js';
import { exec, prepare } from '../src/db/client.js';
import { parseCheckin } from '../src/players/checkin.js';
import { saveCheckin, addNote } from '../src/players/store.js';
import { findPlayer, collectCard, formatCard, sparkline, playerNames } from '../src/players/card.js';
import { ensureHistoryTable } from '../src/leadership/history.js';

test('parseCheckin reads the activity & sitter template', () => {
  const r = parseCheckin(`**Still playing:** yes
Hours per day - 3
Sitter 1: Jester
Sitter 2: Twix
You sit for: Bamse
Online hours: 18-23 CET
Nationality/languages: Danish, English
In Travco: yes`);
  assert.deepEqual(r.fields, {
    stillPlaying: 'yes', hoursPerDay: '3', sitter1: 'Jester', sitter2: 'Twix', sitsFor: 'Bamse',
    onlineHours: '18-23 CET', languages: 'Danish, English', inTravco: 'yes',
  });
  assert.equal(parseCheckin('hey guys sent 2k'), null);
  assert.deepEqual(parseCheckin('Still playing: yes\nSitters: A, B\nIn Travco: no').fields.sitter2, 'B');
});

test('sparkline', () => {
  assert.equal(sparkline([1, 2, 3, 4, 5, 6, 7, 8]), '▁▂▃▄▅▆▇█');
  assert.equal(sparkline([5]), '');
});

test('player card pulls map, history, check-in and notes', async () => {
  await setupTestDb();
  ensureHistoryTable();
  exec('DELETE FROM x_world'); exec('DELETE FROM alliance_pop_history');
  const ins = prepare('INSERT INTO x_world (id, x, y, tid, vid, village, uid, player, aid, alliance, population) VALUES (?, ?, ?, 3, ?, ?, ?, ?, 1, ?, ?)');
  ins.run(1, 10, 10, 1, 'Cap', 7, 'Jester', 'AXE', 600);
  ins.run(2, 12, 10, 2, 'Two', 7, 'Jester', 'AXE', 200);
  ins.run(3, 50, 50, 3, 'X', 8, 'JesterFan', 'BAD', 900);
  const now = Math.floor(Date.UTC(2026, 11, 12) / 1000);
  const day = d => new Date((now - d * 86400) * 1000).toISOString().slice(0, 10);
  const h = prepare('INSERT INTO alliance_pop_history (day, uid, player, population, villages) VALUES (?, 7, ?, ?, 2)');
  h.run(day(8), 'Jester', 700); h.run(day(2), 'Jester', 790); h.run(day(1), 'Jester', 800); h.run(day(0), 'Jester', 800);
  const p = findPlayer('jest', 'AXE');
  assert.equal(p.player, 'Jester');
  assert.equal(findPlayer('jesterf').player, 'JesterFan');
  assert.equal(playerNames('jest').length, 2);
  saveCheckin({ messageId: 'm1', uid: 7, player: 'Jester', fields: { stillPlaying: 'yes', sitter1: 'Twix' }, attachments: { count: 2, url: 'https://discord.com/channels/1/2/3' }, createdAt: now - 3600 });
  addNote({ uid: 7, player: 'Jester', authorId: 'a', authorName: 'Petar', text: 'Good pusher' });
  const card = collectCard(p, { allianceTag: 'AXE', now });
  assert.equal(card.g7, 100);
  assert.equal(card.streak, 1);
  assert.deepEqual(card.rank, { pos: 1, of: 1 });
  const text = formatCard(card, { members: [{ id: 'd1', displayName: 'Jester' }], hasRole: true, roomId: 'r1' });
  assert.match(text, /800 pop · 2 villages · #1\/1/);
  assert.match(text, /7d \+100/);
  assert.match(text, /Sitter 1: Twix/);
  assert.match(text, /2 screenshot/);
  assert.match(text, /Petar: Good pusher/);
  assert.match(text, /<#r1>/);
});
