import { leaderboard, getRoom, discordTotal } from '../pushrooms/store.js';
import { totalsLine } from '../pushrooms/handler.js';

const PERIODS = { week: 7, month: 30, all: 0 };

export async function handlePushesCommand(interaction) {
  const sub = interaction.options.getSubcommand();
  if (sub === 'status') {
    const room = getRoom(interaction.channelId);
    if (!room) return interaction.reply({ content: 'This channel is not a push room.', ephemeral: true });
    return interaction.reply({ content: `📦 ${room.village}\n${totalsLine(room, discordTotal(room.channel_id))}`, allowedMentions: { parse: [] } });
  }
  const period = interaction.options.getString('period') ?? 'week';
  const days = PERIODS[period] ?? 7;
  const since = days ? Math.floor(Date.now() / 1000) - days * 86400 : 0;
  const rows = leaderboard(since, 15);
  const title = period === 'all' ? 'all time' : `last ${days} days`;
  if (rows.length === 0) return interaction.reply({ content: `🏆 No pushes recorded (${title}).`, allowedMentions: { parse: [] } });
  const medal = i => ['🥇', '🥈', '🥉'][i] ?? `${i + 1}.`;
  const lines = rows.map((r, i) => `${medal(i)} **${r.name}** ${Number(r.total).toLocaleString('en-US')} (${r.entries} sends, ${r.pushes} pushes)`);
  return interaction.reply({ content: `🏆 **Push leaderboard: ${title}**\n${lines.join('\n')}`, allowedMentions: { parse: [] } });
}
