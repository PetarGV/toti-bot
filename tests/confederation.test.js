import test from 'node:test';
import assert from 'node:assert/strict';
import { leadershipConfig, unitConfigs } from '../src/leadership/config.js';
import { isRoomsCategoryName, isAnyRoomsCategoryName, roomsSeriesOf, planRoomUpkeep, formatRoomsReport } from '../src/leadership/rooms.js';
import { waitingForRole, formatLeadersReport } from '../src/leadership/report.js';
import { diffMaps } from '../src/mapwatch/watch.js';
import { setupTestDb, resetTables } from './helpers/testDb.js';
import { prepare } from '../src/db/client.js';
import { currentAlliancePlayers } from '../src/leadership/history.js';
import { allianceVillages } from '../src/defhelper/handler.js';
import { findPlayer } from '../src/players/card.js';
import { nearestAllies } from '../src/players/insights.js';

const env = { ALLIANCE_TAG: 'AXE', MEMBER_ROLE_NAME: 'AXE', CONFED_TAGS: 'LGN', ROOMS_CATEGORY_NAME: 'Personal rooms' };

test('CONFED_TAGS adds an alliance with its own role and rooms series', () => {
  const cfg = leadershipConfig(env);
  assert.deepEqual(cfg.allianceTags, ['AXE', 'LGN']);
  assert.deepEqual(cfg.memberRoleNames, ['AXE', 'LGN']);
  assert.deepEqual(cfg.roomsCategoryNames, ['Personal rooms', 'Personal rooms LGN']);
  const [axe, lgn] = unitConfigs(cfg);
  assert.equal(axe.primary, true);
  assert.equal(lgn.primary, false);
  assert.equal(lgn.allianceTag, 'LGN');
  assert.equal(lgn.memberRoleName, 'LGN');
  assert.equal(lgn.roomsCategoryName, 'Personal rooms LGN');
  assert.deepEqual(lgn.allianceTags, ['AXE', 'LGN']);
});

test('without CONFED_TAGS there is one alliance, as before', () => {
  const cfg = leadershipConfig({ ALLIANCE_TAG: 'AXE', ROOMS_CATEGORY_NAME: 'Personal rooms' });
  assert.deepEqual(cfg.allianceTags, ['AXE']);
  assert.equal(unitConfigs(cfg).length, 1);
  assert.equal(isRoomsCategoryName('Personal rooms AXE 2', 'Personal rooms', cfg.roomsCategoryNames), true);
});

test('LGN rooms categories are not part of the AXE series', () => {
  const bases = ['Personal rooms', 'Personal rooms LGN'];
  assert.equal(isRoomsCategoryName('Personal rooms AXE 1', 'Personal rooms', bases), true);
  assert.equal(isRoomsCategoryName('Personal rooms AXE 2', 'Personal rooms', bases), true);
  assert.equal(isRoomsCategoryName('Personal rooms LGN 1', 'Personal rooms', bases), false);
  assert.equal(isRoomsCategoryName('Personal rooms LGN 1', 'Personal rooms LGN', bases), true);
  assert.equal(isRoomsCategoryName('Personal rooms LGN', 'Personal rooms LGN', bases), true);
  assert.equal(isRoomsCategoryName('Personal rooms AXE 1', 'Personal rooms LGN', bases), false);
  assert.equal(roomsSeriesOf('🏠 personal rooms lgn 2', bases), 'Personal rooms LGN');
  assert.equal(isAnyRoomsCategoryName('Personal rooms LGN 1', bases), true);
  assert.equal(isAnyRoomsCategoryName('Applications', bases), false);
});

test('rooms upkeep skips members who already have a room in another series', () => {
  const members = [
    { id: '1', displayName: 'Both', roleNames: ['AXE', 'LGN'] },
    { id: '2', displayName: 'Newbie', roleNames: ['LGN'] },
  ];
  const plan = planRoomUpkeep({ channels: [], members, memberRoleName: 'LGN', skipIds: new Set(['1']) });
  assert.deepEqual(plan.missing.map(m => m.id), ['2']);
  assert.match(formatRoomsReport({ dateLabel: 'Sat', plan, autoCreate: true, allianceTag: 'LGN' }), /upkeep LGN/);
});

test('waiting for a role: any confederation role counts', () => {
  const members = [
    { id: '1', displayName: 'A', roleNames: ['AXE'] },
    { id: '2', displayName: 'L', roleNames: ['LGN'] },
    { id: '3', displayName: 'N', roleNames: [] },
  ];
  assert.deepEqual(waitingForRole(members, ['AXE', 'LGN']).map(m => m.id), ['3']);
  assert.deepEqual(waitingForRole(members, 'AXE').map(m => m.id), ['2', '3']);
});

test('the to-do section only shows in the main alliance report', () => {
  const comparison = { notOnDiscord: [], missingRole: [], roleButNotInGame: [], exempt: [] };
  const base = { dateLabel: 'Sun', comparison, noSitter: [], sitterChannelFound: true, growth: null, mapAgeHours: 1,
    todo: { waiting: [], roleLabel: 'AXE or LGN' } };
  assert.match(formatLeadersReport({ ...base, allianceTag: 'AXE' }), /without the AXE or LGN role/);
  assert.doesNotMatch(formatLeadersReport({ ...base, allianceTag: 'LGN', showTodo: false }), /Weekly to-do/);
});

test('map watch treats every confederation alliance as ours', () => {
  const v = (x, y, uid, player, alliance, population) => ({ x, y, uid, player, alliance, population, village: 'v', vid: x * 1000 + y });
  const prev = [v(0, 0, 1, 'A', 'AXE', 300), v(4, 4, 2, 'L', 'LGN', 300)];
  const cur = [v(0, 0, 1, 'A', 'AXE', 300), v(1, 1, 3, 'L2', 'LGN', 2), v(3, 3, 4, 'Bad', 'IMP', 2)];
  const d = diffMaps({ prev, cur, allianceTag: ['AXE', 'LGN'], cfg: { radius: 10, friendlyTags: [], dropPct: 15, dropMin: 40 } });
  assert.deepEqual(d.settled.map(s => s.player), ['Bad']);
  assert.deepEqual(d.lost.map(s => s.player), ['L']);
});

test('player lookups, def villages and neighbours cover the whole confederation', async () => {
  await setupTestDb();
  resetTables();
  const village = (id, x, uid, player, alliance, population) =>
    prepare(`INSERT INTO x_world (id, x, y, tid, vid, village, uid, player, aid, alliance, population)
             VALUES (?, ?, 0, 1, ?, 'v', ?, ?, 1, ?, ?)`).run(id, x, id, uid, player, alliance, population);
  village(1, 0, 10, 'Axeman', 'AXE', 300);
  village(2, 5, 11, 'Legion', 'LGN', 200);
  village(3, 2, 12, 'Legionary', 'IMP', 900);

  assert.deepEqual(currentAlliancePlayers(['AXE', 'LGN']).map(p => p.player), ['Axeman', 'Legion']);
  assert.deepEqual(currentAlliancePlayers('LGN').map(p => p.player), ['Legion']);
  assert.equal(allianceVillages(['AXE', 'LGN']).length, 2);
  // "legion" matches both by prefix; the confederation player wins over a bigger enemy.
  assert.equal(findPlayer('legion', ['AXE', 'LGN']).player, 'Legion');
  assert.deepEqual(nearestAllies(10, ['AXE', 'LGN']).map(n => n.player), ['Legion']);
});
