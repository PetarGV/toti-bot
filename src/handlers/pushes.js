import { PermissionFlagsBits } from 'discord.js';
import { leaderboard, getRoom, entriesForRoom, discordTotal } from '../pushrooms/store.js';
import { pushConfig, closePushRoom, reopenPushRoom, totalsLine } from '../pushrooms/handler.js';
import { buildPushStatus } from '../pushrooms/status.js';
import { fetchAllMembers } from '../utils/members.js';
import { memberDisplayName } from '../utils/memberMapMonitor.js';
import { leadershipConfig } from '../leadership/config.js';
import { logger } from '../utils/logger.js';

// Members holding the alliance role(s) that see push rooms (AXE + confed).
async function allianceMembers(guild) {
  const cfg = pushConfig();
  const roleNames = [cfg.memberRoleName, ...cfg.confedRoleNames].filter(Boolean);
  if (roleNames.length === 0) return null;
  try {
    const all = await fetchAllMembers(guild);
    return [...all.values()]
      .filter(m => !m.user?.bot && m.roles.cache.some(r => roleNames.includes(r.name)))
      .map(m => ({ id: m.id, displayName: memberDisplayName(m) }));
  } catch (err) {
    logger.warn(`Push status: couldn't fetch members: ${err.message}`);
    return null;
  }
}

const PERIODS = { week: 7, month: 30, all: 0 };

export async function handlePushesCommand(interaction) {
  const sub = interaction.options.getSubcommand();
  if (sub === 'close' || sub === 'reopen') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ content: 'Only leaders can do that.', ephemeral: true });
    }
    const room = getRoom(interaction.channelId);
    if (!room) return interaction.reply({ content: 'This channel is not a push room.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    if (sub === 'close') {
      if (room.status !== 'open') return interaction.editReply('This push is already closed.');
      await closePushRoom(interaction.channel);
      return interaction.editReply('🔒 Push closed. Sends posted here are no longer counted. `/pushes reopen` undoes it.');
    }
    if (room.status === 'open') return interaction.editReply('This push is already open.');
    const res = await reopenPushRoom(interaction.channel);
    const extra = [res.recovered ? `${res.recovered} send(s) posted while it was closed now counted (marked ✅)` : '', res.corrected ? `${res.corrected} edited message(s) recounted` : ''].filter(Boolean).join(', ');
    return interaction.editReply(`🔓 Push reopened${extra ? `: ${extra}` : ''}.\n${totalsLine(res.room, discordTotal(res.room.channel_id))}`);
  }
  if (sub === 'status') {
    const room = getRoom(interaction.channelId);
    if (!room) return interaction.reply({ content: 'This channel is not a push room.', ephemeral: true });
    const post = interaction.options.getBoolean('post') ?? false;
    await interaction.deferReply({ ephemeral: !post });
    // The "nothing logged today" list is for leaders only.
    const isLeader = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ?? false;
    const members = isLeader ? await allianceMembers(interaction.guild) : null;
    const content = buildPushStatus(room, entriesForRoom(room.channel_id), members, { tz: leadershipConfig().timezone });
    return interaction.editReply({ content, allowedMentions: { parse: [] } });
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
