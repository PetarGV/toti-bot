// Reads Travco feed messages and records who sent def / resources.
import { normalizeNameForMatch } from '../utils/memberMapMonitor.js';
import { looseName } from '../pushrooms/handler.js';
import { parseTravcoEmbed } from '../pushrooms/parse.js';
import { leadershipConfig } from '../leadership/config.js';
import { parseDefSentEmbed, parseFooter } from './parse.js';
import { recordContribution, travcoDelta } from './store.js';

const isChannel = (channel, name) => !!channel?.name && !!name && looseName(channel.name) === looseName(name);

// Returns the contributions recorded (for tests / logging).
export function ingestFeedMessage(message, cfg = leadershipConfig()) {
  if (!message?.guild || (!message.author?.bot && !message.webhookId)) return [];
  const isDef = isChannel(message.channel, cfg.defFeedChannelName);
  const isPush = isChannel(message.channel, cfg.pushFeedChannelName);
  if (!isDef && !isPush) return [];
  const createdAt = message.createdTimestamp ? Math.floor(message.createdTimestamp / 1000) : null;
  const out = [];
  (message.embeds ?? []).forEach((embed, i) => {
    const messageId = i === 0 ? message.id : `${message.id}:${i}`;
    if (isDef) {
      const d = parseDefSentEmbed(embed);
      if (d) out.push({ messageId, kind: 'def', name: d.name, amount: d.amount });
    }
    if (isPush) {
      const p = parseTravcoEmbed(embed);
      if (p?.kind !== 'sent') return;
      const footer = parseFooter(embed?.footer?.text ?? embed?.author?.name);
      if (!footer?.name) return;
      const villageKey = p.village.x != null ? `${p.village.x}|${p.village.y}` : p.village.label;
      const delta = travcoDelta(villageKey, p.total);
      const amount = footer.amount ?? delta;
      if (amount > 0) out.push({ messageId, kind: 'push', name: footer.name, amount });
    }
  });
  for (const c of out) recordContribution({ ...c, nameKey: normalizeNameForMatch(c.name), createdAt });
  return out;
}
