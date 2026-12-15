import test from 'node:test';
import assert from 'node:assert/strict';
import { mapDistance, computeReach, formatDuration } from '../src/defhelper/reach.js';
import { parseImpact, parseDefCallEmbed, parseDefSentUpdate, zonedToUnix } from '../src/defhelper/parse.js';
import { formatDefCallReply, reachableIds } from '../src/defhelper/handler.js';
import { setupTestDb } from './helpers/testDb.js';
import { saveCall, findRecentCall, recordResponse, callStats } from '../src/defhelper/store.js';

test('mapDistance wraps around the 401x401 map', () => {
  assert.equal(mapDistance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
  assert.equal(mapDistance({ x: -200, y: 0 }, { x: 200, y: 0 }), 1);
});

test('parseImpact reads the usual formats', () => {
  const now = zonedToUnix({ year: 2026, month: 12, day: 11, hour: 12, minute: 0 }, 'UTC');
  assert.equal(parseImpact('<t:1765473600:F>'), 1765473600);
  assert.equal(parseImpact('2026-12-11 18:05:00', { tz: 'UTC' }), zonedToUnix({ year: 2026, month: 12, day: 11, hour: 18, minute: 5 }, 'UTC'));
  assert.equal(parseImpact('2026-12-11 18:05:00', { tz: 'Europe/Sofia' }), zonedToUnix({ year: 2026, month: 12, day: 11, hour: 16, minute: 5 }, 'UTC'));
  assert.equal(parseImpact('11.12.2026 18:05:00', { tz: 'UTC' }), zonedToUnix({ year: 2026, month: 12, day: 11, hour: 18, minute: 5 }, 'UTC'));
  assert.equal(parseImpact('in 2h 30m', { now }), now + 9000);
  assert.equal(parseImpact('13:00:00', { now, tz: 'UTC' }), now + 3600);
  assert.equal(parseImpact('11:00:00', { now, tz: 'UTC' }), now + 23 * 3600);
  assert.equal(parseImpact('soon'), null);
});

test('parseImpact reads the Travco def call format (no year, explicit UTC offset)', () => {
  const now = zonedToUnix({ year: 2026, month: 12, day: 13, hour: 20, minute: 39 }, 'UTC');
  const want = zonedToUnix({ year: 2026, month: 12, day: 16, hour: 22, minute: 39, second: 51 }, 'UTC');
  assert.equal(parseImpact('22:39:51, 16.12. - UTC+0', { now }), want);
  // explicit offset wins over TRAVIAN_TZ
  assert.equal(parseImpact('22:39:51, 16.12. - UTC+0', { now, tz: 'Europe/Sofia' }), want);
  assert.equal(parseImpact('22:39:51, 16.12. - UTC+2', { now }), want - 7200);
  assert.equal(parseImpact('22:39:51, 16.12. - UTC−1', { now }), want + 3600);
  assert.equal(parseImpact('16.12. 22:39:51', { now, tz: 'UTC' }), want);
  assert.equal(parseImpact('22:39:51, 16.12.2026', { now, tz: 'UTC' }), want);
  assert.equal(parseImpact('11.12.26 18:05', { tz: 'UTC' }), zonedToUnix({ year: 2026, month: 12, day: 11, hour: 18, minute: 5 }, 'UTC'));
  // December call landing in January rolls into next year
  assert.equal(parseImpact('01:00:00, 02.01. - UTC+0', { now }), zonedToUnix({ year: 2027, month: 1, day: 2, hour: 1, minute: 0 }, 'UTC'));
  assert.equal(parseImpact('21:00:00 UTC+0', { now }), zonedToUnix({ year: 2026, month: 12, day: 13, hour: 21, minute: 0 }, 'UTC'));
});

test('parseDefCallEmbed reads a real Travco "New defense call" embed', () => {
  const now = zonedToUnix({ year: 2026, month: 12, day: 13, hour: 20, minute: 39 }, 'UTC');
  const call = parseDefCallEmbed({ title: 'New defense call', footer: { text: 'Natars' }, fields: [
    { name: 'Village', value: '[0/0 - Natars](https://ts8.x1.europe.travian.com/karte.php?x=0&y=0)' },
    { name: 'Impact time', value: '22:39:51, 16.12. - UTC+0' },
    { name: 'Troops needed', value: '1' },
    { name: 'Note', value: 'Test' }] }, { now });
  assert.equal(call.village.x, 0);
  assert.equal(call.impactAt, zonedToUnix({ year: 2026, month: 12, day: 16, hour: 22, minute: 39, second: 51 }, 'UTC'));
  assert.equal(call.needed, 1);
  assert.equal(call.note, 'Test');
});

test('parseDefCallEmbed vs troops-sent updates', () => {
  const call = parseDefCallEmbed({ title: 'New def call', fields: [
    { name: 'Defender village', value: '-45/-58 - 02. Amaterasu' }, { name: 'Impact time', value: '<t:1765473600:F>' }, { name: 'Amount', value: '25000' }] });
  assert.equal(call.village.x, -45);
  assert.equal(call.impactAt, 1765473600);
  assert.equal(call.needed, 25000);
  const upd = { title: 'Update troops sent', fields: [{ name: 'Defender village', value: '-45/-58 - X' }, { name: 'total sent', value: '12300/25000' }] };
  assert.equal(parseDefCallEmbed(upd), null);
  assert.deepEqual(parseDefSentUpdate(upd).total, 12300);
});

test('computeReach + reply ping only those who land in time', () => {
  const now = 1_000_000;
  const villages = [
    { uid: 1, player: 'Near', tid: 3, x: 3, y: 4, village: 'a' },   // 5 fields: phalanx 7/h -> 43m
    { uid: 1, player: 'Near', tid: 3, x: 50, y: 50, village: 'b' },
    { uid: 2, player: 'Mid', tid: 3, x: 0, y: 14, village: 'c' },   // 14 fields: inf 2h, druid 52m30
    { uid: 3, player: 'Far', tid: 1, x: 0, y: 60, village: 'd' },
    { uid: 4, player: 'Owner', tid: 1, x: 1, y: 0, village: 'e' },
  ];
  const reach = computeReach({ target: { x: 0, y: 0 }, villages, impactAt: now + 3600, now, excludeUids: [4] });
  assert.deepEqual(reach.map(r => r.player), ['Near', 'Mid', 'Far']);
  assert.equal(reach[0].landsInf, true);
  assert.equal(reach[1].landsInf, false);
  assert.equal(reach[1].landsCav, true);
  assert.equal(reach[2].landsCav, false);
  const idsByUid = new Map([[1, ['d1']], [2, ['d2']], [3, ['d3']]]);
  const { text, pinged } = formatDefCallReply({ call: { village: { x: 0, y: 0, name: 'Home' }, impactAt: now + 3600 }, reach, idsByUid, ping: true, maxPings: 25 });
  assert.deepEqual([...pinged].sort(), [1, 2]);
  assert.match(text, /<@d1>/);
  assert.match(text, /<@d2>/);
  assert.doesNotMatch(text, /d3/);
  assert.equal(formatDuration(3725), '1h02');
  const noTime = formatDefCallReply({ call: { village: { x: 0, y: 0, name: '' }, impactAt: null, impactText: '??' }, reach, idsByUid, ping: true, maxPings: 25 });
  assert.equal(noTime.pinged.size, 0);
});

test('def calls and answers are stored for analytics', async () => {
  await setupTestDb();
  const call = { messageId: 'call1', village: { x: 5, y: 6, label: 'v' }, impactAt: 1, needed: 1000 };
  saveCall(call, [{ uid: 1, player: 'A', distance: 2, infSec: 60, cavSec: 30, landsInf: true, landsCav: true }], new Set([1]));
  assert.equal(findRecentCall(5, 6).message_id, 'call1');
  recordResponse({ messageId: 'r1', callId: 'call1', name: 'A', nameKey: 'a', amount: 400, total: 400 });
  const [s] = callStats(0);
  assert.deepEqual([s.could, s.pinged, s.answered, s.sent_total], [1, 1, 1, 400]);
});

test('reachableIds lists members who can land in time', () => {
  const reach = [{ uid: 1, landsInf: true }, { uid: 2, landsInf: false, landsCav: true }, { uid: 3, landsInf: false, landsCav: false }, { uid: 4, landsInf: true }];
  const ids = new Map([[1, ['a']], [2, ['b', 'c']], [3, ['d']]]);
  assert.deepEqual(reachableIds(reach, ids), ['a', 'b', 'c']);
});
