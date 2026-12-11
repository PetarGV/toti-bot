// Pure decision: should this member get a personal room now?
import { normalizePlayersForMatch } from '../utils/memberMapMonitor.js';
import { matchMemberToAlliancePlayer } from './report.js';

// before: plain member before the change (null on join); after: plain member now.
// players: alliance players from map.sql. hasRoom: member already owns a room.
export function newcomerRoomReason({ before, after, players, memberRoleName, leaderRoleNames = [], hasRoom }) {
  if (!after || after.bot || hasRoom) return null;
  if (after.roleNames.some(r => leaderRoleNames.includes(r))) return null;

  const hadRole = before?.roleNames?.includes(memberRoleName) ?? false;
  if (after.roleNames.includes(memberRoleName) && !hadRole) return 'role';

  const normalized = normalizePlayersForMatch(players);
  const matchesNow = !!matchMemberToAlliancePlayer(after, normalized);
  if (!matchesNow) return null;
  // Only act on a change (join, or nickname/username now matching), not on
  // every unrelated member update.
  if (!before) return 'match';
  const matchedBefore = !!matchMemberToAlliancePlayer(before, normalized);
  return matchedBefore ? null : 'match';
}
