// Auto-creates a personal room when a member gets the alliance role, or when
// they join / rename and their name matches an alliance player in map.sql.
import { leadershipConfig } from '../leadership/config.js';
import { currentAlliancePlayers } from '../leadership/history.js';
import { newcomerRoomReason } from '../leadership/newcomer.js';
import { createPersonalRoom, findRoomsCategory, plainMember, roomChannels } from '../jobs/leadership.js';
import { logger } from '../utils/logger.js';

const inFlight = new Set();

export async function handleNewcomerRoom(oldMember, newMember, cfg = leadershipConfig()) {
  if (!cfg.roomsAutoCreate || !cfg.roomsCategoryName) return null;
  if (inFlight.has(newMember.id)) return null;
  const category = findRoomsCategory(newMember.guild, cfg);
  if (!category) return null;

  const after = plainMember(newMember);
  const before = oldMember && !oldMember.partial ? plainMember(oldMember) : null;
  const hasRoom = roomChannels(newMember.guild, category).some(r => r.memberOverwriteIds.includes(newMember.id));
  const players = cfg.allianceTag ? currentAlliancePlayers(cfg.allianceTag) : [];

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
    const ch = await createPersonalRoom(newMember.guild, category, after, players, { cfg });
    logger.info(`Newcomer room (${reason}) for ${after.displayName}: #${ch.name}`);
    return ch;
  } finally {
    inFlight.delete(newMember.id);
  }
}
