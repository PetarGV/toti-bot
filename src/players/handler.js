// Player cards on Discord: /player, "@TotiBot <name>", and check-ins posted
// in personal rooms.
import { ChannelType, OverwriteType, PermissionFlagsBits } from 'discord.js';
import { logger } from '../utils/logger.js';
import { prepare } from '../db/client.js';
import { leadershipConfig } from '../leadership/config.js';
import { currentAlliancePlayers } from '../leadership/history.js';
import { roomNameFor } from '../leadership/rooms.js';
import { matchMemberToAlliancePlayer, chunkMessage } from '../leadership/report.js';
import { memberDisplayName, normalizeNameForMatch, normalizePlayersForMatch } from '../utils/memberMapMonitor.js';
import { looseName } from '../pushrooms/handler.js';
import { parseCheckin } from './checkin.js';
import { saveCheckin, addNote } from './store.js';
import { findPlayer, collectCard, formatCard, playerNames } from './card.js';

const NO_PINGS = { parse: [] };

function links() {
  const map = new Map();
  for (const row of prepare('SELECT discord_id, ign FROM user_ign_links').all()) map.set(row.discord_id, [...(map.get(row.discord_id) ?? []), row.ign]);
  return map;
}

const plain = m => ({ id: m.id, bot: m.user?.bot ?? false, displayName: memberDisplayName(m), altNames: [m.user?.username, m.user?.globalName].filter(Boolean), roleNames: [...m.roles.cache.values()].map(r => r.name) });

function roomsCategory(guild, cfg) {
  return cfg.roomsCategoryName ? guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && looseName(c.name) === looseName(cfg.roomsCategoryName)) : null;
}

export function isLeader(member, cfg = leadershipConfig()) {
  if (!member) return false;
  if (member.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  return member.roles?.cache?.some(r => cfg.leaderRoleNames.includes(r.name)) ?? false;
}

export function buildPlayerCard(guild, name, cfg = leadershipConfig()) {
  const player = findPlayer(name, cfg.allianceTag);
  if (!player) return null;
  const members = [...guild.members.cache.values()].map(plain).filter(m => !m.bot);
  const normalized = normalizePlayersForMatch([{ uid: player.uid, player: player.player }]);
  const lk = links();
  const matched = members.filter(m => matchMemberToAlliancePlayer(m, normalized, lk.get(m.id) ?? [])?.uid === player.uid);
  const cat = roomsCategory(guild, cfg);
  let roomId = null;
  if (cat) {
    const ids = new Set(matched.map(m => m.id));
    const want = normalizeNameForMatch(roomNameFor(player.player));
    const room = guild.channels.cache.find(c => c.parentId === cat.id && (
      [...c.permissionOverwrites.cache.values()].some(o => o.type === OverwriteType.Member && ids.has(o.id)) || normalizeNameForMatch(c.name) === want));
    roomId = room?.id ?? null;
  }
  const card = collectCard(player, { memberIds: matched.map(m => m.id), allianceTag: cfg.allianceTag });
  return formatCard(card, { members: matched, hasRole: matched.some(m => m.roleNames.includes(cfg.memberRoleName)), roomId });
}

export async function handlePlayerCommand(interaction) {
  const sub = interaction.options.getSubcommand();
  const name = interaction.options.getString('name');
  const cfg = leadershipConfig();
  if (sub === 'note') {
    const player = findPlayer(name, cfg.allianceTag);
    if (!player) return interaction.reply({ ephemeral: true, content: `No player found for "${name}".` });
    const text = interaction.options.getString('text').slice(0, 500);
    addNote({ uid: player.uid, player: player.player, authorId: interaction.user.id, authorName: interaction.member ? memberDisplayName(interaction.member) : interaction.user.username, text });
    return interaction.reply({ ephemeral: true, content: `📝 Note saved on **${player.player}**.`, allowedMentions: NO_PINGS });
  }
  const text = buildPlayerCard(interaction.guild, name, cfg);
  if (!text) return interaction.reply({ ephemeral: true, content: `No player found for "${name}".` });
  const pub = interaction.options.getBoolean('post') ?? false;
  const [first, ...rest] = chunkMessage(text);
  await interaction.reply({ ephemeral: !pub, content: first, allowedMentions: NO_PINGS });
  for (const chunk of rest) await interaction.followUp({ ephemeral: !pub, content: chunk, allowedMentions: NO_PINGS });
}

export async function handlePlayerAutocomplete(interaction) {
  const focused = interaction.options.getFocused();
  const rows = playerNames(focused, 25);
  return interaction.respond(rows.map(r => ({ name: `${r.player}${r.alliance ? ` [${r.alliance}]` : ''} · ${r.pop}`.slice(0, 100), value: r.player.slice(0, 100) })));
}

// "@TotiBot Jester" from a leader -> card reply.
export async function handlePlayerMention(message, cfg = leadershipConfig()) {
  const me = message.client?.user;
  if (!message.guild || message.author?.bot || !me || !message.mentions?.users?.has(me.id)) return false;
  if (!isLeader(message.member, cfg)) return false;
  const name = message.content.replace(/<@!?\d+>/g, '').replace(/^\s*(player|info|card)\b/i, '').trim();
  if (!name) return false;
  const text = buildPlayerCard(message.guild, name, cfg);
  await message.reply({ content: text ?? `No player found for "${name}".`, allowedMentions: NO_PINGS });
  return true;
}

// A check-in posted in a personal room.
export async function handleCheckinMessage(message, cfg = leadershipConfig()) {
  if (!message.guild || message.author?.bot || !message.channel?.parentId) return false;
  const cat = roomsCategory(message.guild, cfg);
  if (!cat || message.channel.parentId !== cat.id) return false;
  const parsed = parseCheckin(message.content);
  if (!parsed) return false;
  const players = cfg.allianceTag ? currentAlliancePlayers(cfg.allianceTag) : [];
  let player = message.member ? matchMemberToAlliancePlayer(plain(message.member), normalizePlayersForMatch(players), links().get(message.author.id) ?? []) : null;
  if (!player) player = findPlayer(message.channel.name, cfg.allianceTag);
  const name = player?.player ?? (message.member ? memberDisplayName(message.member) : message.author.username);
  saveCheckin({
    messageId: message.id, uid: player?.uid ?? null, player: name, discordId: message.author.id, channelId: message.channelId,
    fields: parsed.fields, attachments: { count: message.attachments?.size ?? 0, url: message.url },
    createdAt: message.createdTimestamp ? Math.floor(message.createdTimestamp / 1000) : null,
  });
  await message.react('📋').catch(() => {});
  logger.info(`Check-in saved for ${name}`);
  return true;
}
