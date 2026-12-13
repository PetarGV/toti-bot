// Gives a member their alliance role (AXE, LGN, ...) when they join or rename
// and their name matches a player of that alliance in map.sql, and takes away
// the join role (e.g. Recruit). Turned on with ALLIANCE_ROLE_AUTO=true.
import { leadershipConfig } from '../leadership/config.js';
import { currentAlliancePlayers } from '../leadership/history.js';
import { allianceRoleChange } from '../leadership/allianceRole.js';
import { plainMember } from '../jobs/leadership.js';
import { logger } from '../utils/logger.js';

export async function handleAllianceRole(oldMember, newMember, cfg = leadershipConfig()) {
  if (!cfg.allianceRoleAuto || !cfg.units.length) return null;
  const after = plainMember(newMember);
  // A partial "before" (not cached) can't show what changed: treat it as no change.
  const before = !oldMember ? null : oldMember.partial ? after : plainMember(oldMember);
  const units = cfg.units.map(u => ({ ...u, players: currentAlliancePlayers(u.tag) }));
  const change = allianceRoleChange({ before, after, units, leaderRoleNames: cfg.leaderRoleNames, joinRoleName: cfg.joinRoleName });
  if (!change) return null;

  const roles = newMember.guild.roles.cache;
  const byName = (name) => roles.find(r => r.name === name);
  const reason = `Name matches ${change.tag} player in game`;
  if (change.add) {
    const role = byName(change.add);
    if (!role) { logger.warn(`Alliance role "${change.add}" not found`); return null; }
    await newMember.roles.add(role, reason);
  }
  const remove = change.remove.map(byName).filter(r => r && newMember.roles.cache.has(r.id));
  if (remove.length) await newMember.roles.remove(remove, reason);
  logger.info(`Alliance role for ${after.displayName}: +${change.add ?? '-'} -${change.remove.join(',') || '-'}`);
  return change;
}
