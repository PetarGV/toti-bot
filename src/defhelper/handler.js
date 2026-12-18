// Def call helper: on each Travco def call, work out which alliance members
// can land in time and ping only them; record calls and answers.
import { logger } from '../utils/logger.js';
import { prepare } from '../db/client.js';
import { normalizeNameForMatch, memberDisplayName } from '../utils/memberMapMonitor.js';
import { chunkMessage } from '../leadership/report.js';
import { matchAllMembers } from '../utils/nameMatch.js';
import { leadershipConfig } from '../leadership/config.js';
import { looseName } from '../pushrooms/handler.js';
import { parseFooter } from '../activity/parse.js';
import { computeReach, formatDuration } from './reach.js';
import { parseDefCallEmbed, parseDefSentUpdate } from './parse.js';
import { getCall, saveCall, findRecentCall, recordResponse } from './store.js';
import { defUids } from './roles.js';
import { fetchAllMembers } from '../utils/members.js';
import { tsByCoord } from '../travco/sync.js';

export function defHelperConfig(env = process.env) {
  return {
    enabled: !/^(0|false|no|off)$/i.test(env.DEF_HELPER ?? ''),
    ping: !/^(0|false|no|off)$/i.test(env.DEF_HELPER_PING ?? ''),
    maxPings: Number.parseInt(env.DEF_HELPER_MAX_PINGS ?? '25', 10) || 25,
    serverSpeed: Number.parseFloat(env.TRAVIAN_SPEED ?? '1') || 1,
    timezone: (env.TRAVIAN_TZ ?? 'UTC').trim(),
    // Tournament Square speeds up the part of a trip beyond this many fields.
    tsThreshold: Number.parseInt(env.TS_THRESHOLD ?? '20', 10) || 20,
  };
}

// tag: one alliance tag or a list (confederation: every alliance helps def).
export function allianceVillages(tag) {
  const tags = [].concat(tag ?? []).map(t => String(t).toLowerCase()).filter(Boolean);
  if (!tags.length) return [];
  return prepare(`SELECT uid, player, tid, x, y, village FROM x_world
                  WHERE uid IS NOT NULL AND uid != 0 AND LOWER(alliance) IN (${tags.map(() => '?').join(',')})`).all(...tags);
}

function ownerAt(x, y) {
  return prepare('SELECT uid, player FROM x_world WHERE x = ? AND y = ? LIMIT 1').get(x, y) ?? null;
}

// uid -> [discord ids] from the member cache.
export function discordIdsByUid(members, players, linksById = new Map()) {
  const { byId } = matchAllMembers(members, players, linksById);
  const out = new Map();
  for (const m of members) {
    if (m.bot) continue;
    const p = byId.get(m.id);
    if (!p) continue;
    const list = out.get(p.uid) ?? [];
    list.push(m.id);
    out.set(p.uid, list);
  }
  return out;
}

const fmtCoords = v => `(${v.x}|${v.y})`;

// Discord ids of members whose players can land in time.
export function reachableIds(reach, idsByUid) {
  return [...new Set(reach.filter(r => r.landsInf || r.landsCav).flatMap(r => idsByUid.get(r.uid) ?? []))];
}

export function formatDefCallReply({ call, reach, idsByUid, ping, maxPings, defOnly = false }) {
  const who = r => {
    const ids = idsByUid.get(r.uid) ?? [];
    return ping && ids.length ? ids.map(id => `<@${id}>`).join(' ') : `**${r.player}**`;
  };
  const tsTag = r => (r.tsPct > 100 ? ` · TS ${r.tsPct}%` : '');
  const line = (r, sec, unit) => `${who(r)} ${r.distance.toFixed(1)} fields · ${unit} ${formatDuration(sec)}${tsTag(r)}`;
  const head = [`🛡️ **Def call ${fmtCoords(call.village)} ${call.village.name || ''}**${call.defender ? ` · ${call.defender}` : ''}${call.needed ? ` · needs ${call.needed.toLocaleString('en-US')}` : ''}`];
  if (call.note) head.push(`📝 ${call.note.replace(/\s+/g, ' ').slice(0, 300)}`);
  const pinged = new Set();

  if (call.impactAt == null) {
    head.push(`Couldn't read the landing time${call.impactText ? ` ("${call.impactText}")` : ''}, so nobody is pinged. Closest members:`);
    head.push(...reach.slice(0, 15).map(r => `• **${r.player}** ${r.distance.toFixed(1)} fields · inf ${formatDuration(r.infSec)} · cav ${formatDuration(r.cavSec)}`));
  } else {
    head.push(`Lands <t:${call.impactAt}:T> (<t:${call.impactAt}:R>).`);
    const inf = reach.filter(r => r.landsInf);
    const cavOnly = reach.filter(r => !r.landsInf && r.landsCav);
    const budget = { left: maxPings };
    const take = (rows, sec, unit) => rows.map(r => {
      if (budget.left > 0 && (idsByUid.get(r.uid) ?? []).length) { pinged.add(r.uid); budget.left--; return `• ${line(r, sec(r), unit)}`; }
      return `• **${r.player}** ${r.distance.toFixed(1)} fields · ${unit} ${formatDuration(sec(r))}${tsTag(r)}${(idsByUid.get(r.uid) ?? []).length ? '' : ' (not on Discord)'}`;
    });
    head.push(`**Infantry can land (${inf.length})**`);
    head.push(...(inf.length ? take(inf, r => r.infSec, 'inf') : ['• nobody']));
    head.push(`**Only cavalry can land (${cavOnly.length})**`);
    head.push(...(cavOnly.length ? take(cavOnly, r => r.cavSec, 'cav') : ['• nobody']));
    if (!inf.length && !cavOnly.length) head.push('Nobody in the alliance can land this in time.');
  }
  if (defOnly) head.push('-# Only players with the DEF or Hybrid role are counted.');
  head.push('-# ETA = fastest village, main def unit speed, Tournament Square from Travco where known, no artefacts.');
  return { text: head.join('\n'), pinged };
}

// opts.relay: promise of the Travco move ({ thread, repost, isThread }); when the
// call was moved into its room (or thread), the reply goes there instead of the channel.
export async function handleDefFeedMessage(message, cfg = leadershipConfig(), dh = defHelperConfig(), opts = {}) {
  if (!dh.enabled || !message?.guild || (!message.author?.bot && !message.webhookId)) return;
  if (!message.channel?.name || looseName(message.channel.name) !== looseName(cfg.defFeedChannelName)) return;

  for (const embed of message.embeds ?? []) {
    const update = parseDefSentUpdate(embed);
    if (update) {
      const footer = parseFooter(embed?.footer?.text);
      if (footer?.name && footer.amount && update.village.x != null) {
        const call = findRecentCall(update.village.x, update.village.y);
        recordResponse({ messageId: message.id, callId: call?.message_id, name: footer.name, nameKey: normalizeNameForMatch(footer.name), amount: footer.amount, total: update.total });
      }
      continue;
    }
    const parsed = parseDefCallEmbed(embed, { tz: dh.timezone });
    if (!parsed) {
      if (embed?.title) logger.info(`Def feed embed not recognised: ${JSON.stringify({ title: embed.title, fields: (embed.fields ?? []).map(f => [f.name, f.value]), footer: embed.footer?.text })}`);
      continue;
    }
    if (getCall(message.id)) continue; // already handled (edit / re-delivery)
    logger.info(`Def call ${fmtCoords(parsed.village)} impact "${parsed.impactText}" -> ${parsed.impactAt}`);

    const villages = allianceVillages(cfg.allianceTags?.length ? cfg.allianceTags : cfg.allianceTag);
    const owner = ownerAt(parsed.village.x, parsed.village.y);
    const players = [...new Map(villages.map(v => [v.uid, { uid: v.uid, player: v.player }])).values()];
    let cache = message.guild.members.cache;
    try { cache = await fetchAllMembers(message.guild); } catch (err) { logger.warn(`Def call: member fetch failed, using cache: ${err.message}`); }
    const members = [...cache.values()].map(m => ({
      id: m.id, bot: m.user?.bot ?? false, displayName: memberDisplayName(m), altNames: [m.user?.username, m.user?.globalName].filter(Boolean),
      roleNames: [...(m.roles?.cache?.values() ?? [])].map(r => r.name),
    }));
    const links = new Map();
    for (const row of prepare('SELECT discord_id, ign FROM user_ign_links').all()) links.set(row.discord_id, [...(links.get(row.discord_id) ?? []), row.ign]);
    const idsByUid = discordIdsByUid(members, players, links);
    // Only DEF / Hybrid role players count for defence (OFF players are left out).
    const defenders = defUids(members, players, links);
    const excluded = new Set(owner ? [owner.uid] : []);
    if (defenders) for (const p of players) if (!defenders.has(p.uid)) excluded.add(p.uid);
    let ts = null;
    try { ts = tsByCoord(); } catch (err) { logger.warn(`Def call: no Tournament Square data: ${err.message}`); }
    const reach = computeReach({ target: parsed.village, villages, impactAt: parsed.impactAt, serverSpeed: dh.serverSpeed, excludeUids: [...excluded], tsByCoord: ts, tsThreshold: dh.tsThreshold });

    const call = { ...parsed, messageId: message.id, channelId: message.channelId, defenderUid: owner?.uid, defender: owner?.player };
    const { text, pinged } = formatDefCallReply({ call, reach, idsByUid, ping: dh.ping, maxPings: dh.maxPings, defOnly: !!defenders });
    saveCall(call, reach, pinged);
    const users = [...pinged].flatMap(uid => idsByUid.get(uid) ?? []);
    const moved = opts.relay ? await opts.relay : null;
    // Threads mode: everyone who can land in time joins the call's thread (it
    // shows in their sidebar), also past the ping limit. Adding doesn't ping.
    // Rooms are already visible to everyone who sees the feed channel.
    if (moved?.thread && moved.isThread !== false && moved.thread.members?.add) {
      for (const id of reachableIds(reach, idsByUid)) {
        if (!users.includes(id)) await moved.thread.members.add(id).catch(err => logger.warn(`Def call: couldn't add ${id} to thread: ${err.message}`));
      }
    }
    const chunks = chunkMessage(text);
    for (let i = 0; i < chunks.length; i++) {
      const payload = { content: chunks[i], allowedMentions: { users } };
      if (moved?.thread) {
        if (i === 0 && moved.repost) await moved.repost.reply(payload).catch(() => moved.thread.send(payload));
        else await moved.thread.send(payload);
      } else if (i === 0) await message.reply(payload).catch(() => message.channel.send(payload));
      else await message.channel.send(payload);
    }
  }
}
