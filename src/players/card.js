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
import { mapDistance } from '../defhelper/reach.js';
import { villageLog, allianceStint, chatActivity, rankTrend, badgesFor, playerFields, BADGES } from './tracking.js';
import { sitterNetwork, nearestAllies, fmtDuration } from './insights.js';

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
  // allianceTag: one tag or a list (confederation); those players come first.
  const tags = [].concat(allianceTag ?? []).map(t => String(t).toLowerCase());
  const ours = r => (tags.includes(String(r.alliance ?? '').toLowerCase()) ? 0 : 1);
  for (const test of [r => r.key === n, r => r.key.startsWith(n), r => r.key.includes(n)]) {
    const hits = keyed.filter(test).sort((a, b) => ours(a) - ours(b) || b.population - a.population);
    if (hits.length) return hits[0];
  }
  return null;
}

const DAY = 86400;
export function collectCard(player, { memberIds = [], allianceTag = '', confedTags = null, now = Math.floor(Date.now() / 1000), core = null, stallDays = 3, defenders = null } = {}) {
  ensureHistoryTable(); ensureActivityTables(); ensurePushTables(); ensureDefTables();
  const key = normalizeNameForMatch(player.player);
  const log = villageLog(player.uid);
  const villages = prepare('SELECT x, y, village, population FROM x_world WHERE uid = ? ORDER BY population DESC').all(player.uid)
    .map(v => ({ ...v, log: log.get(`${v.x}|${v.y}`) ?? null }));
  const history = prepare('SELECT day, population, villages FROM alliance_pop_history WHERE uid = ? ORDER BY day').all(player.uid);
  const dayAgo = d => new Date((now - d * DAY) * 1000).toISOString().slice(0, 10);
  const at = d => [...history].reverse().find(h => h.day <= dayAgo(d));
  const pop = Number(player.population);
  const g7 = at(7) ? pop - at(7).population : null;
  const g30 = at(30) ? pop - at(30).population : null;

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

  const fields = playerFields(player.uid);
  const capital = fields?.capital_x != null ? { x: fields.capital_x, y: fields.capital_y } : null;
  const home = capital ?? villages[0] ?? null;
  const villageAt = (pt) => villages.find(v => v.x === pt.x && v.y === pt.y) ?? null;
  const hammers = (fields?.hammers ?? []).map(h => ({ ...h, village: villageAt(h) }));
  const dated = villages.filter(v => v.log?.day).map(v => v.log.day).sort();
  // confedTags: every alliance of the confederation; neighbours (who can def)
  // come from all of them.
  const friends = confedTags?.length ? confedTags : [allianceTag].filter(Boolean);
  const isOurs = friends.some(t => String(player.alliance ?? '').toLowerCase() === String(t).toLowerCase());
  const resolve = (name) => (normalizeNameForMatch(name).length >= 3 ? findPlayer(name, friends) : null);
  const badges = badgesFor(player.uid);

  return {
    player, villages, newVillages30: dated.filter(d => d >= dayAgo(30)).length, lastNewVillage: dated[dated.length - 1] ?? null,
    stint: allianceStint(player.uid), chat: chatActivity(memberIds, now), trend: rankTrend(player.uid),
    defOnly: !!defenders, capital, capitalVillage: capital ? villageAt(capital) : null, hammers, home, homeIsCapital: !!capital,
    croppers: fields?.croppers ?? null, coreDistance: core && home ? mapDistance(home, core) : null, core,
    neighbours: isOurs && home ? nearestAllies(player.uid, friends, 3, { x: home.x, y: home.y }, defenders) : [],
    sitters: isOurs ? sitterNetwork(player, { resolve, stallDays, now }) : null,
    badges: { week: badges[0]?.week ?? null, latest: badges.filter(b => b.week === badges[0]?.week), counts: badges.reduce((m, b) => ({ ...m, [b.badge]: (m[b.badge] ?? 0) + 1 }), {}) }, g7, g30, streak: noGrowthStreak(history), historyDays: history.length, rank, weeks,
    push7, pushAll, def7, defAll, reach, answered,
    checkins: checkinsFor(player.uid, player.player, 3), notes: notesFor(player.uid, player.player, 5),
  };
}

const fmt = n => Number(n).toLocaleString('en-US');
const signed = n => (n == null ? 'n/a' : `${n >= 0 ? '+' : ''}${fmt(n)}`);

// discord: { members: [{ id, displayName }], hasRole, roomId, exempt } or null
export function formatCard(c, discord = null) {
  const p = c.player;
  const L = [];
  L.push(`## 👤 ${p.player}${p.alliance ? ` [${p.alliance}]` : ''} · ${getTribe(p.tid).name}`);
  L.push(`**Game:** ${fmt(p.population)} pop · ${c.villages.length} village${c.villages.length === 1 ? '' : 's'}${c.rank ? ` · #${c.rank.pos}/${c.rank.of} in alliance` : ''}`);
  L.push(`Growth: 7d ${signed(c.g7)} · 30d ${signed(c.g30)}${c.streak >= 1 ? ` · ⏸ ${c.streak}d no growth` : ''}`);
  const short = d => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const how = v => (!v.log || v.log.how === 'before' ? '' : v.log.how === 'conquered' ? ` ⚔️ ${short(v.log.day)}${v.log.from_player ? ` from ${v.log.from_player}` : ''}` : ` 🏠 ${short(v.log.day)}`);
  const vil = (pt, v) => `(${pt.x}|${pt.y})${v ? ` ${fmt(v.population)} pop${how(v)}` : ' (not theirs on the map)'}`;
  const keyV = [];
  keyV.push(c.capital ? `👑 Capital ${vil(c.capital, c.capitalVillage)}` : '👑 Capital not set');
  for (const h of c.hammers) keyV.push(`⚔️ Hammer ${vil(h, h.village)}`);
  if (!c.hammers.length) keyV.push('⚔️ Hammer not set');
  L.push(`**Villages:** ${keyV.join(' · ')}`);
  if (!c.capital || !c.hammers.length) L.push('-# Set with `/player set`, or the player adds "Capital: x|y" and "Hammer: x|y" to their check-in.');
  L.push(`Expansion: ${c.newVillages30} new village(s) in 30 days${c.lastNewVillage ? ` · last on ${short(c.lastNewVillage)}` : ''}${c.villages.some(v => v.log?.how === 'before') ? ' (older villages predate tracking)' : ''}`);
  if (c.croppers) L.push(`**Croppers:** ${c.croppers}`);
  const fromWhat = c.home ? (c.homeIsCapital ? `capital (${c.home.x}|${c.home.y})` : `biggest village (${c.home.x}|${c.home.y}), capital not set`) : null;
  if (c.coreDistance != null) L.push(`**Distance to core** (${c.core.x}|${c.core.y}): ${c.coreDistance.toFixed(1)} fields from their ${fromWhat}`);
  if (c.neighbours.length) L.push(`**Nearest ${p.alliance}${c.defOnly ? ' defenders (DEF/Hybrid)' : ''} to their ${c.homeIsCapital ? 'capital' : 'biggest village'}:** ${c.neighbours.map(n => `${n.player} ${n.distance.toFixed(1)} fields, def in ~${fmtDuration(n.infHours)}`).join(' · ')}`);
  if (c.neighbours.length) L.push('-# Def time = how long that player\'s slowest def unit walks from their closest village.');
  if (c.stint) {
    const st = c.stint;
    L.push(st.known ? `**In ${st.tag || 'no alliance'} since** ${short(st.since)}${st.from ? ` (came from ${st.from})` : ''}` : `**In ${st.tag || 'no alliance'}** since before tracking started (${short(st.since)})`);
  }
  if (c.trend) {
    const arrow = ch => (ch == null || ch === 0 ? '' : ch > 0 ? ` ▲${ch}` : ` ▼${-ch}`);
    L.push(`**Weekly rank** (${short(c.trend.week)}): population #${c.trend.pop}${arrow(c.trend.popChange)} · contribution #${c.trend.contrib}${arrow(c.trend.contribChange)}`);
  }
  const counts = Object.entries(c.badges.counts);
  if (counts.length) L.push(`**Badges:** ${counts.map(([k, n]) => `${BADGES[k]?.icon ?? '🏅'} ${BADGES[k]?.label ?? k} ×${n}`).join(' · ')}`);
  L.push(`**Activity:** ${c.weeks.length ? c.weeks.map(w => `${STATUS[w.status] ?? '⚪'} ${w.week.slice(5)}`).join(' · ') : 'no scorecard yet'}`);
  L.push(`**Contribution:** push ${fmt(c.push7)} this week (${fmt(c.pushAll)} total) · def ${fmt(c.def7)} this week (${fmt(c.defAll)} total) · def calls answered ${c.answered}/${c.reach} they could reach`);
  if (discord) {
    const who = discord.members.length ? discord.members.map(m => `**${m.displayName}**`).join(', ') : (discord.exempt ? "can't join Discord (exempt)" : 'not found on Discord');
    const joined = discord.joinedAt ? ` · joined <t:${Math.floor(discord.joinedAt / 1000)}:d>` : '';
    L.push(`**Discord:** ${who}${discord.members.length ? ` · role ${discord.hasRole ? '✅' : '❌'} · room ${discord.roomId ? `<#${discord.roomId}>` : '❌'}${joined}` : ''}`);
  }
  if (c.chat) L.push(`**Chat:** ${c.chat.level} · ${c.chat.d7} msgs in 7d, ${c.chat.d30} in 30d${c.chat.last ? ` · last <t:${c.chat.last}:R>` : ''}`);
  if (c.sitters) {
    const s = c.sitters;
    const list = arr => (arr.length ? arr.map(x => `${x.name}${x.inactive.length ? ` ⚠️ (${x.inactive.join(', ')})` : ''}`).join(', ') : 'nobody');
    L.push(`**Sitters:** ${list(s.sitters)} · **sits for:** ${list(s.sitsFor)}${s.hasCheckin ? '' : ' (no check-in yet)'}`);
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
