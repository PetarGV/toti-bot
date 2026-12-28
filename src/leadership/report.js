// Pure logic for the weekly leaders' report. No Discord or DB access here so
// it can be unit tested with plain objects.

import { matchMemberToPlayer, memberDisplayName, normalizeNameForMatch } from '../utils/memberMapMonitor.js';
import { matchAllMembers } from '../utils/nameMatch.js';

// "-" only counts when spaced, so hyphenated names ("Annie-Case") survive.
const SEPARATORS = /\s+[-–—]+>?\s+|\s*(?:[:|=→]|->|=>)\s*|\s+(?:sitters?|sat by)\b/i;

// Which players have a sitter listed? The sitter list is free text, so we read
// each line's "owner" part: the text before the first separator
// ("Player - Sitter1, Sitter2", "Player: Sitter", "@Member → Sitter").
// A leading <@id> mention is resolved to that member's display name.
export function parseSitterOwners(text, memberNameById = new Map()) {
  const owners = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    let line = rawLine
      .replace(/<@!?(\d+)>/g, (_, id) => memberNameById.get(id) ?? '')
      .replace(/^\s*(?:(?:[>*•·#]+|[-–]\s|\d+[.)]\s)\s*)*/, '')
      .replace(/[*_~`]/g, '')
      .trim();
    if (!line) continue;
    const owner = line.split(SEPARATORS)[0];
    const normalized = normalizeNameForMatch(owner);
    if (normalized) owners.push(normalized);
  }
  return owners;
}

export function playersWithoutSitter(players, ownerNames) {
  const owners = new Set(ownerNames);
  const ownerList = [...owners];
  return players.filter(p => {
    const n = normalizeNameForMatch(p.player);
    if (!n) return false;
    if (owners.has(n)) return false;
    // Owner part may carry extra words ("[AXE] Player", "Player (Gaul)").
    return !ownerList.some(o => o.includes(n));
  });
}

// Which alliance player is this member? A manual /admin link first (always
// wins), then the server nickname, then their Discord username / global name.
// Exact rules only; matchAllMembers (utils/nameMatch.js) adds fuzzy guesses.
export function matchMemberToAlliancePlayer(member, normalizedPlayers, linkedIgns = []) {
  for (const ign of linkedIgns) {
    const n = normalizeNameForMatch(ign);
    const p = normalizedPlayers.find(x => x.normalizedName === n);
    if (p) return p;
  }
  const byNick = matchMemberToPlayer(member, normalizedPlayers);
  if (byNick.status === 'matched') return byNick.player;
  for (const alt of member.altNames ?? []) {
    const r = matchMemberToPlayer({ displayName: alt }, normalizedPlayers);
    if (r.status === 'matched') return r.player;
  }
  return null;
}

// members: [{ id, displayName, altNames?, roleNames: string[], bot? }]
// players: [{ uid, player, villages, population }] — alliance players only
// matchPool: every confederation player (defaults to players), so a member is
//            never guessed onto this alliance's player when they're another's
// linksById: Map(discordId -> [ign]) from /admin link
export function compareDiscordToGame({ members, players, memberRoleName, leaderRoleNames = [], linksById = new Map(), discordExempt = [], matchPool = players }) {
  const exemptSet = new Set(discordExempt.map(normalizeNameForMatch).filter(Boolean));
  const humans = members.filter(m => !m.bot);
  const pool = [...matchPool];
  for (const p of players) if (!pool.some(x => x.uid === p.uid)) pool.push(p);
  const match = matchAllMembers(humans, pool, linksById);
  const ours = new Set(players.map(p => p.uid));
  const memberByUid = new Map();
  const matchedMemberIds = new Set();

  for (const member of humans) {
    const player = match.byId.get(member.id);
    if (!player) continue;
    matchedMemberIds.add(member.id);
    if (!ours.has(player.uid)) continue;
    const list = memberByUid.get(player.uid) ?? [];
    list.push(member);
    memberByUid.set(player.uid, list);
  }

  const notOnDiscord = [];
  const exempt = [];
  const missingRole = [];
  for (const player of players) {
    const found = memberByUid.get(player.uid);
    if (!found) {
      (exemptSet.has(normalizeNameForMatch(player.player)) ? exempt : notOnDiscord).push(player);
      continue;
    }
    if (!found.some(m => m.roleNames.includes(memberRoleName))) {
      missingRole.push({ player, members: found });
    }
  }

  const leaderSet = new Set(leaderRoleNames);
  const roleButNotInGame = humans.filter(m =>
    m.roleNames.includes(memberRoleName)
    && !matchedMemberIds.has(m.id)
    && !m.roleNames.some(r => leaderSet.has(r)),
  );

  const fuzzy = match.fuzzy.filter(f => ours.has(f.player.uid));
  const unsure = match.unsure.filter(u => u.candidates.some(c => ours.has(c.player.uid)));
  return { notOnDiscord, exempt, missingRole, roleButNotInGame, fuzzy, unsure };
}

// current/previous: [{ uid, player, population, villages, alliance? }]
// allianceTag: the alliance `current` belongs to. `previous` may hold the whole
// confederation: joined/left then only look at this alliance, while growth
// still works for someone who moved over from another one.
export function growthSince(current, previous, allianceTag = '') {
  const tag = String(allianceTag ?? '').toLowerCase();
  const inTag = p => String(p.alliance ?? '').toLowerCase() === tag;
  const prevByUid = new Map(previous.map(p => [p.uid, p]));
  const curUids = new Set(current.map(p => p.uid));
  const rows = [];
  const joined = [];
  for (const p of current) {
    const before = prevByUid.get(p.uid);
    if (!before) { joined.push(p); continue; }
    // A null alliance is unknown (old snapshot), not a move.
    if (tag && before.alliance != null && !inTag(before)) joined.push(p);
    rows.push({
      ...p,
      delta: Number(p.population ?? 0) - Number(before.population ?? 0),
      villageDelta: Number(p.villages ?? 0) - Number(before.villages ?? 0),
    });
  }
  const left = previous.filter(p => !curUids.has(p.uid) && (!tag || inTag(p)));
  rows.sort((a, b) => b.delta - a.delta || a.player.localeCompare(b.player));
  return {
    top: rows.filter(r => r.delta > 0).slice(0, 5),
    stalled: rows.filter(r => r.delta <= 0).sort((a, b) => a.delta - b.delta || a.player.localeCompare(b.player)),
    joined,
    left,
    averageDelta: rows.length ? Math.round(rows.reduce((s, r) => s + r.delta, 0) / rows.length) : 0,
  };
}

function listOrNone(items, render, max = 40) {
  if (items.length === 0) return '• none ✅';
  const shown = items.slice(0, max).map(i => `• ${render(i)}`);
  if (items.length > max) shown.push(`• …and ${items.length - max} more`);
  return shown.join('\n');
}

// Plain names: mentions of members the reader's client hasn't loaded render as @unknown-user.
const mention = m => `**${m.displayName}**`;

export function formatLeadersReport({
  allianceTag, dateLabel, comparison, noSitter, sitterChannelFound, sitterListEmpty = false, growth, growthBaseDay, mapAgeHours,
  todo = null, showTodo = true,
}) {
  const parts = [];
  parts.push(`# 📋 ${allianceTag} weekly leaders' report — ${dateLabel}`);
  if (mapAgeHours != null && mapAgeHours > 30) {
    parts.push(`⚠️ Map data is ${Math.round(mapAgeHours)}h old, so this report may be out of date.`);
  }

  parts.push(`## 🎮 In ${allianceTag} in game but not on Discord (${comparison.notOnDiscord.length})`);
  parts.push(listOrNone(comparison.notOnDiscord, p => `**${p.player}** (${p.population} pop, ${p.villages} vil)`));
  if (comparison.exempt?.length) {
    parts.push(`_Can't join Discord, not counted: ${comparison.exempt.map(p => p.player).join(', ')}_`);
  }

  if (comparison.fuzzy?.length) {
    parts.push(`## 🔗 Matched by similar name (${comparison.fuzzy.length})`);
    parts.push(listOrNone(comparison.fuzzy, f => `**${f.member.displayName}** → ${f.player.player}`));
    parts.push('_Wrong one? `/admin link` the member to their real game name and the guess is dropped._');
  }
  if (comparison.unsure?.length) {
    parts.push(`## 🤔 Possible matches, please confirm (${comparison.unsure.length})`);
    parts.push(listOrNone(comparison.unsure, u => `**${u.member.displayName}** → ${u.candidates.map(c => `${c.player.player}?`).join(' / ')}`));
    parts.push('_Not linked automatically. If right, use `/admin link` (member, game name)._');
  }

  parts.push(`## 🏷️ On Discord but missing the ${allianceTag} role (${comparison.missingRole.length})`);
  parts.push(listOrNone(comparison.missingRole, r => `**${r.player.player}** → ${r.members.map(mention).join(', ')}`));

  parts.push(`## ❓ Have the ${allianceTag} role but not found in ${allianceTag} in game (${comparison.roleButNotInGame.length})`);
  parts.push('_Left the alliance, or their server nickname doesn\'t contain their game name._');
  parts.push(listOrNone(comparison.roleButNotInGame, m => mention(m)));

  if (sitterChannelFound && sitterListEmpty) {
    parts.push('## 🪑 Sitters');
    parts.push('The sitter list channel is empty, so the sitter check is skipped until leaders fill it in.');
  } else if (sitterChannelFound) {
    parts.push(`## 🪑 No sitter in the sitter list (${noSitter.length})`);
    parts.push(listOrNone(noSitter, p => `**${p.player}**`));
  } else {
    parts.push('## 🪑 Sitters');
    parts.push('⚠️ Sitter list channel not found, sitter check skipped.');
  }

  parts.push('## 📈 Growth this week');
  if (!growth) {
    parts.push('_Not enough history yet. The first comparison comes once the bot has a week of daily map snapshots._');
  } else {
    parts.push(`Compared with ${growthBaseDay}. Average change: **${growth.averageDelta >= 0 ? '+' : ''}${growth.averageDelta}** pop.`);
    parts.push('**Top growers**');
    parts.push(listOrNone(growth.top, r => `**${r.player}** +${r.delta} (${r.population} pop)`));
    parts.push(`**No growth or shrinking (${growth.stalled.length})**`);
    parts.push(listOrNone(growth.stalled, r => `**${r.player}** ${r.delta >= 0 ? '+' : ''}${r.delta} (${r.population} pop${r.villageDelta < 0 ? `, ${r.villageDelta} village` : ''})`));
    if (growth.joined.length) parts.push(`**Joined ${allianceTag}:** ${growth.joined.map(p => p.player).join(', ')}`);
    if (growth.left.length) parts.push(`**Left ${allianceTag}:** ${growth.left.map(p => p.player).join(', ')}`);
  }

  if (todo && showTodo) {
    parts.push('## 🗓️ Weekly to-do');
    const ch = id => (id ? `<#${id}>` : null);
    if (todo.reserveChannelId) parts.push(`1. ${ch(todo.reserveChannelId)}: remove reservations older than 7 days, or ones nobody acted on.`);
    const roles = todo.roleLabel ?? allianceTag;
    parts.push(`2. Waiting without the ${roles} role (${todo.waiting.length}): ${todo.waiting.length ? todo.waiting.map(m => `**${m.displayName}**`).join(', ') : 'nobody ✅'}. Check them in game, then give ${roles} or reply.`);
    parts.push(`3. Sitters: copy any new sitters members posted in their personal rooms into ${ch(todo.sitterChannelId) ?? 'the sitter list'}.`);
  }

  return parts.join('\n');
}

// Members with no alliance role and no leader role (bots excluded).
// memberRoleName: one role name or a list (any of them counts).
export function waitingForRole(members, memberRoleName, leaderRoleNames = []) {
  const leaders = new Set(leaderRoleNames);
  const roles = [].concat(memberRoleName);
  return members.filter(m => !m.bot && !roles.some(r => m.roleNames.includes(r)) && !m.roleNames.some(r => leaders.has(r)))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

// Split text into Discord-sized messages on line boundaries.
export function chunkMessage(text, limit = 1900) {
  const chunks = [];
  let current = '';
  for (const line of text.split('\n')) {
    const piece = line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
    if (current.length + piece.length + 1 > limit) {
      if (current) chunks.push(current);
      current = piece;
    } else {
      current = current ? `${current}\n${piece}` : piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export { memberDisplayName };
