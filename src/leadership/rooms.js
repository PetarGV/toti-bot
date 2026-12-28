// Pure logic for personal-room upkeep. A personal room is a text channel in
// the rooms category; its owner is the member who has their own permission
// overwrite on it and isn't a leader.

import { normalizeNameForMatch } from '../utils/memberMapMonitor.js';

// channels: [{ id, name, position, memberOverwriteIds: string[], viewable? }]
// members:  [{ id, displayName, roleNames, bot? }]
// roomNamesFor: member -> names their room could have (guards against
// duplicates when an owner can't be read from the overwrites).
// A channel with viewable === false is hidden from the bot: Discord doesn't
// give it the room's member overwrites, so its owner is unknown.
// skipIds: members who already have a room elsewhere (another alliance's series).
export function planRoomUpkeep({ channels, members, memberRoleName, leaderRoleNames = [], roomNamesFor = m => [m.displayName], skipIds = new Set() }) {
  const leaderSet = new Set(leaderRoleNames);
  const byId = new Map(members.map(m => [m.id, m]));
  const isLeader = m => m.roleNames.some(r => leaderSet.has(r));

  const hidden = channels.filter(ch => ch.viewable === false);
  // Leaders see every room, so an overwrite doesn't make them its owner; their
  // own room is the one named after them.
  const leaderRooms = new Set(members.filter(m => !m.bot && isLeader(m)).flatMap(roomNamesFor).filter(Boolean).map(normalizeNameForMatch));
  const ownerless = [];
  const ownedBy = new Map();
  for (const ch of channels) {
    if (ch.viewable === false) continue;
    const owners = ch.memberOverwriteIds
      .map(id => byId.get(id))
      .filter(m => m && !m.bot && !isLeader(m));
    if (owners.length === 0 && !leaderRooms.has(normalizeNameForMatch(ch.name))) ownerless.push(ch);
    for (const o of owners) ownedBy.set(o.id, ch);
  }

  const roomKeys = new Set(channels.map(ch => normalizeNameForMatch(ch.name)));
  const hasNamedRoom = m => roomNamesFor(m).some(n => n && roomKeys.has(normalizeNameForMatch(n)));
  const missing = members
    .filter(m => !m.bot && m.roleNames.includes(memberRoleName) && !isLeader(m) && !ownedBy.has(m.id) && !skipIds.has(m.id) && !hasNamedRoom(m))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  const sorted = [...channels].sort((a, b) => a.name.localeCompare(b.name));
  const current = [...channels].sort((a, b) => a.position - b.position);
  const needsSort = sorted.some((ch, i) => ch.id !== current[i].id);

  return { ownerless, missing, sorted, needsSort, hidden };
}

// Discord-safe channel name from a game or display name.
export function roomNameFor(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 90) || 'member';
}

export function formatRoomsReport({ dateLabel, plan, created = [], sorted = false, sortError = null, autoCreate, allianceTag = '' }) {
  const lines = [`# 🏠 Personal rooms upkeep${allianceTag ? ` ${allianceTag}` : ''} — ${dateLabel}`];
  if (plan.hidden?.length) {
    lines.push(`## ⚠️ The bot can't see ${plan.hidden.length} room(s)`);
    lines.push('Discord hides a room\'s members from the bot until it has View Channel there, so no rooms were created or re-sorted, to avoid duplicates. Give the TotiBot role View Channel + Manage Channels in these rooms (or sync them with the category), then run `/leaders rooms` again:');
    lines.push(plan.hidden.map(ch => `<#${ch.id}>`).join(' '));
  }
  if (sorted) lines.push('🔤 Rooms re-sorted alphabetically.');
  if (sortError) lines.push(`⚠️ Couldn't re-sort rooms alphabetically: ${sortError}`);
  if (created.length) {
    lines.push(`## ✅ Rooms created (${created.length})`);
    lines.push(...created.map(c => `• <#${c.channelId}> for <@${c.memberId}>`));
  }
  const stillMissing = plan.missing.filter(m => !created.some(c => c.memberId === m.id));
  lines.push(`## ➕ Members without a room (${stillMissing.length})`);
  if (stillMissing.length === 0) lines.push('• none ✅');
  else {
    lines.push(...stillMissing.slice(0, 40).map(m => `• <@${m.id}> (${m.displayName})`));
    if (!autoCreate) lines.push('_Automatic room creation is off. Create these by hand, or turn on ROOMS_AUTO_CREATE._');
  }
  if (plan.hidden?.length) return lines.join('\n');
  lines.push(`## 👻 Rooms with no owner on the server (${plan.ownerless.length})`);
  lines.push('_The member left Discord or lost their access. Nothing is deleted; check and clean up by hand._');
  if (plan.ownerless.length === 0) lines.push('• none ✅');
  else lines.push(...plan.ownerless.map(ch => `• <#${ch.id}>`));
  return lines.join('\n');
}

// Discord allows at most 50 channels in a category, so personal rooms can
// span a series: "Personal rooms" -> "Personal rooms AXE 1", "Personal rooms
// AXE 2", ... A category belongs to the series when its name is the base name
// exactly, or the base name plus a suffix that ends in a number (case, emoji
// and symbols ignored).
export const CATEGORY_CHANNEL_LIMIT = 50;

const loose = s => String(s ?? '').toLowerCase().replace(/[^\p{Letter}\p{Number}]+/gu, '');

function matchesSeries(name, baseName) {
  const n = loose(name);
  const base = loose(baseName);
  if (!base || !n.startsWith(base)) return false;
  const rest = n.slice(base.length);
  return rest === '' || /\d$/.test(rest);
}

// allBaseNames: every alliance's series in a confederation ("Personal rooms",
// "Personal rooms LGN"). A category belongs to the longest base it matches, so
// "Personal rooms LGN 1" is LGN's even though it also starts with "Personal rooms".
export function roomsSeriesOf(name, allBaseNames = []) {
  return allBaseNames
    .filter(b => matchesSeries(name, b))
    .sort((a, b) => loose(b).length - loose(a).length)[0] ?? null;
}

export function isRoomsCategoryName(name, baseName, allBaseNames = [baseName]) {
  if (!matchesSeries(name, baseName)) return false;
  return loose(roomsSeriesOf(name, allBaseNames.includes(baseName) ? allBaseNames : [baseName, ...allBaseNames])) === loose(baseName);
}

// Any alliance's personal-rooms category.
export function isAnyRoomsCategoryName(name, allBaseNames = []) {
  return roomsSeriesOf(name, allBaseNames) != null;
}

// categories: [{ id, name, position, childCount }] already filtered to the
// series. Returns the first one (top to bottom) that still has room, or null.
export function pickRoomsCategory(categories, limit = CATEGORY_CHANNEL_LIMIT) {
  return [...categories].sort((a, b) => a.position - b.position).find(c => c.childCount < limit) ?? null;
}

// Name for the next category after `name`: bump its trailing number
// ("Personal rooms AXE 2" -> "Personal rooms AXE 3"), else append " 2".
export function nextRoomsCategoryName(name) {
  const m = String(name).match(/^(.*?)(\d+)(\D*)$/);
  return m ? `${m[1]}${Number(m[2]) + 1}${m[3]}` : `${name} 2`;
}
