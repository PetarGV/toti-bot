import test from 'node:test';
import assert from 'node:assert/strict';
import { diffMaps, formatMapWatch } from '../src/mapwatch/watch.js';
import { waitingForRole, formatLeadersReport } from '../src/leadership/report.js';
import { setupTestDb } from './helpers/testDb.js';
import { exec, prepare } from '../src/db/client.js';
import { recordPlayerSnapshot, inactiveUids, findFarms } from '../src/mapwatch/farms.js';

const cfg = { radius: 10, friendlyTags: ['aa'], dropPct: 15, dropMin: 40 };
const v = (x, y, uid, player, alliance, population, village = 'v') => ({ x, y, uid, player, alliance, population, village, vid: x * 1000 + y });

test('diffMaps finds settles, conquers, losses and drops', () => {
  const prev = [
    v(0, 0, 1, 'Us', 'AXE', 500), v(2, 2, 1, 'Us', 'AXE', 300), v(5, 5, 9, 'Neutral', '', 100),
    v(7, 7, 2, 'Us2', 'AXE', 200), v(100, 100, 8, 'Far', 'BAD', 50),
  ];
  const cur = [
    v(0, 0, 1, 'Us', 'AXE', 400), v(5, 5, 3, 'Enemy', 'BAD', 120), v(7, 7, 3, 'Enemy', 'BAD', 150),
    v(1, 3, 4, 'Settler', 'BAD', 2), v(3, 1, 5, 'Friend', 'AA', 2), v(100, 101, 8, 'Far', 'BAD', 2),
  ];
  const d = diffMaps({ prev, cur, allianceTag: 'AXE', cfg });
  assert.deepEqual(d.settled.map(s => s.player), ['Settler']);
  assert.deepEqual(d.conquered.map(s => `${s.x}|${s.y}`), ['5|5']);
  assert.deepEqual(d.lost.map(l => [l.x, l.how]), [[2, 'destroyed'], [7, 'conquered']]);
  assert.deepEqual(d.drops.map(x => x.delta), [-100]);
  const text = formatMapWatch({ allianceTag: 'AXE', diff: d, dateLabel: 'Fri' });
  assert.match(text, /villages lost \(2\)/);
  assert.equal(formatMapWatch({ allianceTag: 'AXE', diff: { settled: [], conquered: [], lost: [], drops: [] }, dateLabel: 'x' }), null);
});

test('weekly to-do lists members waiting for the role', () => {
  const members = [
    { displayName: 'Zed', roleNames: [], bot: false }, { displayName: 'Bot', roleNames: [], bot: true },
    { displayName: 'Ax', roleNames: ['AXE'], bot: false }, { displayName: 'Boss', roleNames: ['Leader'], bot: false },
  ];
  const waiting = waitingForRole(members, 'AXE', ['Leader']);
  assert.deepEqual(waiting.map(m => m.displayName), ['Zed']);
  const text = formatLeadersReport({
    allianceTag: 'AXE', dateLabel: 'Sun', comparison: { notOnDiscord: [], missingRole: [], roleButNotInGame: [] },
    noSitter: [], sitterChannelFound: false, growth: null, todo: { reserveChannelId: '1', sitterChannelId: '2', waiting },
  });
  assert.match(text, /<#1>: remove reservations/);
  assert.match(text, /Waiting without the AXE role \(1\): \*\*Zed\*\*/);
  assert.match(text, /<#2>/);
});

test('farm finder: inactive players nearest first', async () => {
  await setupTestDb();
  exec('DELETE FROM x_world');
  const ins = prepare('INSERT INTO x_world (id, x, y, tid, vid, village, uid, player, aid, alliance, population) VALUES (?, ?, ?, 1, ?, ?, ?, ?, 0, ?, ?)');
  const day = n => new Date(Date.UTC(2026, 11, n));
  const load = (pops) => { exec('DELETE FROM x_world'); pops.forEach(([id, x, y, uid, alliance, pop]) => ins.run(id, x, y, id, 'v', uid, `P${uid}`, alliance, pop)); };
  for (let d = 1; d <= 4; d++) {
    load([[1, 3, 0, 10, '', 100], [2, 1, 0, 11, '', 100 + d], [3, 2, 0, 12, 'AXE', 100], [4, 6, 0, 13, '', 80]]);
    recordPlayerSnapshot(day(d));
  }
  const { inactive } = inactiveUids(3);
  assert.deepEqual([...inactive].sort(), [10, 12, 13]);
  const farms = findFarms({ from: { x: 0, y: 0 }, inactive, excludeTags: ['AXE'], radius: 10 });
  assert.deepEqual(farms.map(f => f.player), ['P10', 'P13']);
});

test('villages that turn Natar are not reported as enemy conquers or settles', () => {
  const us = v(0, 0, 50, 'Us', 'AXE', 500);
  const natar = (x, y) => v(x, y, 1, 'Natars', '', 100);
  const prev = [us, v(1, 1, 9, 'Quitter', '', 100), v(2, 2, 50, 'Us', 'AXE', 200), natar(3, 3)];
  const cur = [us, natar(1, 1), natar(2, 2), v(3, 3, 7, 'Enemy', 'BAD', 100), natar(4, 4)];
  const d = diffMaps({ prev, cur, allianceTag: 'AXE', cfg });
  assert.deepEqual(d.conquered.map(c => [c.player, c.from.player]), [['Enemy', 'Natars']]);
  assert.deepEqual(d.settled, []);
  assert.deepEqual(d.lost.map(l => `${l.x}|${l.y}`), ['2|2']); // our own loss still shows
});
