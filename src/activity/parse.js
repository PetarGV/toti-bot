// Travco feed embeds that tell us who contributed what.
//   def:       title "Update troops sent", footer "ReginaRage - Def sent: 4000"
//              (the sender, and all they have sent to that call so far)
//   resources: title "resources sent", footer = the push's owner (the receiver),
//              so it says nothing about who sent them
import { parseAmount, parseVillage } from '../pushrooms/parse.js';

const INVISIBLE = /[​-‏‪-‮⁠-⁤﻿]/g;

// "ReginaRage - Def sent: 4000" -> { name: 'ReginaRage', amount: 4000 }
// "Jester" -> { name: 'Jester', amount: null }
export function parseFooter(text) {
  const s = String(text ?? '').replace(INVISIBLE, '').trim();
  if (!s) return null;
  const m = s.match(/^(.+?)\s+[-–—|:]\s+.*?([\d][\d\s,.']*\s*(?:k|kk|m)?)\s*$/i);
  if (m) {
    const amount = parseAmount(m[2].trim());
    if (amount) return { name: m[1].trim(), amount };
  }
  const name = s.split(/\s+[-–—|]\s+/)[0].trim();
  return name ? { name, amount: null } : null;
}

// "New defense call" / "New permanent defense call" -> its village, else null.
export function parseNewDefCall(embed) {
  if (!/\bnew\b.*\bdef/i.test(String(embed?.title ?? ''))) return null;
  const f = (embed.fields ?? []).find(x => /village/i.test(String(x.name ?? '')));
  return f ? parseVillage(f.value) : null;
}

export function parseDefSentEmbed(embed) {
  const title = String(embed?.title ?? '').toLowerCase();
  if (!title.includes('troops sent') && !title.includes('def sent')) return null;
  const footer = parseFooter(embed?.footer?.text);
  if (!footer?.name || !footer.amount) return null;
  return { kind: 'def', name: footer.name, amount: footer.amount };
}
