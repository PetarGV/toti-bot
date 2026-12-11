import test from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb, resetTables } from './helpers/testDb.js';
import { prepare, exec } from '../src/db/client.js';
import { recordAllianceSnapshot, snapshotDaysAgo, currentAlliancePlayers } from '../src/leadership/history.js';

const cfg = { allianceTag: 'AXE', historyRetainDays: 30 };

function village(id, uid, player, alliance, population) {
  prepare(`INSERT INTO x_world (id, x, y, tid, vid, village, uid, player, aid, alliance, population)
           VALUES (?, ?, 0, 1, ?, 'v', ?, ?, 1, ?, ?)`).run(id, id, id, uid, player, alliance, population);
}

test('alliance snapshots record per-player totals and look back a week', async () => {
  await setupTestDb();
  resetTables();
  try { exec('DELETE FROM alliance_pop_history'); } catch {}
  village(1, 10, 'Alpha', 'AXE', 100);
  village(2, 10, 'Alpha', 'AXE', 50);
  village(3, 11, 'Beta', 'axe', 80);
  village(4, 12, 'Enemy', 'IMP', 999);

  assert.deepEqual(currentAlliancePlayers('AXE').map(p => [p.player, p.population, p.villages]), [['Alpha', 150, 2], ['Beta', 80, 1]]);

  const weekAgo = new Date('2026-12-04T06:00:00Z');
  const now = new Date('2026-12-11T06:00:00Z');
  assert.equal(recordAllianceSnapshot(weekAgo, cfg), 2);
  assert.equal(snapshotDaysAgo(7, weekAgo), null);
  recordAllianceSnapshot(now, cfg);
  recordAllianceSnapshot(now, cfg); // same day twice replaces, no duplicates

  const base = snapshotDaysAgo(7, now);
  assert.equal(base.day, '2026-12-04');
  assert.equal(base.players.length, 2);

  recordAllianceSnapshot(new Date('2027-02-01T06:00:00Z'), cfg); // prunes > 30 days
  const days = prepare('SELECT DISTINCT day FROM alliance_pop_history ORDER BY day').all().map(r => r.day);
  assert.deepEqual(days, ['2027-02-01']);
});
