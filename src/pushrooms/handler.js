// Travco push rooms: a room per Travco push request, members' "sent X" posts
// tallied together with Travco's own "resources sent" totals.
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { logger } from '../utils/logger.js';
import { normalizeNameForMatch, memberDisplayName } from '../utils/memberMapMonitor.js';
import { roomNameFor } from '../leadership/rooms.js';
import { parseTravcoEmbed, parseSentMessage } from './parse.js';
import {
  createRoom, getRoom, findOpenRoomByVillage, setTravcoTotal, closeRoom, reopenRoom, closedRooms, entriesForMessage,
  replaceEntriesForMessage, deleteEntriesForMessage, discordTotal,
} from './store.js';

export function pushConfig(env = process.env) {
  return {
    feedChannelName: (env.PUSH_FEED_CHANNEL_NAME ?? 'push-req').trim(),
    categoryName: (env.PUSH_ROOMS_CATEGORY_NAME ?? 'Pushes').trim(),
    memberRoleName: (env.MEMBER_ROLE_NAME ?? env.ALLIANCE_TAG ?? '').trim(),
    // Confederation alliances (CONFED_TAGS) see the push rooms too.
    confedRoleNames: String(env.CONFED_TAGS ?? '').split(',').map(s => s.trim()).filter(Boolean),
  };
}

const fmt = n => Number(n).toLocaleString('en-US');
const NO_PINGS = { parse: [] };

export function totalsLine(room, discord) {
  const recorded = Number(room.travco_total ?? 0) + Number(discord);
  const pct = room.target ? Math.floor((recorded / room.target) * 100) : 0;
  const remaining = Math.max(0, room.target - recorded);
  return `Recorded: **${fmt(recorded)} / ${fmt(room.target)}** (${pct}%) · Remaining: ${fmt(remaining)}\nTravco: ${fmt(room.travco_total ?? 0)} · Discord: ${fmt(discord)}`;
}

// Channel names often carry emoji ("🌾push-req🌾"): compare letters/digits only.
export const looseName = s => String(s ?? '').toLowerCase().replace(/[^\p{Letter}\p{Number}]+/gu, '');

export function isFeedChannel(channel, cfg = pushConfig()) {
  return !!channel?.name && looseName(channel.name) === looseName(cfg.feedChannelName);
}

async function ensureCategory(guild, feedChannel, cfg) {
  const existing = guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && c.name.toLowerCase() === cfg.categoryName.toLowerCase());
  if (existing) return existing;
  const overwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: guild.members.me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] },
  ];
  for (const roleName of [cfg.memberRoleName, ...(cfg.confedRoleNames ?? [])]) {
    const role = guild.roles.cache.find(r => r.name === roleName);
    if (role) overwrites.push({ id: role.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] });
  }
  const cat = await guild.channels.create({
    name: cfg.categoryName, type: ChannelType.GuildCategory, permissionOverwrites: overwrites,
    reason: 'Category for Travco push rooms',
  });
  if (feedChannel?.parent) await cat.setPosition(feedChannel.parent.position + 1).catch(() => {});
  logger.info(`Created push rooms category ${cat.name}`);
  return cat;
}

async function openRoom(message, parsed, cfg) {
  const { guild } = message;
  const v = parsed.village;
  if (findOpenRoomByVillage(v.x, v.y, v.label)) return null; // already have one
  const category = await ensureCategory(guild, message.channel, cfg);
  const coords = v.x != null ? `${v.x}|${v.y}` : '';
  const name = roomNameFor(`push ${v.x ?? ''} ${v.y ?? ''} ${v.name}`);
  const channel = await guild.channels.create({
    name, type: ChannelType.GuildText, parent: category.id,
    topic: `Resource push to ${v.label} · target ${fmt(parsed.amount)}${parsed.requester ? ` · for ${parsed.requester}` : ''}`,
    reason: 'Travco resource push request',
  });
  createRoom({ channelId: channel.id, feedMessageId: message.id, village: v.label, x: v.x, y: v.y, target: parsed.amount, requester: parsed.requester });
  const room = getRoom(channel.id);
  await channel.send({
    content: [
      `## 📦 Resource push: ${coords ? `(${coords}) ` : ''}${v.name || v.label}`,
      `Needed: **${fmt(parsed.amount)}**${parsed.requester ? ` · requested by ${parsed.requester}` : ''}${parsed.url ? ` · [send resources](${parsed.url})` : ''}`,
      '',
      'Post what you sent: `sent 20k`, `2000 sent`, `+5k`, or for someone else `Jester sent 10k` / `10k from Jester`.',
      'Edit or delete your message to fix a mistake. Travco totals are added automatically; a shipment reported in both may count twice.',
      '',
      totalsLine(room, 0),
    ].join('\n'),
    allowedMentions: NO_PINGS,
  });
  logger.info(`Opened push room #${channel.name} for ${v.label} (${parsed.amount})`);
  return channel;
}

async function travcoSent(message, parsed) {
  const room = findOpenRoomByVillage(parsed.village.x, parsed.village.y, parsed.village.label);
  if (!room) return;
  setTravcoTotal(room.channel_id, parsed.total);
  const channel = message.guild.channels.cache.get(room.channel_id);
  if (!channel) return;
  const fresh = getRoom(room.channel_id);
  await channel.send({ content: `🔄 Travco updated.\n${totalsLine(fresh, discordTotal(room.channel_id))}`, allowedMentions: NO_PINGS });
}

// A push room only closes when a leader runs /pushes close: reaching the
// target no longer closes it (pushes often run past the first target).
export async function closePushRoom(channel) {
  const room = getRoom(channel.id);
  if (!room) return null;
  closeRoom(channel.id);
  if (!channel.name.startsWith('done-')) await channel.setName(`done-${channel.name}`.slice(0, 100)).catch(() => {});
  return getRoom(channel.id);
}

// Reopens a closed push room and re-reads the room's recent messages, so
// sends posted while it was closed are counted (✅ reaction, no reply) and
// messages edited while it was closed (e.g. "9800k" fixed to "9800") count
// with their current text.
export async function reopenPushRoom(channel, { limit = 100 } = {}) {
  const room = getRoom(channel.id);
  if (!room) return null;
  reopenRoom(channel.id);
  if (channel.name.startsWith('done-')) await channel.setName(channel.name.slice(5)).catch(() => {});
  let recovered = 0;
  let corrected = 0;
  if (channel.messages?.fetch) {
    const fetched = await channel.messages.fetch({ limit }).catch(() => null);
    const msgs = [...(fetched?.values?.() ?? [])]
      .filter(m => !m.author?.bot)
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    const members = [...(channel.guild?.members?.cache?.values?.() ?? [])].map(m => ({ id: m.id, displayName: memberDisplayName(m) }));
    for (const m of msgs) {
      const before = entriesForMessage(m.id);
      const parsed = parseSentMessage(m.content);
      if (parsed.length === 0) {
        if (before.length) { deleteEntriesForMessage(m.id); corrected++; }
        continue;
      }
      const author = { id: m.author.id, displayName: m.member ? memberDisplayName(m.member) : m.author.username };
      const entries = parsed.map(p => ({ amount: p.amount, ...resolveContributor(p.name, author, members) }));
      const same = before.length === entries.length && before.every((e, i) => Number(e.amount) === entries[i].amount && e.contributor_key === entries[i].key);
      if (same) continue;
      replaceEntriesForMessage(channel.id, { id: m.id, authorId: m.author.id, createdTimestamp: m.createdTimestamp }, entries);
      if (before.length) corrected++;
      else { recovered++; await m.react('✅').catch(() => {}); }
    }
  }
  logger.info(`Reopened push room #${channel.name}: ${recovered} send(s) added, ${corrected} corrected`);
  return { room: getRoom(channel.id), recovered, corrected };
}

// Startup: rooms the old code closed automatically (closed_by is empty; a
// leader's /pushes close sets it) are reopened, since pushes no longer close
// on their own. Rooms already deleted on Discord are left alone.
export async function reopenWronglyClosedRooms(guild) {
  const out = [];
  for (const room of closedRooms()) {
    if (room.closed_by) continue;
    const channel = guild.channels.cache.get(room.channel_id);
    if (!channel) continue;
    const res = await reopenPushRoom(channel).catch(err => { logger.warn(`Couldn't reopen push room ${room.channel_id}: ${err.message}`); return null; });
    if (res) out.push({ channel, recovered: res.recovered, corrected: res.corrected });
  }
  return out;
}
// Who gets the credit: a named member if the text names one, else the author.
export function resolveContributor(name, author, members) {
  if (!name) return { key: author.id, name: author.displayName };
  const n = normalizeNameForMatch(name);
  const hit = members.find(m => normalizeNameForMatch(m.displayName) === n)
    ?? members.find(m => n.length >= 3 && normalizeNameForMatch(m.displayName).includes(n));
  if (hit) return { key: hit.id, name: hit.displayName };
  return { key: `name:${n}`, name };
}

async function recordSent(message, room, { edited = false } = {}) {
  const parsed = parseSentMessage(message.content);
  const hadEntries = deleteEntriesForMessage(message.id) > 0;
  if (parsed.length === 0) {
    if (hadEntries) {
      await message.channel.send({ content: `↩️ Removed the entry from that edited message.\n${totalsLine(getRoom(room.channel_id), discordTotal(room.channel_id))}`, allowedMentions: NO_PINGS });
    }
    return;
  }
  const members = [...message.guild.members.cache.values()].map(m => ({ id: m.id, displayName: memberDisplayName(m) }));
  const author = { id: message.author.id, displayName: message.member ? memberDisplayName(message.member) : message.author.username };
  const entries = parsed.map(p => ({ amount: p.amount, ...resolveContributor(p.name, author, members) }));
  replaceEntriesForMessage(room.channel_id, { id: message.id, authorId: message.author.id, createdTimestamp: message.createdTimestamp }, entries);
  const fresh = getRoom(room.channel_id);
  const what = entries.map(e => `${fmt(e.amount)}${e.key !== author.id ? ` for ${e.name}` : ''}`).join(', ');
  await message.reply({ content: `${edited ? '✏️ Updated' : '✅ Added'} ${what}.\n${totalsLine(fresh, discordTotal(room.channel_id))}`, allowedMentions: NO_PINGS });
}

export async function handlePushMessage(message, { edited = false } = {}) {
  if (!message.guild) return;
  const cfg = pushConfig();
  if (isFeedChannel(message.channel, cfg)) {
    if (!message.author?.bot && !message.webhookId) return;
    for (const embed of message.embeds ?? []) {
      const parsed = parseTravcoEmbed(embed);
      if (parsed?.kind === 'request') await openRoom(message, parsed, cfg);
      if (parsed?.kind === 'sent') await travcoSent(message, parsed);
    }
    return;
  }
  if (message.author?.bot) return;
  const room = getRoom(message.channelId);
  if (!room || room.status !== 'open') return;
  await recordSent(message, room, { edited });
}

export async function handlePushMessageDelete(message) {
  const room = getRoom(message.channelId);
  if (!room) return;
  if (deleteEntriesForMessage(message.id) > 0 && room.status === 'open') {
    const channel = message.guild?.channels.cache.get(room.channel_id);
    await channel?.send({ content: `↩️ Removed a deleted entry.\n${totalsLine(getRoom(room.channel_id), discordTotal(room.channel_id))}`, allowedMentions: NO_PINGS });
  }
}
