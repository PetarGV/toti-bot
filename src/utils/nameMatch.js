// Fuzzy Discord name ↔ game name matching, for members whose Discord name is
// only *like* their in-game name ("darcklife" = "dracklife.", "Jelic76" =
// "jelic", "Moose" = "IamMoose", "Latoya (cynicalnina)" = "Latoya1876!").
//
// Order of trust, strongest first:
//   1. an /admin link (always wins; a member with any link is never guessed)
//   2. the exact rules: game name contained in nickname / username
//   3. a fuzzy guess, only when it is clearly the best one for both sides
// Anything unclear is returned as `unsure` for leaders to confirm.

import { memberDisplayName, normalizeNameForMatch, normalizePlayersForMatch } from './memberMapMonitor.js';
import { matchMemberToAlliancePlayer } from '../leadership/report.js';

export const AUTO_SCORE = 0.75;
export const SUGGEST_SCORE = 0.5;
const MARGIN = 0.1;

const lettersOnly = s => s.replace(/\p{Number}+/gu, '');

function tokens(raw) {
  return String(raw ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{Letter}\p{Number}]+/u)
    .map(lettersOnly)
    .filter(t => t.length >= 4);
}

// Optimal string alignment distance (edits + swapped neighbours), with an
// early exit once it can't be <= max.
export function editDistance(a, b, max = 3) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const rows = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(rows[i - 1][j] + 1, row[j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, rows[i - 2][j - 2] + 1);
      row.push(v);
      best = Math.min(best, v);
    }
    if (best > max) return max + 1;
    rows.push(row);
  }
  return rows[a.length][b.length];
}

const commonPrefix = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };

// 0..1: how alike a Discord name and a game name are. >= AUTO_SCORE is safe
// enough to link on its own (if unambiguous); >= SUGGEST_SCORE is worth asking.
export function nameSimilarity(memberName, playerName) {
  const m = normalizeNameForMatch(memberName);
  const p = normalizeNameForMatch(playerName);
  if (!m || !p) return 0;
  if (m === p) return 1;
  const ml = lettersOnly(m);
  const pl = lettersOnly(p);
  let score = 0;
  const bump = v => { if (v > score) score = v; };

  // Same name once digits are dropped: "Jelic76" / "jelic".
  if (ml.length >= 4 && ml === pl) bump(0.95);
  // A whole word of one is the other: "Latoya (cynicalnina)" / "Latoya1876!".
  if (pl.length >= 4 && tokens(memberName).includes(pl)) bump(0.9);
  if (ml.length >= 4 && tokens(playerName).includes(ml)) bump(0.9);
  // One contains the other and it's at least half of it: "Moose" / "IamMoose".
  const [short, long] = ml.length <= pl.length ? [ml, pl] : [pl, ml];
  if (short.length >= 4 && long.includes(short) && short.length / long.length >= 0.5) bump(0.8);
  // Typos and swapped letters: "darcklife" / "dracklife", "David8577" / "Davide9577".
  for (const [a, b] of [[ml, pl], [m, p]]) {
    const min = Math.min(a.length, b.length);
    if (min < 5) continue;
    const d = editDistance(a, b, 3);
    if (d === 1) bump(0.85);
    else if (d === 2 && min >= 8) bump(0.75);
    else if (d <= 3 && min >= 8) bump(0.55);
  }
  // Same start only: "Evilstratos" / "EVILAlex". Never enough on its own.
  if (commonPrefix(ml, pl) >= 4) bump(0.5);
  return score;
}

function namesOf(member) {
  return [...new Set([memberDisplayName(member), ...(member.altNames ?? [])].filter(Boolean))];
}

// members: [{ id, displayName, altNames?, bot? }]
// players: alliance players to match against (the whole confederation, so a
//          member of one alliance is never guessed onto a player of another).
// linksById: Map(discordId -> [ign]) from /admin link.
// Returns { byId: Map(memberId -> player), fuzzy: [{ member, player, score }],
//           unsure: [{ member, candidates: [{ player, score }] }] }.
export function matchAllMembers(members, players, linksById = new Map()) {
  const normalized = normalizePlayersForMatch(players);
  const humans = members.filter(m => !m.bot);
  const byId = new Map();
  const taken = new Set();
  const open = [];

  for (const m of humans) {
    const links = linksById.get(m.id) ?? [];
    const p = matchMemberToAlliancePlayer(m, normalized, links);
    if (p) { byId.set(m.id, p); taken.add(p.uid); continue; }
    // Leaders already linked this member by hand (maybe to a player outside
    // the alliance): don't second-guess them.
    if (links.length) continue;
    open.push(m);
  }

  const free = normalized.filter(p => !taken.has(p.uid));
  const ranked = open.map(member => {
    const names = namesOf(member);
    const candidates = free
      .map(player => ({ player, score: Math.max(...names.map(n => nameSimilarity(n, player.player))) }))
      .filter(c => c.score >= SUGGEST_SCORE)
      .sort((a, b) => b.score - a.score || a.player.player.localeCompare(b.player.player));
    return { member, candidates };
  }).filter(r => r.candidates.length);

  // A guess is kept only when it's clearly this member's best player, and
  // no other member's guess lands on the same player.
  const guesses = [];
  const unsure = [];
  for (const r of ranked) {
    const [best, next] = r.candidates;
    if (best.score >= AUTO_SCORE && (!next || next.score < best.score - MARGIN)) guesses.push({ member: r.member, player: best.player, score: best.score, r });
    else unsure.push({ member: r.member, candidates: r.candidates.slice(0, 3) });
  }
  const claims = new Map();
  for (const g of guesses) claims.set(g.player.uid, (claims.get(g.player.uid) ?? 0) + 1);
  const fuzzy = [];
  for (const g of guesses) {
    if (claims.get(g.player.uid) > 1) { unsure.push({ member: g.member, candidates: g.r.candidates.slice(0, 3) }); continue; }
    byId.set(g.member.id, g.player);
    fuzzy.push({ member: g.member, player: g.player, score: g.score });
  }
  // A suggestion for a player who now has a member is noise.
  const nowTaken = new Set([...byId.values()].map(p => p.uid));
  const stillUnsure = unsure
    .map(u => ({ member: u.member, candidates: u.candidates.filter(c => !nowTaken.has(c.player.uid)) }))
    .filter(u => u.candidates.length);

  const byName = (a, b) => memberDisplayName(a.member).localeCompare(memberDisplayName(b.member));
  return { byId, fuzzy: fuzzy.sort(byName), unsure: stillUnsure.sort(byName) };
}
