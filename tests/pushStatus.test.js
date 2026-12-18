import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPushStatus, dayKey } from '../src/pushrooms/status.js';

const room = { village: 'Twix (15|41)', target: 1000000, travco_total: 50000, status: 'open' };
const D = (iso) => Math.floor(Date.parse(iso) / 1000);

test('dayKey uses the time zone', () => {
  assert.equal(dayKey(D('2026-12-18T23:30:00Z'), 'UTC'), '2026-12-18');
  assert.equal(dayKey(D('2026-12-18T23:30:00Z'), 'Europe/Sofia'), '2026-12-19');
});

test('lists each player with per-day amounts, biggest first', () => {
  const entries = [
    { key: 'a', name: 'Anna', amount: 10000, created_at: D('2026-12-17T10:00:00Z') },
    { key: 'b', name: 'Bob', amount: 30000, created_at: D('2026-12-18T09:00:00Z') },
    { key: 'a', name: 'Anna', amount: 5000, created_at: D('2026-12-18T08:00:00Z') },
    { key: 'a', name: 'Anna', amount: 2000, created_at: D('2026-12-18T12:00:00Z') },
  ];
  const text = buildPushStatus(room, entries, null, { now: D('2026-12-18T15:00:00Z'), tz: 'UTC' });
  assert.match(text, /1\. \*\*Bob\*\* 30,000 \(1 send\): 18\.12\. 30,000/);
  assert.match(text, /2\. \*\*Anna\*\* 17,000 \(3 sends\): 17\.12\. 10,000 · 18\.12\. 7,000/);
  assert.match(text, /Recorded: \*\*97,000/);
  assert.doesNotMatch(text, /Nothing logged today/);
});

test('lists members with nothing logged today', () => {
  const entries = [
    { key: 'a', name: 'Anna', amount: 1000, created_at: D('2026-12-17T10:00:00Z') },
    { key: 'b', name: 'Bob', amount: 1000, created_at: D('2026-12-18T10:00:00Z') },
  ];
  const members = [{ id: 'a', displayName: 'Anna' }, { id: 'b', displayName: 'Bob' }, { id: 'c', displayName: 'Cleo' }];
  const text = buildPushStatus(room, entries, members, { now: D('2026-12-18T15:00:00Z'), tz: 'UTC' });
  assert.match(text, /Nothing logged today, 18\.12\. \(2\):\*\* Anna, Cleo/);
  const all = buildPushStatus(room, entries, members.slice(1, 2), { now: D('2026-12-18T15:00:00Z'), tz: 'UTC' });
  assert.match(all, /Everyone has logged a send today/);
});

test('closed push skips the today list; empty push says so', () => {
  const text = buildPushStatus({ ...room, status: 'done' }, [], [{ id: 'a', displayName: 'Anna' }]);
  assert.match(text, /\(closed\)/);
  assert.match(text, /Nobody has logged a send/);
  assert.doesNotMatch(text, /Nothing logged today/);
});

test('stays under the Discord limit', () => {
  const entries = Array.from({ length: 200 }, (_, i) => ({ key: `k${i}`, name: `Player number ${i}`, amount: 1000 + i, created_at: D('2026-12-18T10:00:00Z') }));
  assert.ok(buildPushStatus(room, entries, null).length <= 2000);
});
