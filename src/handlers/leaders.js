import { runLeadersReport, runRoomsUpkeep } from '../jobs/leadership.js';
import { runActivityReport } from '../jobs/activity.js';
import { callStats } from '../defhelper/store.js';
import { logger } from '../utils/logger.js';
import { backfillTravcoThreads } from '../travcothreads/handler.js';
import { translateToday } from './autoTranslate.js';
import { leadershipConfig } from '../leadership/config.js';
import { syncTravco } from '../travco/sync.js';

export async function handleLeadersCommand(interaction) {
  const sub = interaction.options.getSubcommand();
  await interaction.deferReply({ ephemeral: true });
  try {
    if (sub === 'report') {
      const channel = await runLeadersReport(interaction.client);
      return interaction.editReply({ content: `✅ Leaders' report posted in <#${channel.id}>.` });
    }
    if (sub === 'rooms') {
      const { created, sorted, plan, thread } = await runRoomsUpkeep(interaction.client);
      return interaction.editReply({
        content: `✅ Rooms checked: ${created.length} created, ${plan?.missing.length ?? 0} without a room, ${plan?.ownerless.length ?? 0} ownerless${sorted ? ', re-sorted' : ''}. Details in ${thread ? `<#${thread.id}>` : 'the reports channel'}.`,
      });
    }
    if (sub === 'defcalls') {
      const days = interaction.options.getInteger('days') ?? 7;
      const rows = callStats(Math.floor(Date.now() / 1000) - days * 86400);
      if (!rows.length) return interaction.editReply({ content: `No def calls recorded in the last ${days} days.` });
      const lines = rows.slice(0, 25).map(r => `• <t:${r.created_at}:d> (${r.x}|${r.y}) ${r.village ?? ''} · could land ${r.could} · pinged ${r.pinged} · answered ${r.answered}${r.needed ? ` · ${Number(r.sent_total).toLocaleString('en-US')}/${Number(r.needed).toLocaleString('en-US')}` : ''}`);
      return interaction.editReply({ content: `🛡️ **Def calls, last ${days} days (${rows.length})**\n${lines.join('\n')}`.slice(0, 1990) });
    }
    if (sub === 'travco-sync') {
      const { villages, withTs } = await syncTravco();
      return interaction.editReply({ content: `✅ Travco: ${villages} villages read, ${withTs} with a Tournament Square. Def call times use them now.` });
    }
    if (sub === 'travco-threads') {
      const results = await backfillTravcoThreads(interaction.guild, { limit: interaction.options.getInteger('limit') ?? 100 });
      if (!results.length) return interaction.editReply({ content: 'No Travco feed channels found (TRAVCO_THREAD_CHANNELS).' });
      const lines = results.map(r => r.missing.length
        ? `• <#${r.channel.id}>: skipped, TotiBot is missing ${r.missing.join(', ')}`
        : `• <#${r.channel.id}>: moved ${r.moved} Travco post${r.moved === 1 ? '' : 's'}`);
      return interaction.editReply({ content: `🛡️ **Travco calls**\n${lines.join('\n')}` });
    }
    if (sub === 'translate-today') {
      const channel = interaction.options.getChannel('channel') ?? interaction.channel;
      const count = await translateToday(channel, { timeZone: leadershipConfig().timezone });
      return interaction.editReply({ content: count ? `✅ Translated ${count} message${count === 1 ? '' : 's'} from today in <#${channel.id}>.` : `Nothing left to translate from today in <#${channel.id}>.` });
    }
    if (sub === 'activity') {
      const { channel, scorecard } = await runActivityReport(interaction.client);
      const red = scorecard.rows.filter(r => r.status === 'red').length;
      return interaction.editReply({ content: `✅ Activity scorecard posted in <#${channel.id}> (${scorecard.rows.length} players, ${red} red).` });
    }
    return interaction.editReply({ content: 'Unknown subcommand.' });
  } catch (err) {
    logger.error(`/leaders ${sub} failed:`, err);
    return interaction.editReply({ content: `❌ ${err.message}` });
  }
}
