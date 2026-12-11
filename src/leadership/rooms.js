// Pure logic for personal-room upkeep. A personal room is a text channel in
// the rooms category; its owner is the member who has their own permission
// overwrite on it and isn't a leader.

// channels: [{ id, name, position, memberOverwriteIds: string[] }]
// members:  [{ id, displayName, roleNames, bot? }]
export function planRoomUpkeep({ channels, members, memberRoleName, leaderRoleNames = [] }) {
  const leaderSet = new Set(leaderRoleNames);
  const byId = new Map(members.map(m => [m.id, m]));
  const isLeader = m => m.roleNames.some(r => leaderSet.has(r));

  const ownerless = [];
  const ownedBy = new Map();
  for (const ch of channels) {
    const owners = ch.memberOverwriteIds
      .map(id => byId.get(id))
      .filter(m => m && !m.bot && !isLeader(m));
    if (owners.length === 0) ownerless.push(ch);
    for (const o of owners) ownedBy.set(o.id, ch);
  }

  const missing = members
    .filter(m => !m.bot && m.roleNames.includes(memberRoleName) && !isLeader(m) && !ownedBy.has(m.id))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  const sorted = [...channels].sort((a, b) => a.name.localeCompare(b.name));
  const current = [...channels].sort((a, b) => a.position - b.position);
  const needsSort = sorted.some((ch, i) => ch.id !== current[i].id);

  return { ownerless, missing, sorted, needsSort };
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

export function formatRoomsReport({ dateLabel, plan, created = [], sorted = false, sortError = null, autoCreate }) {
  const lines = [`# 🏠 Personal rooms upkeep — ${dateLabel}`];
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
  lines.push(`## 👻 Rooms with no owner on the server (${plan.ownerless.length})`);
  lines.push('_The member left Discord or lost their access. Nothing is deleted; check and clean up by hand._');
  if (plan.ownerless.length === 0) lines.push('• none ✅');
  else lines.push(...plan.ownerless.map(ch => `• <#${ch.id}>`));
  return lines.join('\n');
}
