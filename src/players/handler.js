// Player cards on Discord: /player, "@TotiBot <name>", and check-ins posted
// in personal rooms.
import { ChannelType, OverwriteType, PermissionFlagsBits } from 'discord.js';
import { logger } from '../utils/logger.js';
import { fetchAllMembers } from '../utils/members.js';
import { prepare } from '../db/client.js';
import { leadershipConfig, unitConfig } from '../leadership/config.js';
import { currentAlliancePlayers } from '../leadership/history.js';
import { roomNameFor, isAnyRoomsCategoryName } from '../leadership/rooms.js';
import { matchMemberToAlliancePlayer, chunkMessage } from '../leadership/report.js';
import { matchAllMembers } from '../utils/nameMatch.js';
import { memberDisplayName, normalizeNameForMatch, normalizePlayersForMatch } from '../utils/memberMapMonitor.js';
import { looseName } from '../pushrooms/handler.js';
import { parseCheckin } from './checkin.js';
import { saveCheckin, addNote } from './store.js';
import { findPlayer, collectCard, formatCard, playerNames } from './card.js';
import { setPlayerFields, parseCoords, parseCoordList, rankTrend, pickBadges } from './tracking.js';
import { formatWeeklySummary } from './insights.js';
import { defUids } from '../defhelper/roles.js';

const NO_PINGS = { parse: [] };

function links() {
  const map = new Map();
  for (const row of prepare('SELECT discord_id, ign FROM user_ign_links').all()) map.set(row.discord_id, [...(map.get(row.discord_id) ?? []), row.ign]);
  return map;
}

const plain = m => ({ id: m.id, joinedAt: m.joinedTimestamp ?? null, bot: m.user?.bot ?? false, displayName: memberDisplayName(m), altNames: [m.user?.username, m.user?.globalName].filter(Boolean), roleNames: [...m.roles.cache.values()].map(r => r.name) });

// Ids of every personal-rooms category of every alliance of the confederation
// ("Personal rooms AXE 1", "... AXE 2", "Personal rooms LGN 1", ...).
function roomsCategoryIds(guild, cfg) {
  const bases = cfg.roomsCategoryNames?.length ? cfg.roomsCategoryNames : [cfg.roomsCategoryName].filter(Boolean);
  return new Set(bases.length
    ? guild.channels.cache.filter(c => c.type === ChannelType.GuildCategory && isAnyRoomsCategoryName(c.name, bases)).map(c => c.id)
    : []);
}

// Every alliance tag of the confederation (main alliance first).
const tagsOf = cfg => (cfg.allianceTags?.length ? cfg.allianceTags : [cfg.allianceTag].filter(Boolean));

// The confederation alliance a player is in, or the main one.
function unitFor(player, cfg) {
  const a = String(player?.alliance ?? '').toLowerCase();
  return cfg.units?.find(u => u.tag.toLowerCase() === a) ?? { tag: cfg.allianceTag, memberRoleName: cfg.memberRoleName };
}

export function isLeader(member, cfg = leadershipConfig()) {
  if (!member) return false;
  if (member.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  return member.roles?.cache?.some(r => cfg.leaderRoleNames.includes(r.name)) ?? false;
}

export async function buildPlayerCard(guild, name, cfg = leadershipConfig()) {
  const player = findPlayer(name, tagsOf(cfg));
  if (!player) return null;
  let cache = guild.members.cache;
  try { cache = await fetchAllMembers(guild); } catch (err) { logger.warn(`Player card: member fetch failed, using cache: ${err.message}`); }
  const members = [...cache.values()].map(plain).filter(m => !m.bot);
  // Match against every alliance player, so a nickname that mentions someone
  // else ("GGbomb, sitter of X") goes to the right person.
  const pool = currentAlliancePlayers(tagsOf(cfg));
  const unit = unitFor(player, cfg);
  if (!pool.some(p => p.uid === player.uid)) pool.push({ uid: player.uid, player: player.player });
  const lk = links();
  const { byId } = matchAllMembers(members, pool, lk);
  const matched = members.filter(m => byId.get(m.id)?.uid === player.uid);
  const cats = roomsCategoryIds(guild, cfg);
  let roomId = null;
  if (cats.size) {
    const rooms = [...guild.channels.cache.values()].filter(c => cats.has(c.parentId));
    const want = normalizeNameForMatch(roomNameFor(player.player));
    // Room named after the player first; else a room where a matched
    // non-leader member has their own permission entry.
    const owners = new Set(matched.filter(m => !m.roleNames.some(r => cfg.leaderRoleNames.includes(r))).map(m => m.id));
    const room = rooms.find(c => normalizeNameForMatch(c.name) === want)
      ?? rooms.find(c => [...c.permissionOverwrites.cache.values()].some(o => o.type === OverwriteType.Member && owners.has(o.id)));
    roomId = room?.id ?? null;
  }
  const card = collectCard(player, { memberIds: matched.map(m => m.id), allianceTag: unit.tag, confedTags: tagsOf(cfg), core: cfg.core, stallDays: cfg.stallDays, defenders: defUids(members, pool, lk) });
  const joined = matched.map(m => m.joinedAt).filter(Boolean);
  return formatCard(card, { members: matched, hasRole: matched.some(m => m.roleNames.includes(unit.memberRoleName)), roomId, joinedAt: joined.length ? Math.min(...joined) : null,
    exempt: cfg.discordExempt.some(n => normalizeNameForMatch(n) === normalizeNameForMatch(player.player)) });
}

export async function handlePlayerCommand(interaction) {
  const sub = interaction.options.getSubcommand();
  const name = interaction.options.getString('name');
  const cfg = leadershipConfig();
  if (sub === 'note') {
    const player = findPlayer(name, tagsOf(cfg));
    if (!player) return interaction.reply({ ephemeral: true, content: `No player found for "${name}".` });
    const text = interaction.options.getString('text').slice(0, 500);
    addNote({ uid: player.uid, player: player.player, authorId: interaction.user.id, authorName: interaction.member ? memberDisplayName(interaction.member) : interaction.user.username, text });
    return interaction.reply({ ephemeral: true, content: `📝 Note saved on **${player.player}**.`, allowedMentions: NO_PINGS });
  }
  if (sub === 'set') {
    const player = findPlayer(name, tagsOf(cfg));
    if (!player) return interaction.reply({ ephemeral: true, content: `No player found for "${name}".` });
    const capRaw = interaction.options.getString('capital');
    const cropRaw = interaction.options.getString('croppers');
    const hamRaw = interaction.options.getString('hammers');
    if (capRaw == null && cropRaw == null && hamRaw == null) return interaction.reply({ ephemeral: true, content: 'Give `capital`, `hammers` and/or `croppers`.' });
    let hammers;
    if (hamRaw != null) {
      hammers = /^\s*(-|none|clear)\s*$/i.test(hamRaw) ? null : parseCoordList(hamRaw);
      if (hammers && !hammers.length) return interaction.reply({ ephemeral: true, content: `Couldn't read coordinates from "${hamRaw}". Use x|y, e.g. 36|12 (several: 36|12, 40|8).` });
    }
    let capital;
    if (capRaw != null) {
      capital = /^\s*(-|none|clear)\s*$/i.test(capRaw) ? null : parseCoords(capRaw);
      if (capital === null && !/^\s*(-|none|clear)\s*$/i.test(capRaw)) return interaction.reply({ ephemeral: true, content: `Couldn't read coordinates from "${capRaw}". Use x|y, e.g. 35|10.` });
    }
    const croppers = cropRaw == null ? undefined : (/^\s*(-|clear)\s*$/i.test(cropRaw) ? null : cropRaw.slice(0, 100));
    setPlayerFields(player.uid, player.player, { capital, croppers, hammers }, interaction.user.id);
    return interaction.reply({ ephemeral: true, content: `✅ Saved on **${player.player}**.`, allowedMentions: NO_PINGS });
  }
  if (sub === 'summary') {
    await interaction.deferReply({ ephemeral: true });
    const text = await buildWeeklySummary(interaction.guild, name, cfg);
    return interaction.editReply({ content: text ?? `No ${cfg.allianceTag} player found for "${name}".`, allowedMentions: NO_PINGS });
  }
  await interaction.deferReply({ ephemeral: !(interaction.options.getBoolean('post') ?? false) });
  const text = await buildPlayerCard(interaction.guild, name, cfg);
  if (!text) return interaction.editReply({ content: `No player found for "${name}".` });
  const pub = interaction.options.getBoolean('post') ?? false;
  const [first, ...rest] = chunkMessage(text);
  await interaction.editReply({ content: first, allowedMentions: NO_PINGS });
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
  const text = await buildPlayerCard(message.guild, name, cfg);
  await message.reply({ content: text ?? `No player found for "${name}".`, allowedMentions: NO_PINGS });
  return true;
}

// A check-in posted in a personal room.
export async function handleCheckinMessage(message, cfg = leadershipConfig()) {
  if (!message.guild || message.author?.bot || !message.channel?.parentId) return false;
  if (!roomsCategoryIds(message.guild, cfg).has(message.channel.parentId)) return false;
  const parsed = parseCheckin(message.content);
  if (!parsed) return false;
  const players = currentAlliancePlayers(tagsOf(cfg));
  let player = message.member ? matchMemberToAlliancePlayer(plain(message.member), normalizePlayersForMatch(players), links().get(message.author.id) ?? []) : null;
  if (!player) player = findPlayer(message.channel.name, tagsOf(cfg));
  const name = player?.player ?? (message.member ? memberDisplayName(message.member) : message.author.username);
  saveCheckin({
    messageId: message.id, uid: player?.uid ?? null, player: name, discordId: message.author.id, channelId: message.channelId,
    fields: parsed.fields, attachments: { count: message.attachments?.size ?? 0, url: message.url },
    createdAt: message.createdTimestamp ? Math.floor(message.createdTimestamp / 1000) : null,
  });
  if (player?.uid != null) {
    const cap = parsed.fields.capital ? parseCoordList(parsed.fields.capital)[0] : undefined;
    const ham = parsed.fields.hammers ? parseCoordList(parsed.fields.hammers) : [];
    if (cap || ham.length) setPlayerFields(player.uid, player.player, { capital: cap, hammers: ham.length ? ham : undefined }, message.author.id);
  }
  await message.react('📋').catch(() => {});
  logger.info(`Check-in saved for ${name}`);
  return true;
}

// Weekly summary text for one player, from a fresh scorecard (preview) or a
// given one (the Sunday run).
export async function buildWeeklySummary(guild, name, cfg = leadershipConfig(), given = null) {
  const player = findPlayer(name, tagsOf(cfg));
  if (!player) return null;
  let scorecard = given?.scorecard; let badges = given?.badges;
  if (!scorecard) {
    const { buildActivityReport } = await import('../jobs/activity.js');
    // The player's own alliance's scorecard (AXE or LGN ...).
    const unit = cfg.units?.find(u => u.tag.toLowerCase() === String(player.alliance ?? '').toLowerCase());
    ({ scorecard } = await buildActivityReport(guild, unit ? unitConfig(cfg, unit) : cfg));
    badges = pickBadges(scorecard.rows);
  }
  const row = scorecard.rows.find(r => r.uid === player.uid);
  if (!row) return null;
  const dateLabel = new Date().toLocaleDateString('en-GB', { timeZone: cfg.timezone, weekday: 'short', day: 'numeric', month: 'short' });
  return formatWeeklySummary({ row, of: scorecard.rows.length, badges, trend: rankTrend(player.uid), dateLabel, allianceTag: unitFor(player, cfg).tag });
}

// Sunday: post the summary in each room listed in PLAYER_SUMMARY_ROOMS.
export async function postWeeklySummaries(guild, cfg, scorecard, badges) {
  const cats = roomsCategoryIds(guild, cfg);
  if (!cats.size) return 0;
  let posted = 0;
  for (const roomName of cfg.summaryRooms) {
    const room = guild.channels.cache.find(c => cats.has(c.parentId) && looseName(c.name) === looseName(roomName));
    if (!room) { logger.warn(`Weekly summary: room "${roomName}" not found`); continue; }
    const text = await buildWeeklySummary(guild, room.name, cfg, { scorecard, badges });
    if (!text) { logger.warn(`Weekly summary: no ${cfg.allianceTag} player for room "${room.name}"`); continue; }
    await room.send({ content: text, allowedMentions: NO_PINGS });
    posted++;
  }
  return posted;
}
