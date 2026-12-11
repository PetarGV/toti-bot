import test from 'node:test';
import assert from 'node:assert/strict';
import { planRoomUpkeep, formatRoomsReport } from '../src/leadership/rooms.js';

const members = [
  { id: 'u1', displayName: 'Aiphatòn', roleNames: ['AXE'] },
  { id: 'u2', displayName: 'Brian', roleNames: ['AXE'] },
  { id: 'u3', displayName: 'Azriel', roleNames: ['AXE'] },
];

test('rooms the bot cannot see block creation and ownerless flags', () => {
  const channels = [
    { id: 'c1', name: 'aiphatòn', position: 1, memberOverwriteIds: [], viewable: false },
    { id: 'c2', name: 'brian', position: 2, memberOverwriteIds: [], viewable: false },
  ];
  const plan = planRoomUpkeep({ channels, members, memberRoleName: 'AXE' });
  assert.equal(plan.hidden.length, 2);
  assert.equal(plan.ownerless.length, 0);
  assert.deepEqual(plan.missing.map(m => m.id), ['u3']); // name guard: aiphaton/brian already have rooms
  const text = formatRoomsReport({ dateLabel: 'Sat', plan, autoCreate: true });
  assert.match(text, /can't see 2 room/);
  assert.doesNotMatch(text, /no owner/);
});

test('a room named after the member counts as theirs (accents ignored)', () => {
  const channels = [{ id: 'c1', name: 'aiphaton', position: 1, memberOverwriteIds: [], viewable: true }];
  const plan = planRoomUpkeep({ channels, members: [members[0]], memberRoleName: 'AXE' });
  assert.equal(plan.missing.length, 0);
});
