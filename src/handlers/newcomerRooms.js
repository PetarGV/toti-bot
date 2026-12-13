// Auto-creates a personal room when a member gets the alliance role, or when
// they join / rename and their name matches an alliance player in map.sql.
import { leadershipConfig } from '../leadership/config.js';
import { currentAlliancePlayers } from '../leadership/history.js';
import { newcomerRoomReason } from '../leadership/newcomer.js';
import { createPersonalRoom, findRoomsCategories, findRoomsCategory, plainMember, roomChannels } from '../jobs/leadership.js';
import { logger } from '../utils/logger.js';
import { matchMemberToPlayer, normalizeNameForMatch } from '../utils/memberMapMonitor.js';
import { roomNameFor } from '../leadership/rooms.js';

const inFlight = new Set();

export async function handleNewcomerRoom(oldMember, newMember, cfg = leadershipConfig()) {
  if (!cfg.roomsAutoCreate || !cfg.roomsCategoryName) return null;
  if (inFlight.has(newMember.id)) return null;
  const categories = findRoomsCategories(newMember.guild, cfg);
  if (!categories.length) return null;

  const after = plainMember(newMember);
  const before = oldMember && !oldMember.partial ? plainMember(oldMember) : null;
  const rooms = roomChannels(newMember.guild, categories);
  // Rooms the bot can't see hide their owners, so it can't rule out a duplicate.
  if (rooms.some(r => r.viewable === false)) return null;
  const players = cfg.allianceTag ? currentAlliancePlayers(cfg.allianceTag) : [];
  const match = matchMemberToPlayer(after, players);
  const names = [match.status === 'matched' ? match.player.player : null, after.displayName, String(after.displayName).split(/[|/]/)[0]]
    .filter(Boolean).map(n => normalizeNameForMatch(roomNameFor(n)));
  const hasRoom = rooms.some(r => r.memberOverwriteIds.includes(newMember.id) || names.includes(normalizeNameForMatch(r.name)));

  // A partial "before" (not cached) can't tell us whether the role is new; on a
  // member update treat it as "had the role" so we only act on a name match.
  const effectiveBefore = before ?? (oldMember ? { ...after, roleNames: after.roleNames } : null);
  const reason = newcomerRoomReason({
    before: effectiveBefore, after, players,
    memberRoleName: cfg.memberRoleName, leaderRoleNames: cfg.leaderRoleNames, hasRoom,
  });
  if (!reason) return null;

  inFlight.add(newMember.id);
  try {
    const category = await findRoomsCategory(newMember.guild, cfg);
    if (!category) return null;
    const ch = await createPersonalRoom(newMember.guild, category, after, players, { cfg });
    logger.info(`Newcomer room (${reason}) for ${after.displayName}: #${ch.name}`);
    return ch;
  } finally {
    inFlight.delete(newMember.id);
  }
}
