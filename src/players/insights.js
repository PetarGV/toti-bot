// Derived player facts: sitter network, nearest alliance neighbours,
// distance to the alliance core, weekly summary text.
import { prepare } from '../db/client.js';
import { normalizeNameForMatch } from '../utils/memberMapMonitor.js';
import { noGrowthStreak, STATUS } from '../activity/scorecard.js';
import { ensureHistoryTable } from '../leadership/history.js';
import { mapDistance, speedsFor } from '../defhelper/reach.js';
import { ensurePlayerTables } from './store.js';
import { chatActivity, BADGES } from './tracking.js';

const lower = s => String(s ?? '').toLowerCase();
const fmt = n => Number(n).toLocaleString('en-US');

export function splitNames(value) {
  return String(value ?? '')
    .split(/\s*[,/&;+]\s*|\s+and\s+|\s+i\s+/i)
    .map(s => s.replace(/[@()[\]]/g, '').trim())
    .filter(s => s && !/^(-|none|no|nobody|n\/?a|nikoj|x)$/i.test(s));
}

// Latest check-in per player (by uid, else name).
function latestCheckins() {
  ensurePlayerTables();
  const rows = prepare('SELECT uid, player, discord_id, fields, created_at FROM player_checkins ORDER BY created_at DESC').all();
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const k = r.uid != null ? `u${r.uid}` : `n${lower(r.player)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ ...r, fields: JSON.parse(r.fields) });
  }
  return out;
}

const sameName = (a, b) => {
  const x = normalizeNameForMatch(a); const y = normalizeNameForMatch(b);
  return x && y && (x === y || (x.length >= 4 && y.length >= 4 && (x.startsWith(y) || y.startsWith(x))));
};

// resolve(name) -> { uid, player } | null (alliance player lookup)
// Returns { sitters: [...], sitsFor: [...] }, each { name, uid, inactive: [reasons] }.
export function sitterNetwork(player, { resolve, stallDays = 3, now = Math.floor(Date.now() / 1000) } = {}) {
  ensureHistoryTable();
  const all = latestCheckins();
  const mine = all.find(c => c.uid === player.uid) ?? all.find(c => sameName(c.player, player.player));
  const sitters = new Map(); const sitsFor = new Map();
  const add = (map, name) => { const k = normalizeNameForMatch(name); if (k && !map.has(k)) map.set(k, name); };
  if (mine) {
    for (const n of [...splitNames(mine.fields.sitter1), ...splitNames(mine.fields.sitter2)]) add(sitters, n);
    for (const n of splitNames(mine.fields.sitsFor)) add(sitsFor, n);
  }
  for (const c of all) {
    if (c === mine) continue;
    const theirSitters = [...splitNames(c.fields.sitter1), ...splitNames(c.fields.sitter2)];
    if (theirSitters.some(n => sameName(n, player.player))) add(sitsFor, c.player);
    if (splitNames(c.fields.sitsFor).some(n => sameName(n, player.player))) add(sitters, c.player);
  }
  const check = (name) => {
    const p = resolve?.(name) ?? null;
    const inactive = [];
    if (p) {
      const series = prepare('SELECT day, population FROM alliance_pop_history WHERE uid = ? ORDER BY day').all(p.uid);
      const streak = noGrowthStreak(series);
      if (streak >= stallDays) inactive.push(`no growth ${streak}d`);
      const ci = all.find(c => c.uid === p.uid);
      const chat = ci?.discord_id ? chatActivity([ci.discord_id], now) : null;
      if (chat?.last && now - chat.last > 7 * 86400) inactive.push('silent on Discord 7d+');
    }
    return { name: p?.player ?? name, uid: p?.uid ?? null, inactive };
  };
  return { sitters: [...sitters.values()].map(check), sitsFor: [...sitsFor.values()].map(check), hasCheckin: !!mine };
}

// Nearest other alliance players (closest village pair) with their def ETA.
// allianceTag: one tag or a list (confederation).
// from: measure from this point (e.g. the capital) instead of every own village.
export function nearestAllies(uid, allianceTag, limit = 3, from = null, onlyUids = null) {
  const tags = [].concat(allianceTag ?? []).map(t => String(t).toLowerCase()).filter(Boolean);
  if (!tags.length) return [];
  const rows = prepare(`SELECT uid, player, tid, x, y FROM x_world WHERE LOWER(alliance) IN (${tags.map(() => '?').join(',')}) AND uid > 1`).all(...tags);
  const mine = from ? [from] : rows.filter(r => r.uid === uid);
  if (!mine.length) {
    mine.push(...prepare('SELECT uid, player, tid, x, y FROM x_world WHERE uid = ?').all(uid));
    if (!mine.length) return [];
  }
  const best = new Map();
  for (const v of rows) {
    if (v.uid === uid || (onlyUids && !onlyUids.has(v.uid))) continue;
    for (const m of mine) {
      const d = mapDistance(m, v);
      const cur = best.get(v.uid);
      if (!cur || d < cur.distance) best.set(v.uid, { uid: v.uid, player: v.player, tid: v.tid, distance: d });
    }
  }
  return [...best.values()].sort((a, b) => a.distance - b.distance).slice(0, limit)
    .map(n => ({ ...n, infHours: n.distance / speedsFor(n.tid).inf }));
}

export const fmtDuration = (hours) => {
  const mins = Math.round(hours * 60);
  return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, '0')}`;
};

// Weekly summary for one player's own room. row: scorecard row; badges: pickBadges() result.
export function formatWeeklySummary({ row, of, badges, trend, dateLabel, allianceTag }) {
  const L = [`## 📅 Your week in ${allianceTag} · ${dateLabel}`];
  const arrow = c => (c == null || c === 0 ? '' : c > 0 ? ` ▲${c}` : ` ▼${-c}`);
  const delta = row.delta == null ? 'no baseline yet' : `${row.delta >= 0 ? '+' : ''}${fmt(row.delta)}${row.pct != null ? ` (${row.pct >= 0 ? '+' : ''}${row.pct.toFixed(1)}%)` : ''}`;
  L.push(`**Population:** ${fmt(row.population)} · this week ${delta}`);
  L.push(`**Growth rank:** #${row.rank} of ${of}${trend ? ` · population rank #${trend.pop}${arrow(trend.popChange)}` : ''}`);
  L.push(`**Pushed:** ${fmt(row.push)} · **Def sent:** ${fmt(row.def)}${trend ? ` · contribution rank #${trend.contrib}${arrow(trend.contribChange)}` : ''}`);
  L.push(`**Status:** ${STATUS[row.status] ?? '⚪'}${row.reasons?.length ? ` ${row.reasons.join(', ')}` : ' all good'}`);
  if (row.streak >= 1) L.push(`⏸ ${row.streak} day(s) without growth at the moment.`);
  const won = Object.entries(badges).filter(([, w]) => w?.uid === row.uid).map(([k]) => `${BADGES[k].icon} **${BADGES[k].label}**`);
  if (won.length) L.push(`🏅 You earned: ${won.join(' · ')}`);
  const all = Object.entries(badges).filter(([, w]) => w).map(([k, w]) => `${BADGES[k].icon} ${BADGES[k].label}: ${w.player} (${k === 'grower' ? '+' : ''}${fmt(w.amount)})`);
  if (all.length) L.push(`-# This week's badges: ${all.join(' · ')}`);
  return L.join('\n');
}
