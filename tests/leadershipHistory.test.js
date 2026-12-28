import test from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb, resetTables } from './helpers/testDb.js';
import { prepare, exec } from '../src/db/client.js';
import { recordAllianceSnapshot, snapshotDaysAgo, currentAlliancePlayers } from '../src/leadership/history.js';
import { ensureTrackingTables } from '../src/players/tracking.js';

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

test('snapshots remember the alliance; older rows get it from the alliance log', async () => {
  await setupTestDb();
  resetTables();
  try { exec('DELETE FROM alliance_pop_history'); } catch {}
  ensureTrackingTables();
  exec('DELETE FROM player_alliance_log');
  village(1, 10, 'Alpha', 'AXE', 100);
  village(2, 11, 'Beta', 'LGN', 80);
  village(3, 12, 'Gamma', 'LGN', 70);
  const day = new Date('2026-12-20T06:00:00Z');
  recordAllianceSnapshot(day, { ...cfg, allianceTags: ['AXE', 'LGN'] });
  const alliances = () => Object.fromEntries(snapshotDaysAgo(7, new Date('2026-12-27T06:00:00Z')).players.map(p => [p.player, p.alliance]));
  assert.deepEqual(alliances(), { Alpha: 'AXE', Beta: 'LGN', Gamma: 'LGN' });

  exec('UPDATE alliance_pop_history SET alliance = NULL'); // rows from before the column
  const log = prepare('INSERT INTO player_alliance_log (uid, day, alliance) VALUES (?, ?, ?)');
  log.run(10, '2026-12-13', 'AXE');
  log.run(11, '2026-12-13', 'AXE');
  log.run(11, '2026-12-18', 'LGN');
  log.run(11, '2026-12-25', 'IMP'); // after the snapshot
  assert.deepEqual(alliances(), { Alpha: 'AXE', Beta: 'LGN', Gamma: null });
});
