import { runLeadersReport, runRoomsUpkeep } from '../jobs/leadership.js';
import { logger } from '../utils/logger.js';

export async function handleLeadersCommand(interaction) {
  const sub = interaction.options.getSubcommand();
  await interaction.deferReply({ ephemeral: true });
  try {
    if (sub === 'report') {
      const channel = await runLeadersReport(interaction.client);
      return interaction.editReply({ content: `✅ Leaders' report posted in <#${channel.id}>.` });
    }
    if (sub === 'rooms') {
      const { created, sorted, plan } = await runRoomsUpkeep(interaction.client);
      return interaction.editReply({
        content: `✅ Rooms checked: ${created.length} created, ${plan.missing.length} without a room, ${plan.ownerless.length} ownerless${sorted ? ', re-sorted' : ''}. Details in the reports channel.`,
      });
    }
    return interaction.editReply({ content: 'Unknown subcommand.' });
  } catch (err) {
    logger.error(`/leaders ${sub} failed:`, err);
    return interaction.editReply({ content: `❌ ${err.message}` });
  }
}
