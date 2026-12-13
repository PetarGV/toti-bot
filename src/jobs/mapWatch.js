// Posts the map watch after each map fetch, in the reports channel.
import { getPrimaryGuild } from '../utils/guild.js';
import { logger } from '../utils/logger.js';
import { leadershipConfig } from '../leadership/config.js';
import { chunkMessage } from '../leadership/report.js';
import { mapWatchConfig, runMapDiff, formatMapWatch } from '../mapwatch/watch.js';
import { mapFetchHooks } from './mapFetch.js';
import { ensureReportsChannel } from './leadership.js';

export async function postMapWatch(client, cfg = leadershipConfig(), mw = mapWatchConfig()) {
  if (!mw.enabled || !cfg.allianceTag) return null;
  const tags = cfg.allianceTags?.length ? cfg.allianceTags : cfg.allianceTag;
  const diff = runMapDiff(tags, mw);
  if (!diff) return null;
  const dateLabel = new Date().toLocaleDateString('en-GB', { timeZone: cfg.timezone, weekday: 'short', day: 'numeric', month: 'short' });
  const text = formatMapWatch({ allianceTag: tags, diff, dateLabel });
  if (!text) { logger.info('Map watch: nothing to report'); return null; }
  const guild = getPrimaryGuild(client);
  if (!guild) return null;
  const channel = await ensureReportsChannel(guild, cfg);
  for (const chunk of chunkMessage(text)) await channel.send({ content: chunk, allowedMentions: { parse: [] } });
  return diff;
}

export function registerMapWatch(client) {
  mapFetchHooks.push(() => postMapWatch(client));
}
