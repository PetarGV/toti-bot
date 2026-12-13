import test from 'node:test';
import assert from 'node:assert/strict';
import { isRoomsCategoryName, pickRoomsCategory, nextRoomsCategoryName } from '../src/leadership/rooms.js';

test('rooms category series matches the base name and numbered variants', () => {
  assert.equal(isRoomsCategoryName('Personal rooms', 'Personal rooms'), true);
  assert.equal(isRoomsCategoryName('🏠 PERSONAL ROOMS', 'Personal rooms'), true);
  assert.equal(isRoomsCategoryName('Personal rooms AXE 1', 'Personal rooms'), true);
  assert.equal(isRoomsCategoryName('Personal rooms AXE 2', 'Personal rooms'), true);
  assert.equal(isRoomsCategoryName('Personal rooms 3', 'Personal rooms'), true);
  assert.equal(isRoomsCategoryName('Personal rooms archive', 'Personal rooms'), false);
  assert.equal(isRoomsCategoryName('Applications', 'Personal rooms'), false);
  assert.equal(isRoomsCategoryName('Personal rooms AXE 1', ''), false);
});

test('new rooms go to the first category with space', () => {
  const cats = [
    { id: 'b', name: 'Personal rooms AXE 2', position: 9, childCount: 0 },
    { id: 'a', name: 'Personal rooms AXE 1', position: 8, childCount: 49 },
  ];
  assert.equal(pickRoomsCategory(cats).id, 'a');
  cats[1].childCount = 50;
  assert.equal(pickRoomsCategory(cats).id, 'b');
  cats[0].childCount = 50;
  assert.equal(pickRoomsCategory(cats), null);
});

test('next category name bumps the trailing number', () => {
  assert.equal(nextRoomsCategoryName('Personal rooms AXE 2'), 'Personal rooms AXE 3');
  assert.equal(nextRoomsCategoryName('Personal rooms AXE 9'), 'Personal rooms AXE 10');
  assert.equal(nextRoomsCategoryName('Personal rooms'), 'Personal rooms 2');
});
