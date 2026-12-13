import test from 'node:test';
import assert from 'node:assert/strict';
import { allianceRoleChange } from '../src/leadership/allianceRole.js';

const units = () => [
  { tag: 'AXE', memberRoleName: 'AXE', players: [{ uid: 1, player: 'Yarbog', villages: 1, population: 200 }] },
  { tag: 'LGN', memberRoleName: 'LGN', players: [{ uid: 2, player: 'BeReady', villages: 2, population: 543 }] },
];
const base = () => ({ units: units(), leaderRoleNames: ['Leader', 'Founder'], joinRoleName: 'Recruit' });
const m = (displayName, roleNames = [], extra = {}) => ({ id: '1', displayName, roleNames, ...extra });

test('joining with an LGN player name gives LGN', () => {
  assert.deepEqual(allianceRoleChange({ ...base(), before: null, after: m('BeReady') }), { add: 'LGN', remove: [], tag: 'LGN' });
});

test('join role given a moment later is swapped for the alliance role', () => {
  // Sapphire adds Recruit after the bot already gave LGN.
  assert.deepEqual(
    allianceRoleChange({ ...base(), before: m('BeReady', ['LGN']), after: m('BeReady', ['LGN', 'Recruit']) }),
    { add: null, remove: ['Recruit'], tag: 'LGN' });
  // Sapphire was first.
  assert.deepEqual(
    allianceRoleChange({ ...base(), before: m('BeReady'), after: m('BeReady', ['Recruit']) }),
    { add: 'LGN', remove: ['Recruit'], tag: 'LGN' });
});

test('renaming to an AXE player name gives AXE; unrelated updates do nothing', () => {
  assert.deepEqual(allianceRoleChange({ ...base(), before: m('newbie', ['Recruit']), after: m('Yarbog', ['Recruit']) }), { add: 'AXE', remove: ['Recruit'], tag: 'AXE' });
  assert.equal(allianceRoleChange({ ...base(), before: m('Yarbog'), after: m('Yarbog', ['OFF']) }), null);
});

test('username counts too', () => {
  assert.equal(allianceRoleChange({ ...base(), before: null, after: m('Bob', [], { altNames: ['bereadyy'] }) })?.add, 'LGN');
});

test('never adds a second alliance role, never touches leaders, bots or strangers', () => {
  assert.equal(allianceRoleChange({ ...base(), before: null, after: m('BeReady', ['AXE']) }), null);
  assert.equal(allianceRoleChange({ ...base(), before: null, after: m('BeReady', ['Leader']) }), null);
  assert.equal(allianceRoleChange({ ...base(), before: null, after: m('BeReady', [], { bot: true }) }), null);
  assert.equal(allianceRoleChange({ ...base(), before: null, after: m('Random') }), null);
});

test('a name matching players of two alliances is left alone', () => {
  const u = units();
  u[0].players.push({ uid: 3, player: 'Twin', villages: 1, population: 100 });
  u[1].players.push({ uid: 4, player: 'Twin', villages: 1, population: 100 });
  assert.equal(allianceRoleChange({ ...base(), units: u, before: null, after: m('Twin') }), null);
});
