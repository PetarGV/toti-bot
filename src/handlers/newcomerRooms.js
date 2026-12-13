// Auto-creates a personal room when a member gets the alliance role, or when
// they join / rename and their name matches an alliance player in map.sql.
import { leadershipConfig, unitConfigs } from '../leadership/config.js';
import { currentAlliancePlayers } from '../leadership/history.js';
import { newcomerRoomReason } from '../leadership/newcomer.js';
import { createPersonalRoom, findAllRoomsCategories, findRoomsCategories, findRoomsCategory, plainMember, roomChannels } from '../jobs/leadership.js';
import { logger } from '../utils/logger.js';
import { matchMemberToPlayer, normalizeNameForMatch } from '../utils/memberMapMonitor.js';
import { roomNameFor } from '../leadership/rooms.js';

const inFlight = new Set();

// In a confederation each alliance has its own role and rooms series: an LGN
// newcomer gets a room in "Personal rooms LGN ...". A member who already has a
// room in any series doesn't get another.
export async function handleNewcomerRoom(oldMember, newMember, cfg = leadershipConfig()) {
  if (!cfg.roomsAutoCreate || !cfg.roomsCategoryName) return null;
  if (inFlight.has(newMember.id)) return null;
  const allCategories = findAllRoomsCategories(newMember.guild, cfg);
  if (!allCategories.length) return null;

  const after = plainMember(newMember);
  const before = oldMember && !oldMember.partial ? plainMember(oldMember) : null;
  const allRooms = roomChannels(newMember.guild, allCategories);
  // Rooms the bot can't see hide their owners, so it can't rule out a duplicate.
  if (allRooms.some(r => r.viewable === false)) return null;
  // A partial "before" (not cached) can't tell us whether the role is new; on a
  // member update treat it as "had the role" so we only act on a name match.
  const effectiveBefore = before ?? (oldMember ? { ...after, roleNames: after.roleNames } : null);

  for (const unit of unitConfigs(cfg)) {
    if (!unit.roomsCategoryName || !findRoomsCategories(newMember.guild, unit).length) continue;
    const players = unit.allianceTag ? currentAlliancePlayers(unit.allianceTag) : [];
    const match = matchMemberToPlayer(after, players);
    const names = [match.status === 'matched' ? match.player.player : null, after.displayName, String(after.displayName).split(/[|/]/)[0]]
      .filter(Boolean).map(n => normalizeNameForMatch(roomNameFor(n)));
    const hasRoom = allRooms.some(r => r.memberOverwriteIds.includes(newMember.id) || names.includes(normalizeNameForMatch(r.name)));
    if (hasRoom) return null;

    const reason = newcomerRoomReason({
      before: effectiveBefore, after, players,
      memberRoleName: unit.memberRoleName, leaderRoleNames: unit.leaderRoleNames, hasRoom,
    });
    if (!reason) continue;

    inFlight.add(newMember.id);
    try {
      const category = await findRoomsCategory(newMember.guild, unit);
      if (!category) return null;
      const ch = await createPersonalRoom(newMember.guild, category, after, players, { cfg: unit });
      logger.info(`Newcomer room (${unit.allianceTag}, ${reason}) for ${after.displayName}: #${ch.name}`);
      return ch;
    } finally {
      inFlight.delete(newMember.id);
    }
  }
  return null;
}
