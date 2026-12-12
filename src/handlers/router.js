import { handleSetup, handleAdmin } from '../commands/admin.js';
import { handleReport } from '../commands/report.js';
import { handleLeadersCommand } from './leaders.js';
import { handlePushesCommand } from './pushes.js';
import { handleFarmsCommand } from './farms.js';
import { handlePlayerCommand, handlePlayerAutocomplete } from '../players/handler.js';
import { handleWhoisCommand, handleWhoisButton, handleWhoisModalSubmit } from './whois.js';
import { handleNearbyCommand, handleNearbyButton, handleNearbyModalSubmit } from './nearby.js';
import { formatDeadline } from '../utils/time.js';
import {
  handleOnboardStartButton,
  handleOnboardAdvanceButton,
  handleOnboardSkipButton,
  handleOnboardSetIgnButton,
  handleOnboardSaveIgnModal,
  handleOnboardSetCoordsButton,
  handleOnboardSaveCoordsModal,
} from './onboarding.js';
import {
  handlePushButton, handlePushCommand, handlePushCreateModal,
  handlePledgeAddButton, handlePledgeWithdrawButton, handlePledgeCloseButton,
  handlePledgeSubmitModal,
} from './resourcePush.js';
import {
  handleCombatButton,
  handleCombatCreateModal,
  handleCombatJoinButton,
  handleCombatWithdrawButton,
  handleCombatCloseButton,
  handleCombatUpdateButton,
  handleCombatJoinModal,
  handleCombatUpdateModal,
  handleCombatPledgeEditButton,
  handleCombatPledgeAddButton,
  handleCombatPledgeAddModal,
  handleCombatPickButton,
  handleCombatPickSelect,
  handleCombatPickContinueButton,
  handleCombatPickModal,
  handleOffenseCommand,
} from './combat.js';
import {
  handleReportChooseButton,
  handleReportPasteButton,
  handleReportManualButton,
  handleReportManualModal,
  handleReclassifyButton,
  handleReclassifySelect,
  handleReportCloseButton,
  handleReportIncomingCommand,
} from './incomingReports.js';
import {
  handleScoutButton,
  handleScoutCreateModal,
  handleScoutJoinButton,
  handleScoutJoinModal,
  handleScoutReportButton,
  handleScoutCloseButton,
  handleScoutReportModal,
  handleScoutCommand,
} from './scoutCall.js';
import { handleStatusCommand, handleStatusButton } from './status.js';
import { handleCallsCommand, handleCallsButton, handleCallsPage } from './callsList.js';
import { handlePushReportPage, handlePushReportSelect, handlePushReportBack } from './pushReport.js';
import { handleResourceRosterPage } from './resourceRoster.js';
import {
  handleProfileButton, handleProfileModal, handleProfileCommand, handleNotifyToggle,
  handleEditIgnButton, handleEditIgnModal,
  handleEditCoordsButton, handleEditCoordsModal,
  handleTribeSelect,
} from './profile.js';
import { handleLeaderboardCommand } from './leaderboard.js';
import {
  handleTimerCommand,
  handleTimerPanelPreset,
  handleTimerPanelCustom,
  handleTimerPanelCustomModal,
  handleTimerPanelPause,
  handleTimerPanelStop,
  handleTimerPanelStatus,
} from './timer.js';
import { handleHelpCommand, handleHelpSelect } from './help.js';
import { handleTranslate } from './translate.js';
import { handleRoleButton, handleRoleSelect } from './roles.js';
import { ROLE_BUTTON_PREFIX, ROLE_SELECT_CUSTOM_ID } from '../utils/roleSelection.js';
import { logger } from '../utils/logger.js';
import { isEnabled, COMMAND_FEATURES, featureForId } from '../utils/features.js';
import {
  handleResolveConflictsButton,
  handleResolveAmbigButton,
  handleConflictPickSelect,
  handleAmbigPickSelect,
  handleAmbigIgnModal,
  handleActButton,
} from './syncResolve.js';
import {
  handleDefCallButton,
  handleDefCallCreateModal,
  handleSendDefButton,
  handleSendDefEditButton,
  handleSendDefAddButton,
  handleSendDefSubmitModal,
  handleSendDefAddSubmitModal,
  handleEscalateActiveButton,
  handleDefCallFromReportModal,
  handleActiveDefCommand,
  handlePermaDefCommand,
  handleSendingDefCommand,
} from './defCalls.js';
import {
  handlePickerSelect,
  handlePickerTypeInsteadButton,
  handlePickerNextButton,
  handlePickerBackButton,
  handlePickerCreateButton,
  handlePickerTypeInsteadSubmit,
} from './defCallPicker.js';
import {
  handleIntelRefreshButton,
  handleIntelTargetButton,
  handleIntelAttackerButton,
  handleIntelTargetModal,
  handleIntelAttackerModal,
  handleIntelWindowButton,
  handleIntelWindowSelect,
  handleIntelCommand,
  handleReclassifyCommand,
  handleIntelCreateDefActiveButton,
  handleIntelCreateDefPermaButton,
} from './intel.js';
import { handleReportSightingButton, handleReportSightingModal } from './scoutSighting.js';

async function notImplemented(interaction) {
  const id = interaction.customId ?? interaction.commandName;
  return interaction.reply({ content: `🚧 \`${id}\` is not yet implemented.`, ephemeral: true });
}

async function safeReply(interaction, payload) {
  try {
    if (interaction.replied)        return await interaction.followUp({ ...payload, ephemeral: true });
    if (interaction.deferred)       return await interaction.editReply(payload);
    return await interaction.reply(payload);
  } catch (err) {
    logger.warn('safeReply failed:', err.message);
  }
}

// Defense-in-depth: commands and panels are already filtered out of the
// registered command set, so this should be unreachable in practice — it
// only guards against a stale Discord command cache after a redeploy.
async function replyNotEnabled(interaction) {
  return interaction.reply({ content: 'This feature is not enabled on this server.', ephemeral: true });
}

// ── Slash command router ─────────────────────────────────────────────────────
export async function routeCommand(interaction) {
  try {
    if (!isEnabled(COMMAND_FEATURES[interaction.commandName])) {
      return await replyNotEnabled(interaction);
    }
    switch (interaction.commandName) {
      case 'setup':     return await handleSetup(interaction);
      case 'admin':     return await handleAdmin(interaction);
      case 'leaders':   return await handleLeadersCommand(interaction);
      case 'pushes':    return await handlePushesCommand(interaction);
      case 'farms':     return await handleFarmsCommand(interaction);
      case 'player':    return await handlePlayerCommand(interaction);
      case 'report':    return await handleReport(interaction);
      case 'whois':     return await handleWhoisCommand(interaction);
      case 'nearby':    return await handleNearbyCommand(interaction);
      case 'push':            return await handlePushCommand(interaction);
      case 'report-incoming': return await handleReportIncomingCommand(interaction);
      case 'active-def':      return await handleActiveDefCommand(interaction);
      case 'perma-def':       return await handlePermaDefCommand(interaction);
      case 'sending-def':     return await handleSendingDefCommand(interaction);
      case 'intel':           return await handleIntelCommand(interaction);
      case 'reclassify':      return await handleReclassifyCommand(interaction);
      case 'offense':   return await handleOffenseCommand(interaction);
      case 'scout':     return await handleScoutCommand(interaction);
      case 'status':   return await handleStatusCommand(interaction);
      case 'calls':    return await handleCallsCommand(interaction);
      case 'profile':  return await handleProfileCommand(interaction);
      case 'leaderboard': return await handleLeaderboardCommand(interaction);
      case 'timer':       return await handleTimerCommand(interaction);
      case 'help':        return await handleHelpCommand(interaction);
      case 'translate':   return await handleTranslate(interaction);
      default:
        return await interaction.reply({ content: 'Unknown command.', ephemeral: true });
    }
  } catch (err) {
    logger.error('Command error:', err);
    const reply = { content: '❌ An error occurred. Please try again.', ephemeral: true };
    await safeReply(interaction, reply);
  }
}

// ── Button interaction router ────────────────────────────────────────────────
export async function routeButton(interaction) {
  const id = interaction.customId;
  const [ns, action] = id.split(':');
  try {
    if (!isEnabled(featureForId(id))) return await replyNotEnabled(interaction);
    if (id === 'panel:status')        return await handleStatusButton(interaction);
    if (id === 'panel:calls')         return await handleCallsButton(interaction);
    if (id === 'panel:profile')       return await handleProfileButton(interaction);
    if (id === 'profile:edit-ign')    return await handleEditIgnButton(interaction);
    if (id === 'profile:edit-coords') return await handleEditCoordsButton(interaction);
    if (id === 'notify:toggle')       return await handleNotifyToggle(interaction);
    if (id.startsWith('sync:resolve-conflicts:')) return await handleResolveConflictsButton(interaction);
    if (id.startsWith('sync:resolve-ambig:'))     return await handleResolveAmbigButton(interaction);
    if (id.startsWith('sync:act:'))               return await handleActButton(interaction);
    if (id.startsWith('onboard:start:'))    return await handleOnboardStartButton(interaction);
    if (id.startsWith('onboard:advance:'))  return await handleOnboardAdvanceButton(interaction);
    if (id.startsWith('onboard:skip:'))     return await handleOnboardSkipButton(interaction);
    if (id === 'onboard:set-ign')           return await handleOnboardSetIgnButton(interaction);
    if (id === 'onboard:set-coords')        return await handleOnboardSetCoordsButton(interaction);
    if (id.startsWith('calls:page:')) return await handleCallsPage(interaction);
    if (id.startsWith('report:pushes:page:')) return await handlePushReportPage(interaction);
    if (id.startsWith('report:pushes:back:')) return await handlePushReportBack(interaction);
    if (id.startsWith('report:roster:page:')) return await handleResourceRosterPage(interaction);
    if (id.startsWith(`${ROLE_BUTTON_PREFIX}:`)) return await handleRoleButton(interaction);

    // Specific single-id buttons first
    if (id === 'intel:whois') return await handleWhoisButton(interaction);
    if (id === 'general:nearby') return await handleNearbyButton(interaction);

    if (ns === 'push') {
      return await handlePushButton(interaction);
    }

    if (ns === 'pledge') {
      if (action === 'add')      return await handlePledgeAddButton(interaction);
      if (action === 'withdraw') return await handlePledgeWithdrawButton(interaction);
      if (action === 'close')    return await handlePledgeCloseButton(interaction);
    }

    if (ns === 'report') {
      if (action === 'choose')          return await handleReportChooseButton(interaction);
      if (action === 'manual')          return await handleReportManualButton(interaction);
      if (action === 'paste')           return await handleReportPasteButton(interaction);
      if (action === 'reclassify')      return await handleReclassifyButton(interaction);
      if (action === 'close')           return await handleReportCloseButton(interaction);
      if (action === 'escalate_active') return await handleEscalateActiveButton(interaction);
    }

    if (ns === 'call') {
      if (['defense', 'offense', 'reinforce', 'urgent'].includes(action)) {
        return await handleCombatButton(interaction);
      }
      if (action === 'def_active' || action === 'def_perma') {
        return await handleDefCallButton(interaction);
      }
      if (action === 'scout') return await handleScoutButton(interaction);
    }

    if (ns === 'combat') {
      if (action === 'join')         return await handleCombatJoinButton(interaction);
      if (action === 'withdraw')     return await handleCombatWithdrawButton(interaction);
      if (action === 'close')        return await handleCombatCloseButton(interaction);
      if (action === 'update')       return await handleCombatUpdateButton(interaction);
      if (action === 'pledge_edit')  return await handleCombatPledgeEditButton(interaction);
      if (action === 'pledge_add')   return await handleCombatPledgeAddButton(interaction);
      if (action === 'send_def')        return await handleSendDefButton(interaction);
      if (action === 'send_def_edit')   return await handleSendDefEditButton(interaction);
      if (action === 'send_def_add')    return await handleSendDefAddButton(interaction);
      if (action === 'pick') {
        // combat:pick:<id>          → entry (open picker UI)
        // combat:pick:<id>:next:... → continue button (open seconds modal)
        if (id.split(':')[3] === 'next') return await handleCombatPickContinueButton(interaction);
        return await handleCombatPickButton(interaction);
      }
      if (action === 'newpick') {
        const sub = id.split(':')[2];
        if (sub === 'type_instead')   return await handlePickerTypeInsteadButton(interaction);
        if (sub === 'next')           return await handlePickerNextButton(interaction);
        if (sub === 'back')           return await handlePickerBackButton(interaction);
        if (sub === 'create')         return await handlePickerCreateButton(interaction);
      }
    }

    if (ns === 'scout') {
      if (action === 'join')   return await handleScoutJoinButton(interaction);
      if (action === 'report') return await handleScoutReportButton(interaction);
      if (action === 'close')  return await handleScoutCloseButton(interaction);
    }

    if (ns === 'timer') {
      if (action === 'preset') return await handleTimerPanelPreset(interaction);
      if (action === 'custom') return await handleTimerPanelCustom(interaction);
      if (action === 'pause')  return await handleTimerPanelPause(interaction);
      if (action === 'stop')   return await handleTimerPanelStop(interaction);
      if (action === 'status') return await handleTimerPanelStatus(interaction);
    }

    if (ns === 'intel') {
      if (action === 'refresh')           return await handleIntelRefreshButton(interaction);
      if (action === 'target')            return await handleIntelTargetButton(interaction);
      if (action === 'attacker')          return await handleIntelAttackerButton(interaction);
      if (action === 'window')            return await handleIntelWindowButton(interaction);
      if (action === 'create_def_active') return await handleIntelCreateDefActiveButton(interaction);
      if (action === 'create_def_perma')  return await handleIntelCreateDefPermaButton(interaction);
    }

    if (id === 'intel:report') return await handleReportSightingButton(interaction);

    // Remaining unimplemented

    return await interaction.reply({ content: 'Unknown button.', ephemeral: true });
  } catch (err) {
    logger.error('Button error [%s]:', id, err);
    const reply = { content: '❌ Something went wrong.', ephemeral: true };
    await safeReply(interaction, reply);
  }
}

// ── Select menu router ───────────────────────────────────────────────────────
export async function routeSelect(interaction) {
  const id = interaction.customId;
  try {
    if (!isEnabled(featureForId(id))) return await replyNotEnabled(interaction);
    if (id === 'profile:tribe-select')   return await handleTribeSelect(interaction);
    if (id === 'help:category')          return await handleHelpSelect(interaction);
    if (id === ROLE_SELECT_CUSTOM_ID)    return await handleRoleSelect(interaction);
    if (id.startsWith('combat:newpick:')) return await handlePickerSelect(interaction);
    if (id.startsWith('combat:pick:'))   return await handleCombatPickSelect(interaction);
    if (id.startsWith('sync:pick-conflict:'))     return await handleConflictPickSelect(interaction);
    if (id.startsWith('sync:pick-ambig:'))        return await handleAmbigPickSelect(interaction);
    if (id.startsWith('report:reclassify_pick:')) return await handleReclassifySelect(interaction);
    if (id === 'intel:window_pick') return await handleIntelWindowSelect(interaction);
    if (id.startsWith('report:pushes:select:')) return await handlePushReportSelect(interaction);
    return await interaction.reply({ content: 'Unknown selection.', ephemeral: true });
  } catch (err) {
    logger.error('Select error [%s]:', id, err);
    await safeReply(interaction, { content: '❌ Something went wrong.', ephemeral: true });
  }
}

// ── Modal submit router ──────────────────────────────────────────────────────
export async function routeModal(interaction) {
  const id = interaction.customId;
  try {
    if (!isEnabled(featureForId(id))) return await replyNotEnabled(interaction);
    if (id === 'whois:lookup')                  return await handleWhoisModalSubmit(interaction);
    if (id === 'nearby:lookup')                 return await handleNearbyModalSubmit(interaction);
    if (id.startsWith('push:create:'))          return await handlePushCreateModal(interaction);
    if (id.startsWith('pledge:submit:'))        return await handlePledgeSubmitModal(interaction);
    if (id.startsWith('combat:newpick:type_instead_submit:')) return await handlePickerTypeInsteadSubmit(interaction);
    if (id.startsWith('combat:create_def_from_report:')) return await handleDefCallFromReportModal(interaction);
    if (id.startsWith('combat:create_def:'))        return await handleDefCallCreateModal(interaction);
    if (id.startsWith('combat:send_def_submit:'))   return await handleSendDefSubmitModal(interaction);
    if (id.startsWith('combat:send_def_add_submit:')) return await handleSendDefAddSubmitModal(interaction);
    if (id.startsWith('combat:create:'))        return await handleCombatCreateModal(interaction);
    if (id.startsWith('combat:join_submit:'))        return await handleCombatJoinModal(interaction);
    if (id.startsWith('combat:update_submit:'))      return await handleCombatUpdateModal(interaction);
    if (id.startsWith('combat:pledge_add_submit:'))  return await handleCombatPledgeAddModal(interaction);
    if (id.startsWith('combat:pick_submit:'))        return await handleCombatPickModal(interaction);
    if (id === 'scout:create')                  return await handleScoutCreateModal(interaction);
    if (id.startsWith('scout:join_submit:'))    return await handleScoutJoinModal(interaction);
    if (id.startsWith('scout:report_submit:'))  return await handleScoutReportModal(interaction);
    if (id === 'profile:save')                  return await handleProfileModal(interaction);
    if (id === 'profile:save-ign')              return await handleEditIgnModal(interaction);
    if (id === 'profile:save-coords')           return await handleEditCoordsModal(interaction);
    if (id === 'onboard:save-ign')    return await handleOnboardSaveIgnModal(interaction);
    if (id === 'onboard:save-coords') return await handleOnboardSaveCoordsModal(interaction);
    if (id.startsWith('sync:ambig-ign-modal:')) return await handleAmbigIgnModal(interaction);
    if (id === 'timer:custom_submit')           return await handleTimerPanelCustomModal(interaction);
    if (id === 'report:manual_submit') return await handleReportManualModal(interaction);
    if (id === 'intel:target_submit')   return await handleIntelTargetModal(interaction);
    if (id === 'intel:attacker_submit') return await handleIntelAttackerModal(interaction);
    if (id === 'intel:report:submit')   return await handleReportSightingModal(interaction);
    return await notImplemented(interaction);
  } catch (err) {
    logger.error('Modal error [%s]:', id, err);
    const reply = { content: '❌ Something went wrong.', ephemeral: true };
    await safeReply(interaction, reply);
  }
}

// ── Autocomplete router ──────────────────────────────────────────────────────
async function handleActiveDefArrivalAutocomplete(interaction) {
  const focused = interaction.options.getFocused() ?? '';
  const now = new Date();
  const MS_PER_HOUR = 60 * 60_000;
  const offsets = [
    ['in 30m', MS_PER_HOUR / 2],
    ['in 1h',  MS_PER_HOUR],
    ['in 2h',  2  * MS_PER_HOUR],
    ['in 3h',  3  * MS_PER_HOUR],
    ['in 6h',  6  * MS_PER_HOUR],
    ['in 12h', 12 * MS_PER_HOUR],
    ['in 24h', 24 * MS_PER_HOUR],
  ];
  const suggestions = offsets.map(([label, ms]) => {
    const deadlineUnix = Math.floor((now.getTime() + ms) / 1000);
    const fullName = `${label}  →  ${formatDeadline(deadlineUnix)} UTC`;
    return { name: fullName.slice(0, 100), value: label };
  });
  const q = focused.toLowerCase();
  const filtered = q
    ? suggestions.filter(s => s.name.toLowerCase().includes(q))
    : suggestions;
  await interaction.respond(filtered.slice(0, 25));
}

export async function routeAutocomplete(interaction) {
  try {
    if (interaction.commandName === 'active-def') {
      return await handleActiveDefArrivalAutocomplete(interaction);
    }
    if (interaction.commandName === 'player') return await handlePlayerAutocomplete(interaction);
    return await interaction.respond([]);
  } catch (err) {
    logger.warn('Autocomplete error:', err.message);
    try { await interaction.respond([]); } catch {}
  }
}
