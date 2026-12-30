import { inactiveUids, findFarms } from '../mapwatch/farms.js';
import { mapWatchConfig } from '../mapwatch/watch.js';
import { leadershipConfig } from '../leadership/config.js';

export async function handleFarmsCommand(interaction) {
  const x = interaction.options.getInteger('x');
  const y = interaction.options.getInteger('y');
  const radius = interaction.options.getInteger('radius') ?? 20;
  const maxPop = interaction.options.getInteger('max_pop') ?? 400;
  const days = interaction.options.getInteger('days') ?? 3;
  const { inactive, snapshots } = inactiveUids(days);
  if (!inactive) {
    return interaction.reply({ ephemeral: true, content: `🌾 Not enough map history yet: ${snapshots} daily snapshot(s), need ${days + 1}. The bot saves one per day.` });
  }
  const cfg = leadershipConfig();
  const excludeTags = [...new Set([...(cfg.allianceTags?.length ? cfg.allianceTags : [cfg.allianceTag]), ...mapWatchConfig().friendlyTags].filter(Boolean))];
  const farms = findFarms({ from: { x, y }, inactive, excludeTags, radius, maxPop });
  if (!farms.length) return interaction.reply({ ephemeral: true, content: `🌾 No inactive villages (no growth for ${days} days, ≤${maxPop} pop) within ${radius} fields of (${x}|${y}).` });
  const lines = farms.map(f => `• (${f.x}|${f.y}) **${f.player}**${f.alliance ? ` [${f.alliance}]` : ''} · ${f.population} pop · ${f.distance.toFixed(1)} fields`);
  return interaction.reply({
    ephemeral: true,
    content: `🌾 **Inactive farms near (${x}|${y})**: no population growth for ${days}+ days, ${excludeTags.join('/')} excluded\n${lines.join('\n')}\n-# Scout before raiding: no growth doesn't always mean no troops.`,
    allowedMentions: { parse: [] },
  });
}
