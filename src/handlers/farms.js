import { inactiveUids, findFarms } from '../mapwatch/farms.js';
import { farmOwnerId, farmToolReady, friendlyTags, pageUrl } from '../farmtool/sync.js';
import { getSnapshot } from '../farmtool/store.js';

function farmPageReply(interaction) {
  if (farmOwnerId(interaction.guild) !== interaction.user.id) return '🌾 Give coordinates to search around, for example `/farms x:10 y:20`.';
  if (!farmToolReady()) return '🌾 The farm page needs the `TRAVCO_USERNAME` and `TRAVCO_PASSWORD` secrets and `TRAVCO_FARMLIST`.';
  const url = pageUrl({ renew: interaction.options.getBoolean('new_link') ?? false });
  const at = getSnapshot()?.fetchedAt;
  return `🌾 **[Open your farm page](${url})**\n${at ? `Travco was last checked <t:${Math.floor(at / 1000)}:R>.` : 'Travco has not been checked yet: press "Check Travco now" on the page.'}\n-# Only you see this. Anyone with the link can open the page; \`/farms new_link:True\` replaces it.`;
}

export async function handleFarmsCommand(interaction) {
  const x = interaction.options.getInteger('x');
  const y = interaction.options.getInteger('y');
  if (x == null && y == null) return interaction.reply({ ephemeral: true, content: farmPageReply(interaction) });
  if (x == null || y == null) return interaction.reply({ ephemeral: true, content: '🌾 Give both x and y.' });
  const radius = interaction.options.getInteger('radius') ?? 20;
  const maxPop = interaction.options.getInteger('max_pop') ?? 400;
  const days = interaction.options.getInteger('days') ?? 3;
  const { inactive, snapshots } = inactiveUids(days);
  if (!inactive) {
    return interaction.reply({ ephemeral: true, content: `🌾 Not enough map history yet: ${snapshots} daily snapshot(s), need ${days + 1}. The bot saves one per day.` });
  }
  const excludeTags = friendlyTags();
  const farms = findFarms({ from: { x, y }, inactive, excludeTags, radius, maxPop });
  if (!farms.length) return interaction.reply({ ephemeral: true, content: `🌾 No inactive villages (no growth for ${days} days, ≤${maxPop} pop) within ${radius} fields of (${x}|${y}).` });
  const lines = farms.map(f => `• (${f.x}|${f.y}) **${f.player}**${f.alliance ? ` [${f.alliance}]` : ''} · ${f.population} pop · ${f.distance.toFixed(1)} fields`);
  return interaction.reply({
    ephemeral: true,
    content: `🌾 **Inactive farms near (${x}|${y})**: no population growth for ${days}+ days, ${excludeTags.join('/')} excluded\n${lines.join('\n')}\n-# Scout before raiding: no growth doesn't always mean no troops.`,
    allowedMentions: { parse: [] },
  });
}
