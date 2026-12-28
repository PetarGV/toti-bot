import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSitterOwners, playersWithoutSitter, compareDiscordToGame, growthSince,
  formatLeadersReport, chunkMessage,
} from '../src/leadership/report.js';
import { planRoomUpkeep, roomNameFor, formatRoomsReport } from '../src/leadership/rooms.js';
import { leadershipConfig } from '../src/leadership/config.js';

const players = [
  { uid: 1, player: '1Clown1Wannabe', villages: 3, population: 900 },
  { uid: 2, player: 'Annie-Case', villages: 1, population: 300 },
  { uid: 3, player: 'Utto I PLOP', villages: 2, population: 500 },
  { uid: 4, player: 'Ghost', villages: 1, population: 100 },
];

const m = (id, displayName, roleNames = ['AXE'], bot = false) => ({ id, displayName, roleNames, bot });

test('parseSitterOwners reads the owner part of each line', () => {
  const text = [
    '**1Clown1Wannabe** - Shelby, Really',
    '• Annie-Case: Bamse',
    '<@42> → Twix',
    '',
    '1. Somebody sitters Lars',
  ].join('\n');
  const owners = parseSitterOwners(text, new Map([['42', 'Utto I PLOP']]));
  assert.deepEqual(owners, ['1clown1wannabe', 'anniecase', 'uttoiplop', 'somebody']);
});

test('playersWithoutSitter ignores names only listed as sitters', () => {
  const owners = parseSitterOwners('1Clown1Wannabe - Ghost\n[AXE] Annie-Case : x');
  assert.deepEqual(playersWithoutSitter(players, owners).map(p => p.player), ['Utto I PLOP', 'Ghost']);
});

test('compareDiscordToGame splits not-on-discord, missing role and role-not-in-game', () => {
  const members = [
    m('a', 'FT 1Clown1Wannabe', ['AXE', 'Leader']),
    m('b', 'Annie-Case', []),
    m('c', 'Somebody Else'),
    m('d', 'Leader Lars', ['AXE', 'Leader']),
    m('e', 'Sapphire', ['AXE'], true),
  ];
  const r = compareDiscordToGame({ members, players, memberRoleName: 'AXE', leaderRoleNames: ['Leader'] });
  assert.deepEqual(r.notOnDiscord.map(p => p.player), ['Utto I PLOP', 'Ghost']);
  assert.deepEqual(r.missingRole.map(x => x.player.player), ['Annie-Case']);
  assert.deepEqual(r.roleButNotInGame.map(x => x.id), ['c']);
});

test('growthSince ranks growers, stalled, joined and left', () => {
  const prev = [
    { uid: 1, player: 'A', population: 100, villages: 1 },
    { uid: 2, player: 'B', population: 200, villages: 2 },
    { uid: 9, player: 'Gone', population: 50, villages: 1 },
  ];
  const cur = [
    { uid: 1, player: 'A', population: 180, villages: 2 },
    { uid: 2, player: 'B', population: 190, villages: 1 },
    { uid: 3, player: 'New', population: 30, villages: 1 },
  ];
  const g = growthSince(cur, prev);
  assert.deepEqual(g.top.map(r => [r.player, r.delta]), [['A', 80]]);
  assert.deepEqual(g.stalled.map(r => [r.player, r.delta, r.villageDelta]), [['B', -10, -1]]);
  assert.deepEqual(g.joined.map(p => p.player), ['New']);
  assert.deepEqual(g.left.map(p => p.player), ['Gone']);
  assert.equal(g.averageDelta, 35);
});

test('formatLeadersReport handles missing history and sitter channel', () => {
  const text = formatLeadersReport({
    allianceTag: 'AXE', dateLabel: 'Sun 13 Dec 2026',
    comparison: { notOnDiscord: [players[3]], missingRole: [], roleButNotInGame: [] },
    noSitter: [], sitterChannelFound: false, growth: null, mapAgeHours: 2,
  });
  assert.match(text, /Ghost/);
  assert.match(text, /sitter check skipped/);
  assert.match(text, /Not enough history yet/);
});

test('chunkMessage keeps chunks under the limit on line boundaries', () => {
  const text = Array.from({ length: 100 }, (_, i) => `line ${i} ${'x'.repeat(40)}`).join('\n');
  const chunks = chunkMessage(text, 500);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(c => c.length <= 500));
  assert.equal(chunks.join('\n'), text);
});

test('planRoomUpkeep finds missing, ownerless and unsorted rooms', () => {
  const members = [m('1', 'Molesz'), m('2', 'Yarbog'), m('3', 'Petar', ['AXE', 'Leader']), m('4', 'NoRoom')];
  const channels = [
    { id: 'c1', name: 'yarbog', position: 1, memberOverwriteIds: ['2'] },
    { id: 'c2', name: 'molesz', position: 2, memberOverwriteIds: ['1', '3'] },
    { id: 'c3', name: 'zahridak', position: 3, memberOverwriteIds: ['999'] },
  ];
  const plan = planRoomUpkeep({ channels, members, memberRoleName: 'AXE', leaderRoleNames: ['Leader'] });
  assert.deepEqual(plan.missing.map(x => x.id), ['4']);
  assert.deepEqual(plan.ownerless.map(c => c.id), ['c3']);
  assert.equal(plan.needsSort, true);
  assert.deepEqual(plan.sorted.map(c => c.name), ['molesz', 'yarbog', 'zahridak']);
  const text = formatRoomsReport({ dateLabel: 'x', plan, autoCreate: false });
  assert.match(text, /<@4>/);
  assert.match(text, /<#c3>/);
  assert.match(text, /Automatic room creation is off/);
});

test('roomNameFor makes Discord-safe names', () => {
  assert.equal(roomNameFor('Utto I PLOP'), 'utto-i-plop');
  assert.equal(roomNameFor('Évil_Stratos!'), 'evil-stratos');
});

test('leadershipConfig defaults', () => {
  const cfg = leadershipConfig({ ALLIANCE_TAG: 'AXE', LEADER_ROLE_NAMES: 'Founder, Leader' });
  assert.equal(cfg.memberRoleName, 'AXE');
  assert.deepEqual(cfg.leaderRoleNames, ['Founder', 'Leader']);
  assert.equal(cfg.reportsChannelName, 'leadership-reports');
  assert.equal(cfg.roomsAutoCreate, false);
  assert.equal(leadershipConfig({}).leaderRoleNames.join(), 'Cesar,Imperators');
});

test('compareDiscordToGame falls back to /admin links and Discord usernames', () => {
  const members = [
    { id: 'l', displayName: 'Lars', altNames: ['sejelf'], roleNames: ['AXE'] },
    { id: 'x', displayName: 'David8577', roleNames: ['AXE'] },
  ];
  const ps = [
    { uid: 7, player: 'SejeLF', villages: 2, population: 768 },
    { uid: 8, player: 'Davide9577', villages: 2, population: 627 },
  ];
  const r = compareDiscordToGame({
    members, players: ps, memberRoleName: 'AXE', linksById: new Map([['x', ['Davide9577']]]),
  });
  assert.deepEqual(r.notOnDiscord, []);
  assert.deepEqual(r.roleButNotInGame, []);
});

test('formatLeadersReport says when the sitter list is empty and lists names, not mentions', () => {
  const text = formatLeadersReport({
    allianceTag: 'AXE', dateLabel: 'x',
    comparison: { notOnDiscord: [], missingRole: [], roleButNotInGame: [{ id: '1', displayName: 'Molesz' }] },
    noSitter: players, sitterChannelFound: true, sitterListEmpty: true, growth: null,
  });
  assert.match(text, /sitter list channel is empty/);
  assert.doesNotMatch(text, /1Clown1Wannabe/);
  assert.match(text, /\*\*Molesz\*\*/);
  assert.doesNotMatch(text, /<@1>/);
});

test('compareDiscordToGame keeps DISCORD_EXEMPT players out of notOnDiscord', () => {
  const ps = [
    { uid: 1, player: 'Alacabacak', population: 500, villages: 2 },
    { uid: 2, player: 'babus', population: 300, villages: 1 },
    { uid: 3, player: 'Ryzen', population: 400, villages: 2 },
  ];
  const r = compareDiscordToGame({ members: [], players: ps, memberRoleName: 'AXE', discordExempt: ['alacabacak', 'Babus'] });
  assert.deepEqual(r.notOnDiscord.map(p => p.player), ['Ryzen']);
  assert.deepEqual(r.exempt.map(p => p.player), ['Alacabacak', 'babus']);
  const text = formatLeadersReport({
    allianceTag: 'AXE', dateLabel: 'x', comparison: r, noSitter: [], sitterChannelFound: false, growth: null,
  });
  assert.match(text, /not on Discord \(1\)/);
  assert.match(text, /Can't join Discord, not counted: Alacabacak, babus/);
});

test('growthSince with a confederation snapshot only lists this alliance as joined and left', () => {
  const p = (uid, player, alliance) => ({ uid, player, alliance, population: 100, villages: 1 });
  const prev = [p(1, 'Stays', 'AXE'), p(2, 'Quit', 'axe'), p(3, 'Mover', 'LGN'), p(4, 'LgnGuy', 'LGN'), p(5, 'Unknown', null), p(6, 'UnknownGone', null)];
  const cur = [p(1, 'Stays', 'AXE'), p(3, 'Mover', 'AXE'), p(5, 'Unknown', 'AXE'), p(7, 'New', 'AXE')];
  const g = growthSince(cur, prev, 'AXE');
  assert.deepEqual(g.left.map(x => x.player), ['Quit']);
  assert.deepEqual(g.joined.map(x => x.player), ['Mover', 'New']);
  assert.equal(g.stalled.length, 3); // growth still compared for the mover
});

test("planRoomUpkeep doesn't call a leader's own room ownerless", () => {
  const members = [m('3', '1Clown1Wannabe | FT', ['AXE', 'Leader'])];
  const channels = [
    { id: 'c1', name: '1clown1wannabe', position: 1, memberOverwriteIds: [] },
    { id: 'c2', name: 'sejelf', position: 2, memberOverwriteIds: ['3'] },
  ];
  const plan = planRoomUpkeep({ channels, members, memberRoleName: 'AXE', leaderRoleNames: ['Leader'], roomNamesFor: x => [x.displayName, x.displayName.split('|')[0]] });
  assert.deepEqual(plan.ownerless.map(c => c.id), ['c2']);
});
