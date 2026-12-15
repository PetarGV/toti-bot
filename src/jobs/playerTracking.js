// After each map fetch: village/alliance history for the player cards, and a
// "no growth for N days" alert in the reports channel.
import { prepare } from '../db/client.js';
import { getPrimaryGuild } from '../utils/guild.js';
import { logger } from '../utils/logger.js';
import { leadershipConfig, unitConfigs } from '../leadership/config.js';
import { currentAlliancePlayers, ensureHistoryTable } from '../leadership/history.js';
import { dailyMapThread } from '../leadership/reportThread.js';
import { noGrowthStreak } from '../activity/scorecard.js';
import { recordMapChanges, claimStallAlert, pruneMessages } from '../players/tracking.js';
import { sitterNetwork } from '../players/insights.js';
import { findPlayer } from '../players/card.js';
import { mapFetchHooks } from './mapFetch.js';
import { ensureReportsChannel } from './leadership.js';

// [{ uid, player, streak, sitsFor: [names] }] newly stalled (one alert per stall).
export function findNewStalls(cfg = leadershipConfig(), now = new Date()) {
  if (!cfg.allianceTag) return [];
  ensureHistoryTable();
  const out = [];
  for (const p of currentAlliancePlayers(cfg.allianceTag)) {
    const series = prepare('SELECT day, population FROM alliance_pop_history WHERE uid = ? ORDER BY day').all(p.uid);
    const streak = noGrowthStreak(series);
    if (streak < cfg.stallDays) continue;
    if (!claimStallAlert(p.uid, streak, now)) continue;
    let sitsFor = [];
    try {
      const resolve = name => (name.length >= 3 ? findPlayer(name, cfg.allianceTag) : null);
      sitsFor = sitterNetwork(p, { resolve, stallDays: cfg.stallDays }).sitsFor.map(s => s.name);
    } catch {}
    out.push({ uid: p.uid, player: p.player, population: p.population, streak, sitsFor });
  }
  return out.sort((a, b) => b.streak - a.streak || a.player.localeCompare(b.player));
}

export function formatStallAlert(rows, allianceTag, stallDays) {
  if (!rows.length) return null;
  const L = [`## ⏸ ${allianceTag}: no growth for ${stallDays}+ days`];
  for (const r of rows) {
    L.push(`• **${r.player}** ${r.streak} days (pop ${Number(r.population).toLocaleString('en-US')})${r.sitsFor.length ? ` · ⚠️ sitter for ${r.sitsFor.join(', ')}` : ''}`);
  }
  L.push('-# Each player is flagged once per stall. Use `/player view` for the full card.');
  return L.join('\n');
}

// One alert per alliance of the confederation, in the day's map thread.
export async function postStallAlerts(client, cfg = leadershipConfig()) {
  pruneMessages();
  let total = 0;
  const texts = [];
  for (const unit of unitConfigs(cfg)) {
    const rows = findNewStalls(unit);
    const text = formatStallAlert(rows, unit.allianceTag, unit.stallDays);
    if (!text) continue;
    texts.push(text);
    total += rows.length;
  }
  if (!texts.length) return total;
  const guild = getPrimaryGuild(client);
  if (!guild) return total;
  const channel = await ensureReportsChannel(guild, cfg);
  await dailyMapThread(channel, cfg, texts);
  return total;
}

export function registerPlayerTracking(client) {
  // Runs inside fetchMap's hook loop, after x_world and the snapshots are saved.
  mapFetchHooks.unshift(() => {
    const r = recordMapChanges();
    if (r.villages || r.moves) logger.info(`Player tracking: ${r.villages} new villages, ${r.moves} alliance changes`);
  });
  mapFetchHooks.push(() => postStallAlerts(client));
}
