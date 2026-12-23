// Parsing for Travco push feeds and members' "sent" messages.

const INVISIBLE = /[​-‏‪-‮⁠-⁤﻿]/g;

// "150000", "1,000,000", "137 000", "7.581", "2k", "2.5k", "1m", "1kk"
export function parseAmount(raw) {
  if (raw == null) return null;
  const s = String(raw).replace(INVISIBLE, '').trim().toLowerCase();
  const m = s.match(/^(\d{1,3}(?:[\s,.'  ]\d{3})+|\d+(?:[.,]\d+)?)\s*(kk|k|m)?$/);
  if (!m) return null;
  let [, num, suffix] = m;
  let value;
  // "7.581" / "137 000" are thousands separators; "1.5k" is a decimal.
  if (/^\d{1,3}([\s,.'\u00a0\u202f]\d{3})+$/.test(num) && !suffix) {
    value = Number(num.replace(/[\s,.'  ]/g, ''));
  } else {
    value = Number(num.replace(',', '.'));
  }
  if (suffix === 'k') value *= 1_000;
  if (suffix === 'm' || suffix === 'kk') value *= 1_000_000;
  value = Math.round(value);
  return Number.isFinite(value) && value > 0 ? value : null;
}

// Markdown links become their text: "[77/9 - DEATH PARADE](https://...)" ->
// "77/9 - DEATH PARADE". The text may itself hold brackets ("[69/49 - [01] One](...)").
export const stripLinks = s => String(s ?? '').replace(/\[(.*?)\]\(<?https?:\/\/[^)]*>?\)/g, '$1');

// "-45/-58 - 02. Amaterasu" or "(-45|-58) Amaterasu"
export function parseVillage(text) {
  const s = stripLinks(String(text ?? '').replace(INVISIBLE, '')).trim();
  const m = s.match(/\(?\s*(-?\d+)\s*[/|]\s*(-?\d+)\s*\)?\s*(?:-\s*)?(.*)$/);
  if (!m) return { x: null, y: null, name: s, label: s };
  return { x: Number(m[1]), y: Number(m[2]), name: m[3].trim(), label: s };
}

function field(embed, ...names) {
  const fields = embed?.fields ?? [];
  for (const n of names) {
    const f = fields.find(x => String(x.name ?? '').trim().toLowerCase() === n);
    if (f) return String(f.value ?? '').trim();
  }
  return null;
}

// Travco webhook embeds:
//   request: title "New resource push", fields Village, Amount
//   sent:    title "resources sent", fields Village, "total sent" ("19200/1000000")
export function parseTravcoEmbed(embed) {
  const title = String(embed?.title ?? '').toLowerCase();
  const villageText = field(embed, 'village');
  if (!villageText) return null;
  const village = parseVillage(villageText);
  if (title.includes('new resource push')) {
    const amount = parseAmount(field(embed, 'amount'));
    if (!amount) return null;
    return { kind: 'request', village, amount, requester: embed?.footer?.text ?? embed?.author?.name ?? null, url: embed?.url ?? null };
  }
  if (title.includes('resources sent')) {
    const total = field(embed, 'total sent');
    const m = String(total ?? '').replace(/[\s,.]/g, '').match(/^(\d+)\/(\d+)$/);
    if (!m) return null;
    return { kind: 'sent', village, total: Number(m[1]), target: Number(m[2]) };
  }
  return null;
}

const AMOUNT_RE = /(\d{1,3}(?:[ ,.'  ]\d{3})+|\d+(?:[.,]\d+)?)\s*(kk|k|m)?(?![\w/|])/gi;
const SELF = new Set(['i', 'me', 'we', 'just', 'already', 'have', 'i have', 'i just', 'i already', 'ive', "i've", 'just now']);
const FUTURE = /\b(will|gonna|going to|can|could|planning|plan to|later|tomorrow)\b/i;

// One line → { amount, name } or null. name is who sent it when the line says
// so ("2000 from Jester", "Jester sent 2k"), otherwise null (= the author).
export function parseSentLine(line) {
  let s = String(line ?? '').replace(INVISIBLE, '').replace(/[*_~`>]/g, ' ').trim();
  if (!s) return null;
  // Drop coordinates and URLs so they aren't read as amounts.
  s = s.replace(/https?:\/\/\S+/g, ' ').replace(/\(?-?\d+\s*[/|]\s*-?\d+\)?/g, ' ').replace(/\s+/g, ' ').trim();
  if (FUTURE.test(s)) return null;

  const amounts = [...s.matchAll(AMOUNT_RE)];
  if (amounts.length !== 1) return null;
  const amount = parseAmount(`${amounts[0][1]}${amounts[0][2] ?? ''}`);
  if (!amount) return null;
  const amountText = amounts[0][0];

  const lower = s.toLowerCase();
  const bare = lower.replace(amountText.toLowerCase(), '').replace(/[+\s.!]/g, '') === '';
  const keyword = /\b(sent|send|sending|pushed|push|delivered|from|by)\b|^\+/.test(lower);
  if (!bare && !keyword) return null;

  let name = null;
  const from = s.match(/\b(?:from|by)\s+@?([^\d,;:!?]{2,32}?)\s*$/i);
  if (from) name = from[1].trim();
  if (!name) {
    const before = s.match(/^@?(.{2,32}?)\s+(?:sent|pushed|delivered)\b/i);
    if (before && !SELF.has(before[1].trim().toLowerCase()) && !/\d/.test(before[1])) name = before[1].trim();
  }
  return { amount, name };
}

export function parseSentMessage(text) {
  return String(text ?? '').split(/\r?\n/).map(parseSentLine).filter(Boolean);
}
