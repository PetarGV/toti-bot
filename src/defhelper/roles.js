// Who counts for defence: alliance players whose Discord member has one of
// the def roles (default "DEF" and "Hybrid"; emoji and case ignored, so
// "DEF🛡" counts but "DEF Commander" doesn't). OFF-only players are left out.
import { normalizeNameForMatch, normalizePlayersForMatch } from '../utils/memberMapMonitor.js';
import { matchMemberToAlliancePlayer } from '../leadership/report.js';

export function defRoleNames(env = process.env) {
  return String(env.DEF_ROLE_NAMES ?? 'DEF,Hybrid').split(',').map(s => normalizeNameForMatch(s)).filter(Boolean);
}

export const hasDefRole = (roleNames = [], wanted = defRoleNames()) =>
  roleNames.some(r => wanted.includes(normalizeNameForMatch(r)));

// members: [{ id, bot, displayName, altNames, roleNames }]; players: [{ uid, player }]
// Returns a Set of uids, or null when nobody on the server has a def role
// (roles missing or renamed): then callers keep everyone rather than no one.
export function defUids(members, players, linksById = new Map(), wanted = defRoleNames()) {
  const withRole = members.filter(m => !m.bot && hasDefRole(m.roleNames, wanted));
  if (!withRole.length) return null;
  const normalized = normalizePlayersForMatch(players);
  const out = new Set();
  for (const m of withRole) {
    const p = matchMemberToAlliancePlayer(m, normalized, linksById.get(m.id) ?? []);
    if (p) out.add(p.uid);
  }
  return out;
}
