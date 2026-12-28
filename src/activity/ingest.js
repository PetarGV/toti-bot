// Reads Travco feed messages and records who sent def, for def calls and
// permanent (static) def calls. Travco's "resources sent" posts are not
// credited to anyone: their footer names the player the push is FOR, and
// nothing in the post says who sent the resources. Push credit comes from what
// members log in the push rooms.
import { normalizeNameForMatch } from '../utils/memberMapMonitor.js';
import { looseName } from '../pushrooms/handler.js';
import { leadershipConfig } from '../leadership/config.js';
import { parseDefSentUpdate } from '../defhelper/parse.js';
import { parseDefSentEmbed, parseNewDefCall } from './parse.js';
import { recordContribution, hasContribution, defRise, resetDefTotal } from './store.js';

const isChannel = (channel, name) => !!channel?.name && !!name && looseName(channel.name) === looseName(name);
const villageKey = (kind, v) => `${kind}:${v.x != null ? `${v.x}|${v.y}` : v.label}`;

// Returns the contributions recorded (for tests / logging).
export function ingestFeedMessage(message, cfg = leadershipConfig()) {
  if (!message?.guild || (!message.author?.bot && !message.webhookId)) return [];
  const feed = isChannel(message.channel, cfg.defFeedChannelName) ? 'call'
    : isChannel(message.channel, cfg.staticDefChannelName) ? 'static' : null;
  if (!feed) return [];
  const createdAt = message.createdTimestamp ? Math.floor(message.createdTimestamp / 1000) : null;
  const out = [];
  (message.embeds ?? []).forEach((embed, i) => {
    const messageId = i === 0 ? message.id : `${message.id}:${i}`;
    const opened = parseNewDefCall(embed);
    if (opened) { resetDefTotal(villageKey(feed, opened), message.id); return; }
    const d = parseDefSentEmbed(embed);
    if (!d || hasContribution(messageId, 'def')) return; // same post again (edit)
    // "Def sent: N" is everything this player has sent to this call so far, so
    // a second send repeats the first. The rise in the call's total is what is
    // new; N caps it in case the bot missed posts by other players.
    const update = parseDefSentUpdate(embed);
    const amount = update?.total == null ? d.amount : Math.min(d.amount, defRise(villageKey(feed, update.village), update.total));
    if (amount > 0) out.push({ messageId, kind: 'def', name: d.name, amount });
  });
  for (const c of out) recordContribution({ ...c, nameKey: normalizeNameForMatch(c.name), createdAt });
  return out;
}
