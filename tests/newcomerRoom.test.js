import test from 'node:test';
import assert from 'node:assert/strict';
import { newcomerRoomReason } from '../src/leadership/newcomer.js';

const players = [{ uid: 1, player: 'Yarbog', villages: 1, population: 200 }];
const base = { memberRoleName: 'AXE', leaderRoleNames: ['Leader', 'Founder'], players, hasRoom: false };
const m = (displayName, roleNames = [], extra = {}) => ({ id: '1', displayName, roleNames, ...extra });

test('AXE role newly given creates a room', () => {
  assert.equal(newcomerRoomReason({ ...base, before: m('Someone'), after: m('Someone', ['AXE']) }), 'role');
});

test('joining with a name that matches an AXE player creates a room', () => {
  assert.equal(newcomerRoomReason({ ...base, before: null, after: m('yarb0g', [], { altNames: ['Yarbog'] }) }), 'match');
  assert.equal(newcomerRoomReason({ ...base, before: null, after: m('Random') }), null);
});

test('renaming to match an AXE player creates a room, unrelated updates do not', () => {
  assert.equal(newcomerRoomReason({ ...base, before: m('newbie'), after: m('Yarbog') }), 'match');
  assert.equal(newcomerRoomReason({ ...base, before: m('Yarbog'), after: m('Yarbog', ['OFF']) }), null);
  assert.equal(newcomerRoomReason({ ...base, before: m('x', ['AXE']), after: m('x', ['AXE', 'DEF']) }), null);
});

test('no room for existing room owners, leaders or bots', () => {
  assert.equal(newcomerRoomReason({ ...base, hasRoom: true, before: m('a'), after: m('a', ['AXE']) }), null);
  assert.equal(newcomerRoomReason({ ...base, before: m('a'), after: m('a', ['AXE', 'Leader']) }), null);
  assert.equal(newcomerRoomReason({ ...base, before: null, after: m('Yarbog', [], { bot: true }) }), null);
});
