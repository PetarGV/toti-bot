// Weekly leaders' report + personal-room upkeep (Discord side). Pure logic
// lives in src/leadership/*; this file talks to Discord and schedules runs.

import cron from 'node-cron';
import { ChannelType, PermissionFlagsBits, OverwriteType } from 'discord.js';
import { getConfig, prepare } from '../db/client.js';
import { getPrimaryGuild } from '../utils/guild.js';
import { logger } from '../utils/logger.js';
import { fetchAllMembers } from '../utils/members.js';
import { unixNow } from '../utils/time.js';
import { leadershipConfig } from '../leadership/config.js';
import { currentAlliancePlayers, snapshotDaysAgo } from '../leadership/history.js';
import {
  compareDiscordToGame, parseSitterOwners, playersWithoutSitter, growthSince,
  formatLeadersReport, chunkMessage, memberDisplayName, waitingForRole,
} from '../leadership/report.js';
import {
  planRoomUpkeep, roomNameFor, formatRoomsReport,
  isRoomsCategoryName, pickRoomsCategory, nextRoomsCategoryName, CATEGORY_CHANNEL_LIMIT,
} from '../leadership/rooms.js';
import { matchMemberToPlayer } from '../utils/memberMapMonitor.js';

const NO_PINGS = { parse: [] };

function findTextChannel(guild, name) {
  return guild.channels.cache.find(c => c.type === ChannelType.GuildText && c.name === name) ?? null;
}

function plainMember(m) {
  return {
    id: m.id,
    bot: m.user?.bot ?? false,
    displayName: memberDisplayName(m),
    altNames: [m.user?.username, m.user?.globalName].filter(Boolean),
    roleNames: [...m.roles.cache.values()].map(r => r.name),
  };
}

function dateLabel(cfg, date = new Date()) {
  return date.toLocaleDateString('en-GB', { timeZone: cfg.timezone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

// Find #leadership-reports, creating it next to #leadership (same category,
// synced permissions) the first time.
export async function ensureReportsChannel(guild, cfg = leadershipConfig()) {
  await guild.channels.fetch();
  const existing = findTextChannel(guild, cfg.reportsChannelName);
  if (existing) return existing;
  const anchor = findTextChannel(guild, cfg.leadershipChannelName);
  if (!anchor?.parent) {
    throw new Error(`#${cfg.reportsChannelName} doesn't exist and #${cfg.leadershipChannelName} (with a category) wasn't found to create it next to.`);
  }
  const channel = await guild.channels.create({
    name: cfg.reportsChannelName,
    type: ChannelType.GuildText,
    parent: anchor.parent.id,
    topic: 'Automatic weekly reports for leaders (posted by the bot).',
    reason: 'Leaders-only channel for bot reports',
  });
  await channel.lockPermissions().catch(err => logger.warn('lockPermissions failed:', err.message));
  logger.info(`Created #${channel.name} in ${anchor.parent.name}`);
  return channel;
}

async function readSitterText(guild, cfg) {
  const channel = findTextChannel(guild, cfg.sitterChannelName);
  if (!channel) return null;
  const texts = [];
  let before;
  for (let page = 0; page < 5; page++) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (batch.size === 0) break;
    for (const msg of batch.values()) {
      texts.push(msg.content ?? '');
      for (const embed of msg.embeds ?? []) {
        texts.push(embed.description ?? '');
        for (const f of embed.fields ?? []) texts.push(`${f.name}: ${f.value}`);
      }
    }
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  return texts.join('\n');
}

export async function buildLeadersReportText(guild, cfg = leadershipConfig(), now = new Date()) {
  if (!cfg.allianceTag) throw new Error('ALLIANCE_TAG is not set.');
  const members = [...(await fetchAllMembers(guild)).values()].map(plainMember);
  const players = currentAlliancePlayers(cfg.allianceTag);
  if (players.length === 0) throw new Error(`No ${cfg.allianceTag} players in the map data. Has the map been fetched?`);

  const linksById = new Map();
  for (const row of prepare('SELECT discord_id, ign FROM user_ign_links').all()) {
    const list = linksById.get(row.discord_id) ?? [];
    list.push(row.ign);
    linksById.set(row.discord_id, list);
  }
  const comparison = compareDiscordToGame({
    members, players, memberRoleName: cfg.memberRoleName, leaderRoleNames: cfg.leaderRoleNames, linksById,
    discordExempt: cfg.discordExempt,
  });

  const sitterText = await readSitterText(guild, cfg);
  const nameById = new Map(members.map(m => {
    const match = matchMemberToPlayer(m, players);
    return [m.id, match.status === 'matched' ? match.player.player : m.displayName];
  }));
  const noSitter = sitterText == null ? [] : playersWithoutSitter(players, parseSitterOwners(sitterText, nameById));

  const base = snapshotDaysAgo(7, now);
  const growth = base ? growthSince(players, base.players) : null;

  const lastFetch = Number.parseInt(getConfig('last_fetch_at') ?? '0', 10);
  return formatLeadersReport({
    allianceTag: cfg.allianceTag,
    dateLabel: dateLabel(cfg, now),
    comparison,
    noSitter,
    sitterChannelFound: sitterText != null,
    sitterListEmpty: sitterText != null && sitterText.trim() === '',
    growth,
    growthBaseDay: base?.day,
    mapAgeHours: lastFetch ? (unixNow() - lastFetch) / 3600 : null,
    todo: {
      reserveChannelId: guild.channels.cache.find(c => c.type === ChannelType.GuildText && looseName(c.name) === looseName(cfg.reserveChannelName))?.id ?? null,
      sitterChannelId: guild.channels.cache.find(c => c.type === ChannelType.GuildText && looseName(c.name) === looseName(cfg.sitterChannelName))?.id ?? null,
      waiting: waitingForRole(members, cfg.memberRoleName, cfg.leaderRoleNames),
    },
  });
}

async function send(channel, text) {
  for (const chunk of chunkMessage(text)) {
    await channel.send({ content: chunk, allowedMentions: NO_PINGS });
  }
}

export async function runLeadersReport(client, cfg = leadershipConfig()) {
  const guild = getPrimaryGuild(client);
  if (!guild) throw new Error('Bot is not in a server.');
  const channel = await ensureReportsChannel(guild, cfg);
  const text = await buildLeadersReportText(guild, cfg);
  await send(channel, text);
  return channel;
}

// Case-, emoji- and symbol-insensitive ("🏠 PERSONAL ROOMS" matches "Personal rooms").
const looseName = s => String(s).toLowerCase().replace(/[^\p{Letter}\p{Number}]+/gu, '');

// Rooms in the category (or categories), with the members who have their own
// View overwrite.
export function roomChannels(guild, categories) {
  const ids = new Set((Array.isArray(categories) ? categories : [categories]).map(c => c.id));
  return guild.channels.cache
    .filter(c => ids.has(c.parentId) && c.type === ChannelType.GuildText)
    .map(c => ({
      id: c.id,
      name: c.name,
      position: c.rawPosition,
      viewable: guild.members.me ? c.permissionsFor(guild.members.me)?.has(PermissionFlagsBits.ViewChannel) ?? false : true,
      memberOverwriteIds: [...c.permissionOverwrites.cache.values()]
        .filter(o => o.type === OverwriteType.Member && o.allow.has(PermissionFlagsBits.ViewChannel))
        .map(o => o.id),
    }));
}

export async function sortRooms(guild, category) {
  const channels = roomChannels(guild, category);
  // Positions of rooms the bot can't see aren't reliable; moving only the
  // visible ones scrambles the category.
  const hidden = channels.filter(c => c.viewable === false);
  if (hidden.length) return { sorted: false, sortError: `the bot can't see ${hidden.length} room(s), so it didn't re-sort` };
  const sortedList = [...channels].sort((a, b) => a.name.localeCompare(b.name));
  const current = [...channels].sort((a, b) => a.position - b.position);
  if (!sortedList.some((ch, i) => ch.id !== current[i].id)) return { sorted: false, sortError: null };
  try {
    const base = Math.min(...sortedList.map(c => c.position));
    await guild.channels.setPositions(sortedList.map((c, i) => ({ channel: c.id, position: base + i })));
    return { sorted: true, sortError: null };
  } catch (err) {
    // Usually Missing Access: rooms not synced to the category don't inherit
    // the bot's View permission.
    logger.warn('Rooms re-sort failed:', err.message);
    return { sorted: false, sortError: err.message };
  }
}

export function welcomeText(memberId, allianceTag) {
  return [
    `👋 Welcome to ${allianceTag || 'the alliance'}, <@${memberId}>!`,
    'This is your personal room. Only you and the leaders can see it.',
    'Please post your sitters here in this room, and ask the leaders anything you need.',
  ].join('\n');
}

// member: plainMember() shape. Creates the room (category permissions + the
// member), posts the welcome and, unless told not to, re-sorts the category.
export async function createPersonalRoom(guild, category, member, players, { sort = true, cfg = leadershipConfig() } = {}) {
  const match = matchMemberToPlayer(member, players);
  const name = roomNameFor(match.status === 'matched' ? match.player.player : member.displayName);
  const overwrites = [...category.permissionOverwrites.cache.values()].map(o => ({
    id: o.id, type: o.type, allow: o.allow.bitfield, deny: o.deny.bitfield,
  }));
  overwrites.push({
    id: member.id,
    type: OverwriteType.Member,
    allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
  });
  const ch = await guild.channels.create({
    name, type: ChannelType.GuildText, parent: category.id, permissionOverwrites: overwrites,
    reason: `Personal room for ${member.displayName}`,
  });
  await ch.send({ content: welcomeText(member.id, cfg.allianceTag), allowedMentions: { users: [member.id] } })
    .catch(err => logger.warn('Welcome post failed:', err.message));
  if (sort) await sortRooms(guild, category);
  logger.info(`Created personal room #${ch.name} for ${member.displayName}`);
  return ch;
}

// Every personal-rooms category ("Personal rooms", "Personal rooms AXE 1",
// "Personal rooms AXE 2", ...), top to bottom.
export function findRoomsCategories(guild, cfg = leadershipConfig()) {
  if (!cfg.roomsCategoryName) return [];
  return [...guild.channels.cache
    .filter(c => c.type === ChannelType.GuildCategory && isRoomsCategoryName(c.name, cfg.roomsCategoryName))
    .values()]
    .sort((a, b) => a.rawPosition - b.rawPosition);
}

const childCount = (guild, category) => guild.channels.cache.filter(c => c.parentId === category.id).size;

// The category a new room goes into: the first one with fewer than 50
// channels. When all are full, a next one is created right below the last,
// with the same permissions ("... AXE 2" -> "... AXE 3").
export async function findRoomsCategory(guild, cfg = leadershipConfig()) {
  const categories = findRoomsCategories(guild, cfg);
  if (!categories.length) return null;
  const pick = pickRoomsCategory(categories.map(c => ({ id: c.id, name: c.name, position: c.rawPosition, childCount: childCount(guild, c) })));
  if (pick) return categories.find(c => c.id === pick.id);
  const last = categories[categories.length - 1];
  const name = nextRoomsCategoryName(last.name);
  const created = await guild.channels.create({
    name,
    type: ChannelType.GuildCategory,
    permissionOverwrites: [...last.permissionOverwrites.cache.values()].map(o => ({ id: o.id, type: o.type, allow: o.allow.bitfield, deny: o.deny.bitfield })),
    reason: `"${last.name}" is full (${CATEGORY_CHANNEL_LIMIT} channels)`,
  });
  await created.setPosition(last.position + 1).catch(err => logger.warn(`Couldn't move "${name}" below "${last.name}": ${err.message}`));
  logger.info(`Rooms category "${last.name}" is full; created "${name}"`);
  return created;
}

// Re-sorts each rooms category alphabetically on its own (rooms never move
// between categories).
export async function sortAllRooms(guild, categories) {
  let sorted = false;
  for (const category of categories) {
    const r = await sortRooms(guild, category);
    if (r.sortError) return { sorted, sortError: r.sortError };
    sorted ||= r.sorted;
  }
  return { sorted, sortError: null };
}

export { plainMember };


export async function runRoomsUpkeep(client, cfg = leadershipConfig()) {
  const guild = getPrimaryGuild(client);
  if (!guild) throw new Error('Bot is not in a server.');
  if (!cfg.roomsCategoryName) throw new Error('ROOMS_CATEGORY_NAME is not set.');
  await guild.channels.fetch();
  const categories = findRoomsCategories(guild, cfg);
  if (!categories.length) throw new Error(`Category "${cfg.roomsCategoryName}" not found.`);

  const fetched = await fetchAllMembers(guild);
  const members = [...fetched.values()].map(plainMember);
  const rooms = () => roomChannels(guild, findRoomsCategories(guild, cfg));
  const players = cfg.allianceTag ? currentAlliancePlayers(cfg.allianceTag) : [];
  const roomNamesFor = m => {
    const match = matchMemberToPlayer(m, players);
    return [match.status === 'matched' ? roomNameFor(match.player.player) : null, roomNameFor(m.displayName), roomNameFor(String(m.displayName).split(/[|/]/)[0])];
  };
  const planArgs = { members, memberRoleName: cfg.memberRoleName, leaderRoleNames: cfg.leaderRoleNames, roomNamesFor };

  let plan = planRoomUpkeep({ channels: rooms(), ...planArgs });

  const created = [];
  if (cfg.roomsAutoCreate && plan.hidden.length === 0) {
    for (const m of plan.missing.slice(0, cfg.roomsAutoCreateMax)) {
      const category = await findRoomsCategory(guild, cfg);
      const ch = await createPersonalRoom(guild, category, m, players, { sort: false, cfg });
      created.push({ memberId: m.id, channelId: ch.id });
    }
  }

  plan = planRoomUpkeep({ channels: rooms(), ...planArgs });
  const { sorted, sortError } = plan.hidden.length ? { sorted: false, sortError: null } : await sortAllRooms(guild, findRoomsCategories(guild, cfg));

  const channel = await ensureReportsChannel(guild, cfg);
  await send(channel, formatRoomsReport({ dateLabel: dateLabel(cfg), plan, created, sorted, sortError, autoCreate: cfg.roomsAutoCreate }));
  return { created, sorted, plan };
}

export function startLeadershipJobs(client, cfg = leadershipConfig()) {
  const opts = { timezone: cfg.timezone };
  cron.schedule(cfg.reportCron, () => {
    runLeadersReport(client, cfg).catch(err => logger.error('Leaders report failed:', err));
  }, opts);
  if (cfg.roomsCategoryName) {
    cron.schedule(cfg.roomsCron, () => {
      runRoomsUpkeep(client, cfg).catch(err => logger.error('Rooms upkeep failed:', err));
    }, opts);
  }
  logger.info(`Leadership jobs scheduled (report "${cfg.reportCron}", rooms "${cfg.roomsCategoryName ? cfg.roomsCron : 'off'}", ${cfg.timezone})`);
}
