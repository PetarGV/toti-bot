// Player card: everything the bot knows about one player.
import { prepare } from '../db/client.js';
import { normalizeNameForMatch } from '../utils/memberMapMonitor.js';
import { getTribe } from '../utils/tribes.js';
import { noGrowthStreak, STATUS } from '../activity/scorecard.js';
import { ensureActivityTables } from '../activity/store.js';
import { ensurePushTables } from '../pushrooms/store.js';
import { ensureDefTables } from '../defhelper/store.js';
import { ensureHistoryTable } from '../leadership/history.js';
import { CHECKIN_LABELS } from './checkin.js';
import { checkinsFor, notesFor } from './store.js';

const SPARK = '▁▂▃▄▅▆▇█';
export function sparkline(values) {
  if (values.length < 2) return '';
  const min = Math.min(...values); const max = Math.max(...values);
  return values.map(v => SPARK[max === min ? 3 : Math.round(((v - min) / (max - min)) * 7)]).join('');
}

export function playerNames(prefix = '', limit = 25) {
  const n = normalizeNameForMatch(prefix);
  const rows = prepare(`SELECT player, MAX(alliance) AS alliance, SUM(population) AS pop FROM x_world
                        WHERE uid IS NOT NULL AND uid > 1 GROUP BY uid ORDER BY pop DESC`).all();
  return rows.filter(r => !n || normalizeNameForMatch(r.player).includes(n)).slice(0, limit);
}

// Best match for a typed name: exact, then starts-with, then contains (AXE first).
export function findPlayer(name, allianceTag = '') {
  const n = normalizeNameForMatch(name);
  if (!n) return null;
  const rows = prepare(`SELECT uid, player, MAX(alliance) AS alliance, MAX(tid) AS tid, COUNT(*) AS villages, SUM(population) AS population
                        FROM x_world WHERE uid IS NOT NULL AND uid > 1 GROUP BY uid`).all();
  const keyed = rows.map(r => ({ ...r, key: normalizeNameForMatch(r.player) }));
  const ours = r => (String(r.alliance ?? '').toLowerCase() === allianceTag.toLowerCase() ? 0 : 1);
  for (const test of [r => r.key === n, r => r.key.startsWith(n), r => r.key.includes(n)]) {
    const hits = keyed.filter(test).sort((a, b) => ours(a) - ours(b) || b.population - a.population);
    if (hits.length) return hits[0];
  }
  return null;
}

const DAY = 86400;
export function collectCard(player, { memberIds = [], allianceTag = '', now = Math.floor(Date.now() / 1000) } = {}) {
  ensureHistoryTable(); ensureActivityTables(); ensurePushTables(); ensureDefTables();
  const key = normalizeNameForMatch(player.player);
  const villages = prepare('SELECT x, y, village, population FROM x_world WHERE uid = ? ORDER BY population DESC').all(player.uid);
  const history = prepare('SELECT day, population, villages FROM alliance_pop_history WHERE uid = ? ORDER BY day').all(player.uid);
  const dayAgo = d => new Date((now - d * DAY) * 1000).toISOString().slice(0, 10);
  const at = d => [...history].reverse().find(h => h.day <= dayAgo(d));
  const pop = Number(player.population);
  const g7 = at(7) ? pop - at(7).population : null;
  const g30 = at(30) ? pop - at(30).population : null;
  const last30 = history.filter(h => h.day >= dayAgo(30)).map(h => h.population);

  let rank = null;
  if (allianceTag && String(player.alliance ?? '').toLowerCase() === allianceTag.toLowerCase()) {
    const all = prepare(`SELECT uid, SUM(population) AS p FROM x_world WHERE LOWER(alliance) = LOWER(?) AND uid > 1 GROUP BY uid ORDER BY p DESC`).all(allianceTag);
    rank = { pos: all.findIndex(r => r.uid === player.uid) + 1, of: all.length };
  }

  const weeks = prepare('SELECT week, status FROM activity_weekly WHERE uid = ? ORDER BY week DESC LIMIT 4').all(player.uid);
  const since = (d) => now - d * DAY;
  const ph = memberIds.length ? memberIds.map(() => '?').join(',') : "''";
  const pushDiscord = d => prepare(`SELECT COALESCE(SUM(amount),0) AS t FROM push_entries WHERE created_at >= ? AND (contributor_key IN (${ph}) OR contributor_key = ?)`).get(since(d), ...memberIds, `name:${key}`).t;
  const contrib = (kind, d) => prepare('SELECT COALESCE(SUM(amount),0) AS t FROM activity_contrib WHERE kind = ? AND name_key = ? AND created_at >= ?').get(kind, key, since(d)).t;
  const push7 = pushDiscord(7) + contrib('push', 7);
  const pushAll = pushDiscord(3650) + contrib('push', 3650);
  const def7 = contrib('def', 7);
  const defAll = contrib('def', 3650);
  const reach = prepare('SELECT COUNT(*) AS n FROM def_call_reach WHERE uid = ? AND (lands_inf = 1 OR lands_cav = 1)').get(player.uid).n;
  const answered = prepare(`SELECT COUNT(DISTINCT d.call_id) AS n FROM def_call_responses d JOIN def_call_reach r ON r.call_id = d.call_id AND r.uid = ?
                            WHERE d.name_key = ?`).get(player.uid, key).n;

  return {
    player, villages, g7, g30, spark: sparkline(last30), streak: noGrowthStreak(history), historyDays: history.length, rank, weeks,
    push7, pushAll, def7, defAll, reach, answered,
    checkins: checkinsFor(player.uid, player.player, 3), notes: notesFor(player.uid, player.player, 5),
  };
}

const fmt = n => Number(n).toLocaleString('en-US');
const signed = n => (n == null ? 'n/a' : `${n >= 0 ? '+' : ''}${fmt(n)}`);

// discord: { members: [{ id, displayName }], hasRole, roomId } or null
export function formatCard(c, discord = null) {
  const p = c.player;
  const L = [];
  L.push(`## 👤 ${p.player}${p.alliance ? ` [${p.alliance}]` : ''} · ${getTribe(p.tid).name}`);
  L.push(`**Game:** ${fmt(p.population)} pop · ${c.villages.length} village${c.villages.length === 1 ? '' : 's'}${c.rank ? ` · #${c.rank.pos}/${c.rank.of} in alliance` : ''}`);
  L.push(`Growth: 7d ${signed(c.g7)} · 30d ${signed(c.g30)}${c.streak >= 1 ? ` · ⏸ ${c.streak}d no growth` : ''}`);
  if (c.spark) L.push(`30 days: \`${c.spark}\``);
  else L.push(`-# History builds from daily map snapshots (${c.historyDays} so far).`);
  L.push(`Villages: ${c.villages.slice(0, 6).map(v => `(${v.x}|${v.y}) ${v.population}`).join(' · ')}${c.villages.length > 6 ? ' …' : ''}`);
  L.push(`**Activity:** ${c.weeks.length ? c.weeks.map(w => `${STATUS[w.status] ?? '⚪'} ${w.week.slice(5)}`).join(' · ') : 'no scorecard yet'}`);
  L.push(`**Contribution:** push ${fmt(c.push7)} this week (${fmt(c.pushAll)} total) · def ${fmt(c.def7)} this week (${fmt(c.defAll)} total) · def calls answered ${c.answered}/${c.reach} they could reach`);
  if (discord) {
    const who = discord.members.length ? discord.members.map(m => `**${m.displayName}**`).join(', ') : 'not found on Discord';
    L.push(`**Discord:** ${who}${discord.members.length ? ` · role ${discord.hasRole ? '✅' : '❌'} · room ${discord.roomId ? `<#${discord.roomId}>` : '❌'}` : ''}`);
  }
  const ci = c.checkins[0];
  if (ci) {
    const f = ci.fields;
    L.push(`**Check-in** <t:${ci.created_at}:d>: ${Object.entries(CHECKIN_LABELS).filter(([k]) => f[k]).map(([k, label]) => `${label}: ${f[k]}`).join(' · ')}`);
    const att = ci.attachments ?? {};
    if (att.url) L.push(`${att.count ? `📷 ${att.count} screenshot(s) · ` : ''}[open check-in](${att.url})`);
    if (c.checkins.length > 1) L.push(`-# ${c.checkins.length - 1} earlier check-in(s) on file.`);
  } else {
    L.push('**Check-in:** none yet');
  }
  if (c.notes.length) {
    L.push('**Leader notes:**');
    L.push(...c.notes.map(n => `• <t:${n.created_at}:d> ${n.author_name}: ${n.text}`));
  }
  return L.join('\n').slice(0, 3900);
}
