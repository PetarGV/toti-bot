// Weekly activity scorecard (Discord side): gathers growth, push and def
// numbers, posts the 🟢🟡🔴 scorecard in the reports channel.
import cron from 'node-cron';
import { prepare } from '../db/client.js';
import { getPrimaryGuild } from '../utils/guild.js';
import { logger } from '../utils/logger.js';
import { fetchAllMembers } from '../utils/members.js';
import { leadershipConfig, unitConfigs } from '../leadership/config.js';
import { currentAlliancePlayers, snapshotDaysAgo, ensureHistoryTable, dayString } from '../leadership/history.js';
import { matchAllMembers } from '../utils/nameMatch.js';
import { normalizeNameForMatch, normalizePlayersForMatch } from '../utils/memberMapMonitor.js';
import { leaderboard } from '../pushrooms/store.js';
import { contributionsSince, populationSeries, previousWeekStatus, saveWeeklyStatus } from '../activity/store.js';
import { buildScorecard, formatActivityReport } from '../activity/scorecard.js';
import { ensureReportsChannel, plainMember } from './leadership.js';
import { saveWeeklyRanks, pickBadges, saveBadges } from '../players/tracking.js';
import { postWeeklySummaries } from '../players/handler.js';
import { postReportThread, starterText, dayLabel } from '../leadership/reportThread.js';


// Resolves Discord ids and free-text names to alliance player uids.
export function makeResolver(players, members, linksById = new Map(), matchPool = players) {
  const normalized = normalizePlayersForMatch(players);
  const byName = new Map(normalized.map(p => [p.normalizedName, p.uid]));
  const byMember = new Map();
  const byMemberName = new Map();
  const ours = new Set(players.map(p => p.uid));
  const { byId } = matchAllMembers(members, [...matchPool, ...players.filter(p => !matchPool.some(x => x.uid === p.uid))], linksById);
  for (const m of members) {
    const p = byId.get(m.id);
    if (!p || !ours.has(p.uid)) continue;
    byMember.set(m.id, p.uid);
    for (const n of [m.displayName, ...(m.altNames ?? [])]) {
      const key = normalizeNameForMatch(n);
      if (key && !byMemberName.has(key)) byMemberName.set(key, p.uid);
    }
  }
  return {
    byId: id => byMember.get(id) ?? null,
    byName: key => byName.get(key) ?? byMemberName.get(key) ?? null,
  };
}

function addTo(map, uid, amount) {
  if (uid == null || !amount) return;
  map.set(uid, (map.get(uid) ?? 0) + Number(amount));
}

export function contributionTotals(resolver, since) {
  const push = new Map();
  const def = new Map();
  for (const row of leaderboard(since, 10_000)) {
    const uid = row.key.startsWith('name:') ? resolver.byName(row.key.slice(5)) : resolver.byId(row.key);
    addTo(push, uid, row.total);
  }
  for (const row of contributionsSince('push', since)) addTo(push, resolver.byName(row.key), row.total);
  for (const row of contributionsSince('def', since)) addTo(def, resolver.byName(row.key), row.total);
  return { push, def };
}

function linksById() {
  const map = new Map();
  for (const row of prepare('SELECT discord_id, ign FROM user_ign_links').all()) {
    const list = map.get(row.discord_id) ?? [];
    list.push(row.ign);
    map.set(row.discord_id, list);
  }
  return map;
}

export async function buildActivityReport(guild, cfg = leadershipConfig(), now = new Date()) {
  if (!cfg.allianceTag) throw new Error('ALLIANCE_TAG is not set.');
  ensureHistoryTable();
  const players = currentAlliancePlayers(cfg.allianceTag);
  if (players.length === 0) throw new Error(`No ${cfg.allianceTag} players in the map data. Has the map been fetched?`);
  const members = [...(await fetchAllMembers(guild)).values()].map(plainMember).filter(m => !m.bot);
  const pool = cfg.allianceTags?.length > 1 ? currentAlliancePlayers(cfg.allianceTags) : players;
  const resolver = makeResolver(players, members, linksById(), pool);

  const base = snapshotDaysAgo(7, now);
  const seriesByUid = populationSeries(dayString(new Date(now.getTime() - 14 * 86400_000)));
  const historyDays = prepare('SELECT COUNT(DISTINCT day) AS n FROM alliance_pop_history').get().n;
  const since = Math.floor(now.getTime() / 1000) - 7 * 86400;
  const { push, def } = contributionTotals(resolver, since);
  const week = dayString(now);

  const scorecard = buildScorecard({
    players,
    basePop: new Map((base?.players ?? []).map(p => [p.uid, p.population])),
    seriesByUid,
    pushByUid: push,
    defByUid: def,
    prevStatus: previousWeekStatus(week),
    stallDays: cfg.stallDays,
  });
  const text = formatActivityReport({
    allianceTag: cfg.allianceTag,
    dateLabel: now.toLocaleDateString('en-GB', { timeZone: cfg.timezone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }),
    scorecard,
    baseDay: base?.day,
    stallDays: cfg.stallDays,
    historyDays,
  });
  return { text, scorecard, week };
}

// save: store this week's statuses (scheduled runs only, so a manual check
// mid-week doesn't count as "last week"). One scorecard per alliance of the
// confederation; badges and the personal-room summaries are the main
// alliance's only.
export async function runActivityReport(client, cfg = leadershipConfig(), { save = false } = {}) {
  const guild = getPrimaryGuild(client);
  if (!guild) throw new Error('Bot is not in a server.');
  const channel = await ensureReportsChannel(guild, cfg);
  let first = null;
  const texts = [];
  const done = [];
  for (const unit of unitConfigs(cfg)) {
    if (!unit.primary && currentAlliancePlayers(unit.allianceTag).length === 0) {
      logger.warn(`Activity scorecard: no ${unit.allianceTag} players in the map data, skipped`);
      continue;
    }
    const { text, scorecard, week } = await buildActivityReport(guild, unit);
    texts.push(text);
    done.push(unit.allianceTag);
    if (save) {
      saveWeeklyStatus(week, scorecard.rows);
      saveWeeklyRanks(week, scorecard.rows);
      if (unit.primary) {
        const badges = pickBadges(scorecard.rows);
        saveBadges(week, badges);
        await postWeeklySummaries(guild, unit, scorecard, badges).catch(err => logger.error('Weekly summaries failed:', err));
      }
    }
    first ??= scorecard;
  }
  // One thread per run with every alliance's scorecard; the channel only
  // gets the starter line.
  const day = dayLabel(cfg.timezone);
  const thread = await postReportThread(channel, {
    threadName: `Activity scorecard ${day}`,
    starter: starterText('📊 Weekly activity scorecard', { day, note: done.join(' + ') }),
    texts,
    leaderRoleNames: cfg.leaderRoleNames,
  });
  return { channel: thread ?? channel, scorecard: first };
}

export function startActivityJob(client, cfg = leadershipConfig()) {
  cron.schedule(cfg.activityCron, () => {
    runActivityReport(client, cfg, { save: true }).catch(err => logger.error('Activity report failed:', err));
  }, { timezone: cfg.timezone });
  logger.info(`Activity scorecard scheduled ("${cfg.activityCron}", ${cfg.timezone})`);
}
