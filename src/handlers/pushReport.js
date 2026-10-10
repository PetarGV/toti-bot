import {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, StringSelectMenuOptionBuilder,
} from 'discord.js';
import { prepare } from '../db/client.js';
import { formatCoords } from '../utils/coords.js';
import { formatAmount, getResource } from '../utils/resources.js';
import { mapUrl } from '../utils/travianUrl.js';
import { progressBar } from '../utils/progress.js';
import { logger } from '../utils/logger.js';
import { getMemberIds } from './resourceRoster.js';

const PAGE_SIZE = 5;

const STATUS_LABEL = {
  open:    'Open',
  filled:  'Filled',
  closed:  'Closed',
  expired: 'Expired',
};

const STATUS_BADGE = {
  filled:  '✅ Filled — ',
  closed:  '🔒 Closed — ',
  expired: '⏰ Expired — ',
};

function computeTarget(call, payload) {
  return call.type === 'push:all' ? payload.amount * 4 : payload.amount;
}

function totalPledged(callId) {
  return prepare('SELECT COALESCE(SUM(CAST(amount AS INTEGER)), 0) as total FROM pledges WHERE call_id = ?')
    .get(callId).total;
}

function allSenders(callId) {
  return prepare('SELECT user_id, amount FROM pledges WHERE call_id = ? ORDER BY CAST(amount AS INTEGER) DESC')
    .all(callId);
}

function villageOwner(x, y) {
  const xw = prepare('SELECT player, alliance FROM x_world WHERE x = ? AND y = ?').get(x, y);
  if (!xw?.player) return null;
  return xw.alliance ? `${xw.player} [${xw.alliance}]` : xw.player;
}

export function renderPushReportLine(call, guildId) {
  const payload = JSON.parse(call.payload || '{}');
  const resource = getResource(payload.resource);
  const target = computeTarget(call, payload);
  const total = totalPledged(call.id);
  const senders = allSenders(call.id);
  const owner = villageOwner(call.x, call.y);

  const badge = STATUS_BADGE[call.status] ?? '';
  const jump = call.message_id && call.channel_id
    ? ` — [Jump](https://discord.com/channels/${guildId}/${call.channel_id}/${call.message_id})`
    : '';
  const destination = `${formatCoords(call.x, call.y)}${owner ? ` — ${owner}` : ''}`;
  const senderLines = senders.length
    ? senders.map(s => `  • <@${s.user_id}> ${formatAmount(parseInt(s.amount, 10))}`).join('\n')
    : '  *no senders*';

  return [
    `${resource.emoji} **${resource.label}** → ${destination} — ${badge}${jump}`,
    `  ${formatAmount(total)}/${formatAmount(target)} (${senders.length} sender${senders.length === 1 ? '' : 's'})`,
    senderLines,
  ].join('\n');
}

export function fetchPushReportPage({ offset = 0 } = {}) {
  const total = prepare("SELECT COUNT(*) as c FROM calls WHERE type LIKE 'push:%'").get().c;
  const rows = prepare(
    "SELECT * FROM calls WHERE type LIKE 'push:%' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?"
  ).all(PAGE_SIZE, offset);

  return { rows, total };
}

function buildSelectOptionLabel(call) {
  const payload = JSON.parse(call.payload || '{}');
  const resource = getResource(payload.resource);
  return `${resource.emoji} ${resource.label} → ${formatCoords(call.x, call.y)}`.slice(0, 100);
}

function buildSelectOptionDescription(call) {
  const payload = JSON.parse(call.payload || '{}');
  const target = computeTarget(call, payload);
  const total = totalPledged(call.id);
  const status = STATUS_LABEL[call.status] ?? call.status;
  return `${status} — ${formatAmount(total)}/${formatAmount(target)}`.slice(0, 100);
}

function buildSelectRow(rows, offset) {
  const options = rows.map(call =>
    new StringSelectMenuOptionBuilder()
      .setLabel(buildSelectOptionLabel(call))
      .setDescription(buildSelectOptionDescription(call))
      .setValue(String(call.id)),
  );

  const select = new StringSelectMenuBuilder()
    .setCustomId(`report:pushes:select:${offset}`)
    .setPlaceholder('View a specific push…')
    .addOptions(options);

  return new ActionRowBuilder().addComponents(select);
}

export function buildPushReportPayload({ offset = 0, guildId = null } = {}) {
  const { rows, total } = fetchPushReportPage({ offset });

  const pageNum = Math.floor(offset / PAGE_SIZE) + 1;
  const pageMax = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const description = rows.length
    ? rows.map(c => renderPushReportLine(c, guildId)).join('\n\n')
    : '*No resource pushes found*';

  const embed = new EmbedBuilder()
    .setColor(0x2ecc71)
    .setTitle(`📦 Resource Push History (page ${pageNum}/${pageMax})`)
    .setDescription(description)
    .setFooter({ text: `${total} push${total === 1 ? '' : 'es'} total` })
    .setTimestamp();

  const prevDisabled = offset === 0;
  const nextDisabled = offset + PAGE_SIZE >= total;

  const pageRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`report:pushes:page:${Math.max(0, offset - PAGE_SIZE)}`)
      .setStyle(ButtonStyle.Secondary)
      .setLabel('Previous')
      .setEmoji('⬅️')
      .setDisabled(prevDisabled),
    new ButtonBuilder()
      .setCustomId(`report:pushes:page:${offset + PAGE_SIZE}`)
      .setStyle(ButtonStyle.Secondary)
      .setLabel('Next')
      .setEmoji('➡️')
      .setDisabled(nextDisabled),
  );

  const components = rows.length ? [buildSelectRow(rows, offset), pageRow] : [pageRow];

  return { embeds: [embed], components };
}

// Splits a list of lines into embed fields, each under Discord's 1024-char
// field value limit, so a full-guild audit doesn't get silently truncated.
function linesToFields(namePrefix, count, lines, emptyText) {
  if (!lines.length) return [{ name: `${namePrefix} (0)`, value: emptyText }];

  const chunks = [];
  let current = [];
  let currentLen = 0;
  for (const line of lines) {
    if (currentLen + line.length + 1 > 1000 && current.length) {
      chunks.push(current);
      current = [];
      currentLen = 0;
    }
    current.push(line);
    currentLen += line.length + 1;
  }
  if (current.length) chunks.push(current);

  return chunks.map((chunk, i) => ({
    name: i === 0 ? `${namePrefix} (${count})` : `${namePrefix} (cont.)`,
    value: chunk.join('\n'),
  }));
}

// Full audit of a push: who has sent (with amount) vs every other current
// guild member who hasn't — so missing pushers are visible, not just senders.
export async function buildPushReportDetailPayload(callId, offset, guild = null) {
  const call = prepare('SELECT * FROM calls WHERE id = ?').get(callId);
  if (!call) {
    return { embeds: [new EmbedBuilder().setDescription('Push not found — it may have been deleted.')], components: [] };
  }

  const payload = JSON.parse(call.payload || '{}');
  const resource = getResource(payload.resource);
  const target = computeTarget(call, payload);
  const total = totalPledged(callId);

  const pledgeRows = prepare('SELECT user_id, amount FROM pledges WHERE call_id = ?').all(callId);
  const pledgeMap = new Map(pledgeRows.map(p => [p.user_id, parseInt(p.amount, 10)]));

  let memberIds = [];
  if (guild) {
    try {
      memberIds = await getMemberIds(guild);
    } catch (err) {
      logger.warn('push audit: failed to fetch guild members:', err.message);
    }
  }
  // Anyone who pledged stays listed even if they've since left or the member cache missed them.
  const allIds = new Set([...memberIds, ...pledgeMap.keys()]);

  const senders = [...allIds].filter(id => pledgeMap.has(id))
    .map(id => ({ id, amount: pledgeMap.get(id) }))
    .sort((a, b) => b.amount - a.amount);
  const nonSenders = [...allIds].filter(id => !pledgeMap.has(id));

  const sentLines = senders.map(s => `✅ <@${s.id}> — ${formatAmount(s.amount)}`);
  const notSentLines = nonSenders.map(id => `❌ <@${id}>`);

  const embed = new EmbedBuilder()
    .setColor(resource.color)
    .setTitle(`${resource.emoji} Push Audit — ${resource.label}`)
    .addFields(
      { name: 'Requester',   value: `<@${call.author_id}>`, inline: true },
      { name: 'Destination', value: formatCoords(call.x, call.y), inline: true },
      { name: 'Pledged',     value: `${formatAmount(total)} / ${formatAmount(target)}`, inline: true },
      { name: 'Progress',    value: progressBar(total, target), inline: false },
      ...linesToFields('Sent', senders.length, sentLines, '*No one yet*'),
      ...linesToFields('Did not send', nonSenders.length, notSentLines, guild ? '*Everyone has sent*' : '*Could not fetch guild members*'),
    )
    .setFooter({ text: `Call ID: ${callId}` })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Map').setEmoji('🗺️').setURL(mapUrl(call.x, call.y)),
    new ButtonBuilder()
      .setCustomId(`report:pushes:back:${offset}`)
      .setStyle(ButtonStyle.Secondary)
      .setLabel('Back to list')
      .setEmoji('◀️'),
  );

  return { embeds: [embed], components: [row] };
}

export async function handlePushReportCommand(interaction) {
  const payload = buildPushReportPayload({ offset: 0, guildId: interaction.guildId });
  return interaction.reply({ ...payload, ephemeral: true });
}

export async function handlePushReportPage(interaction) {
  // report:pushes:page:<offset>
  const offset = parseInt(interaction.customId.split(':')[3], 10) || 0;
  const payload = buildPushReportPayload({ offset, guildId: interaction.guildId });
  return interaction.update(payload);
}

export async function handlePushReportSelect(interaction) {
  // report:pushes:select:<offset>
  const offset = parseInt(interaction.customId.split(':')[3], 10) || 0;
  const callId = parseInt(interaction.values[0], 10);
  const payload = await buildPushReportDetailPayload(callId, offset, interaction.guild);
  return interaction.update(payload);
}

export async function handlePushReportBack(interaction) {
  // report:pushes:back:<offset>
  const offset = parseInt(interaction.customId.split(':')[3], 10) || 0;
  const payload = buildPushReportPayload({ offset, guildId: interaction.guildId });
  return interaction.update(payload);
}
