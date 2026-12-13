// Pure decision: should this member get their alliance role (AXE, LGN, ...)
// because their Discord name matches a player of that alliance in map.sql?
import { normalizePlayersForMatch } from '../utils/memberMapMonitor.js';
import { matchMemberToAlliancePlayer } from './report.js';

// before: plain member before the change (null on join); after: plain member now.
// units: [{ memberRoleName, players }] one per alliance of the confederation.
// joinRoleName: the role a join bot gives everyone (e.g. "Recruit"); it is
// taken away once the member has an alliance role.
// Returns { add: roleName | null, remove: [roleName], tag } or null.
export function allianceRoleChange({ before, after, units, leaderRoleNames = [], joinRoleName = '' }) {
  if (!after || after.bot) return null;
  if (after.roleNames.some(r => leaderRoleNames.includes(r))) return null;

  const matchesFor = (m) => units.filter(u => !!matchMemberToAlliancePlayer(m, u.normalized ??= normalizePlayersForMatch(u.players)));
  const matched = matchesFor(after);
  // No match, or the name fits players of two alliances: leave it to the leaders.
  if (matched.length !== 1) return null;
  const unit = matched[0];

  // Only act on a change: a join, the name now matching, or the join role
  // just given (join bots add it a moment after the member arrives).
  const joinRoleNew = !!joinRoleName && after.roleNames.includes(joinRoleName) && !(before?.roleNames ?? []).includes(joinRoleName);
  const nameNew = !before || !matchesFor(before).includes(unit);
  if (!nameNew && !joinRoleNew) return null;

  // A member who already has any alliance role was set up by a leader: never
  // add a second one.
  const allianceRoles = units.map(u => u.memberRoleName);
  const hasAllianceRole = after.roleNames.some(r => allianceRoles.includes(r));
  const add = hasAllianceRole ? null : unit.memberRoleName;
  const remove = joinRoleName && after.roleNames.includes(joinRoleName) ? [joinRoleName] : [];
  if (!add && !remove.length) return null;
  return { add, remove, tag: unit.tag };
}
