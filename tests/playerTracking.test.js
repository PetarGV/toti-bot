import test from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb } from './helpers/testDb.js';
import { exec, prepare } from '../src/db/client.js';
import { ensurePrevTable } from '../src/mapwatch/watch.js';
import { ensureHistoryTable } from '../src/leadership/history.js';
import { saveCheckin, ensurePlayerTables } from '../src/players/store.js';
import { findPlayer, collectCard, formatCard } from '../src/players/card.js';
import {
  ensureTrackingTables, recordMapChanges, villageLog, allianceStint, countMessage, chatActivity,
  saveWeeklyRanks, rankTrend, pickBadges, saveBadges, setPlayerFields, playerFields, parseCoords, parseCoordList, claimStallAlert,
} from '../src/players/tracking.js';
import { sitterNetwork, nearestAllies, splitNames, formatWeeklySummary } from '../src/players/insights.js';
import { findNewStalls, formatStallAlert } from '../src/jobs/playerTracking.js';
import { leadershipConfig } from '../src/leadership/config.js';

const COLS = '(id, x, y, tid, vid, village, uid, player, aid, alliance, population)';
function setMap(table, rows) {
  exec(`DELETE FROM ${table}`);
  const ins = prepare(`INSERT INTO ${table} ${COLS} VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`);
  rows.forEach((r, i) => ins.run(i + 1, r.x, r.y, r.tid ?? 1, i + 1, r.village ?? 'v', r.uid, r.player, r.alliance, r.pop ?? 100));
}
async function fresh() {
  await setupTestDb();
  ensurePrevTable(); ensureHistoryTable(); ensureTrackingTables(); ensurePlayerTables();
  for (const t of ['village_log', 'player_alliance_log', 'member_messages_daily', 'player_rank_weekly', 'player_badges', 'player_fields', 'stall_alerts', 'player_checkins', 'alliance_pop_history', 'x_world_prev']) exec(`DELETE FROM ${t}`);
}

test('village and alliance history from map diffs', async () => {
  await fresh();
  setMap('x_world', [{ x: 1, y: 1, uid: 7, player: 'Jester', alliance: 'AXE' }, { x: 5, y: 5, uid: 8, player: 'Bob', alliance: 'OLD' }]);
  recordMapChanges(new Date('2026-12-10T06:00:00Z')); // first run: everything predates tracking
  assert.equal(villageLog(7).get('1|1').how, 'before');
  assert.equal(allianceStint(8).known, false);

  // next day: Jester settles, takes Bob's village; Bob moves to AXE
  exec('INSERT INTO x_world_prev SELECT * FROM x_world');
  setMap('x_world', [
    { x: 1, y: 1, uid: 7, player: 'Jester', alliance: 'AXE' }, { x: 2, y: 3, uid: 7, player: 'Jester', alliance: 'AXE' },
    { x: 5, y: 5, uid: 7, player: 'Jester', alliance: 'AXE' }, { x: 9, y: 9, uid: 8, player: 'Bob', alliance: 'AXE' },
  ]);
  const r = recordMapChanges(new Date('2026-12-11T06:00:00Z'));
  assert.equal(r.villages, 3);
  const log = villageLog(7);
  assert.equal(log.get('2|3').how, 'settled');
  assert.equal(log.get('5|5').how, 'conquered');
  assert.equal(log.get('5|5').from_player, 'Bob');
  assert.deepEqual(allianceStint(8), { tag: 'AXE', since: '2026-12-11', known: true, from: 'OLD' });
  assert.equal(r.moves, 1);
});

test('chat activity, ranks, badges, fields, coords', async () => {
  await fresh();
  const now = Math.floor(Date.UTC(2026, 11, 12, 12) / 1000);
  for (let i = 0; i < 6; i++) countMessage('d1', now - i * 3600);
  countMessage('d1', now - 20 * 86400);
  const a = chatActivity(['d1'], now);
  assert.equal(a.d7, 6); assert.equal(a.d30, 7); assert.equal(a.level, 'active'); assert.equal(a.last, now);
  assert.equal(chatActivity([], now), null);

  saveWeeklyRanks('2026-12-06', [{ uid: 1, population: 500, push: 0, def: 0 }, { uid: 2, population: 400, push: 10, def: 0 }]);
  saveWeeklyRanks('2026-12-13', [{ uid: 1, population: 500, push: 0, def: 0 }, { uid: 2, population: 600, push: 0, def: 0 }]);
  assert.deepEqual(rankTrend(2), { week: '2026-12-13', pop: 1, contrib: 1, popChange: 1, contribChange: 0 });

  const b = pickBadges([{ uid: 1, player: 'A', push: 5, def: 0, delta: 50 }, { uid: 2, player: 'B', push: 9, def: 0, delta: 10 }]);
  assert.equal(b.pusher.uid, 2); assert.equal(b.defender, null); assert.equal(b.grower.uid, 1);
  saveBadges('2026-12-13', b);

  setPlayerFields(1, 'A', { capital: { x: 35, y: 10 }, croppers: undefined }, 'u');
  setPlayerFields(1, 'A', { capital: undefined, croppers: '15c (40|22)' }, 'u');
  assert.equal(playerFields(1).capital_x, 35); assert.equal(playerFields(1).croppers, '15c (40|22)');
  assert.deepEqual(parseCoords('(-12|34)'), { x: -12, y: 34 });
  assert.equal(parseCoords('hello'), null);
  assert.deepEqual(splitNames('Jester, Twix and Bamse'), ['Jester', 'Twix', 'Bamse']);
  assert.deepEqual(splitNames('none'), []);
});

test('card shows villages, location, neighbours, sitters, badges; stall alert once', async () => {
  await fresh();
  setMap('x_world', [
    { x: 40, y: 20, uid: 7, player: 'Jester', alliance: 'AXE', pop: 600 },
    { x: 44, y: 20, uid: 9, player: 'Twix', alliance: 'AXE', tid: 3, pop: 300 },
    { x: 80, y: 80, uid: 10, player: 'Far', alliance: 'AXE', pop: 300 },
  ]);
  recordMapChanges(new Date('2026-12-01T06:00:00Z'));
  const now = Math.floor(Date.UTC(2026, 11, 12) / 1000);
  const day = d => new Date((now - d * 86400) * 1000).toISOString().slice(0, 10);
  const h = prepare('INSERT INTO alliance_pop_history (day, uid, player, population, villages) VALUES (?, ?, ?, ?, 1)');
  for (const d of [4, 3, 2, 1, 0]) h.run(day(d), 9, 'Twix', 300);
  for (const d of [1, 0]) h.run(day(d), 7, 'Jester', 500 + (1 - d) * 100);
  saveCheckin({ messageId: 'c1', uid: 7, player: 'Jester', fields: { stillPlaying: 'yes', sitter1: 'Twix', sitsFor: 'Far' }, createdAt: now - 60 });
  setPlayerFields(7, 'Jester', { capital: { x: 40, y: 20 } }, 'u');
  saveBadges('2026-12-13', { grower: { uid: 7, player: 'Jester', amount: 100 } });

  const p = findPlayer('Jester', 'AXE');
  const card = collectCard(p, { allianceTag: 'AXE', now, core: { x: 43, y: 20 }, stallDays: 3 });
  assert.equal(card.coreDistance, 3);
  assert.equal(nearestAllies(7, 'AXE')[0].player, 'Twix');
  const net = sitterNetwork(p, { resolve: n => findPlayer(n, 'AXE'), stallDays: 3, now });
  assert.deepEqual(net.sitters.map(s => [s.name, s.inactive]), [['Twix', ['no growth 4d']]]);
  assert.equal(net.sitsFor[0].name, 'Far');
  const text = formatCard(card);
  assert.match(text, /👑 Capital \(40\|20\) 600 pop/);
  assert.match(text, /⚔️ Hammer not set/);
  assert.match(text, /Distance to core\*\* \(43\|20\): 3\.0 fields from their capital/);
  assert.match(text, /Nearest AXE to their capital:\*\* Twix 4\.0 fields, def in ~\d+m/);
  assert.doesNotMatch(text, /30 days:/);
  setPlayerFields(7, 'Jester', { hammers: parseCoordList('(44|20), 80|80') }, 'u');
  const t2 = formatCard(collectCard(p, { allianceTag: 'AXE', now, core: { x: 43, y: 20 } }));
  assert.match(t2, /⚔️ Hammer \(44\|20\) \(not theirs on the map\)/);
  assert.equal(playerFields(7).capital_x, 40);
  assert.match(text, /Sitters:\*\* Twix ⚠️ \(no growth 4d\)/);
  assert.match(text, /Fastest grower ×1/);
  assert.match(text, /since before tracking/);

  // Twix is sat by nobody but sits for Jester (reverse lookup)
  const twixNet = sitterNetwork(findPlayer('Twix', 'AXE'), { resolve: n => findPlayer(n, 'AXE'), now });
  assert.equal(twixNet.sitsFor[0].name, 'Jester');

  const cfg = { ...leadershipConfig({ ALLIANCE_TAG: 'AXE' }), stallDays: 3 };
  const stalls = findNewStalls(cfg, new Date(now * 1000));
  assert.deepEqual(stalls.map(s => [s.player, s.streak, s.sitsFor]), [['Twix', 4, ['Jester']]]);
  assert.match(formatStallAlert(stalls, 'AXE', 3), /Twix\*\* 4 days .*sitter for Jester/);
  assert.equal(findNewStalls(cfg, new Date(now * 1000 + 86400_000)).length, 0); // not again in the same stall
  assert.equal(claimStallAlert(99, 3), true);

  const summary = formatWeeklySummary({
    row: { uid: 7, player: 'Jester', population: 600, delta: 100, pct: 20, rank: 1, push: 0, def: 0, status: 'green', reasons: [], streak: 0 },
    of: 3, badges: { grower: { uid: 7, player: 'Jester', amount: 100 } }, trend: null, dateLabel: 'Sun 13 Dec', allianceTag: 'AXE',
  });
  assert.match(summary, /You earned: 🚀 \*\*Fastest grower\*\*/);
  assert.match(summary, /\+100 \(\+20\.0%\)/);
});

test('card links the room named after the player and finds members by username', async () => {
  await fresh();
  const { buildPlayerCard } = await import('../src/players/handler.js');
  const { OverwriteType, Collection } = await import('discord.js');
  exec('CREATE TABLE IF NOT EXISTS user_ign_links (discord_id TEXT, ign TEXT)');
  exec('DELETE FROM user_ign_links');
  prepare('INSERT INTO user_ign_links (discord_id, ign, source) VALUES (?, ?, ?)').run('petar', '1Clown1Wannabe', 'admin');
  setMap('x_world', [
    { x: 35, y: 10, uid: 11, player: '1Clown1Wannabe', alliance: 'AXE' },
    { x: 30, y: 10, uid: 2, player: 'GGbomb', alliance: 'AXE' },
    { x: 31, y: 10, uid: 3, player: 'SejeBN', alliance: 'AXE' },
  ]);
  const role = name => ({ name });
  const member = (id, displayName, username, roles) => ({ id, displayName, joinedTimestamp: 1, user: { username, bot: false }, roles: { cache: new Collection(roles.map(r => [r, role(r)])) } });
  const members = new Collection([
    ['petar', member('petar', 'FT Syntrax', 'ftsyntrax', ['Leader', 'AXE'])],
    ['bente', member('bente', 'Bente', 'sejebn', ['Leader', 'AXE', 'DEF🛡'])],
    ['gg', member('gg', 'GGbomb', 'ggbomb', ['AXE', 'OFF', 'DEF Commander'])],
  ]);
  const cat = { id: 'cat', name: 'Personal rooms', type: 4 };
  const room = (id, name, ow) => ({ id, name, parentId: 'cat', permissionOverwrites: { cache: new Map(ow.map(o => [o, { id: o, type: OverwriteType.Member }])) } });
  const channels = new Collection([['cat', cat], ['r-gg', room('r-gg', 'ggbomb', ['gg', 'petar'])], ['r-me', room('r-me', '1clown1wannabe', [])], ['r-b', room('r-b', 'sejebn', ['bente'])]]);
  const guild = { id: 'g-card', members: { cache: new Collection(), fetch: async () => { guild.members.cache = members; return members; } }, channels: { cache: channels } };
  const cfg = { ...leadershipConfig({ ALLIANCE_TAG: 'AXE', ROOMS_CATEGORY_NAME: 'Personal rooms', LEADER_ROLE_NAMES: 'Founder,Leader' }) };
  const petar = await buildPlayerCard(guild, '1Clown1Wannabe', cfg);
  assert.match(petar, /\*\*FT Syntrax\*\*/);
  assert.match(petar, /<#r-me>/);
  // GGbomb (OFF) is closer than Bente (DEF) but doesn't count for def
  assert.match(petar, /Nearest AXE defenders \(DEF\/Hybrid\) to their biggest village:\*\* SejeBN 4\.0 fields/);
  assert.doesNotMatch(petar, /Nearest[^\n]*GGbomb/);
  const bente = await buildPlayerCard(guild, 'SejeBN', cfg);
  assert.match(bente, /\*\*Bente\*\*/);
  assert.match(bente, /<#r-b>/);
});

test('defUids keeps DEF and Hybrid players only', async () => {
  const { defUids, hasDefRole } = await import('../src/defhelper/roles.js');
  assert.equal(hasDefRole(['DEF🛡']), true);
  assert.equal(hasDefRole(['hybrid']), true);
  assert.equal(hasDefRole(['OFF', 'DEF Commander']), false);
  const players = [{ uid: 1, player: 'Ann' }, { uid: 2, player: 'Pb37' }];
  const members = [{ id: 'a', displayName: 'Ann', roleNames: ['Hybrid'] }, { id: 'p', displayName: 'pb37', roleNames: ['OFF'] }];
  assert.deepEqual([...defUids(members, players)], [1]);
  assert.equal(defUids([{ id: 'p', displayName: 'pb37', roleNames: ['OFF'] }], players), null); // no def roles at all -> keep everyone
});
