// Travco def call embeds in the def feed channel.
import { parseAmount, parseVillage } from '../pushrooms/parse.js';

// Offset (ms) of a time zone at a given instant.
function tzOffsetMs(tz, date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - date.getTime();
}

// Wall-clock time in `tz` -> unix seconds.
export function zonedToUnix({ year, month, day, hour, minute, second = 0 }, tz = 'UTC') {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const offset = tzOffsetMs(tz, new Date(guess));
  return Math.floor((guess - offset) / 1000);
}

// Explicit "UTC+2" / "GMT-1" / "UTC" in the text -> offset in minutes, else null.
function explicitOffsetMin(s) {
  const m = s.match(/\b(?:UTC|GMT)\s*(?:([+\-\u2212])\s*(\d{1,2})(?::?(\d{2}))?)?/i);
  if (!m) return null;
  if (!m[1]) return 0;
  const min = (+m[2]) * 60 + (+(m[3] ?? 0));
  return m[1] === '+' ? min : -min;
}

// Impact time as Travco may write it. Returns unix seconds or null.
//   <t:1765473600:F> · 2026-12-11 18:05:00 · 11.12.2026 18:05:00 · 11.12.26 18:05
//   22:39:51, 16.12. - UTC+0 (Travco def call) · 16.12. 22:39 · 18:05:00 (next occurrence) · "in 2h 30m"
// An explicit UTC/GMT offset in the text wins over `tz`. A date without a year
// is taken in the current year, or next year if that is long past (Dec -> Jan).
export function parseImpact(text, { now = Math.floor(Date.now() / 1000), tz = 'UTC' } = {}) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  let m = s.match(/<t:(\d{9,11})(?::\w)?>/);
  if (m) return Number(m[1]);
  const offset = explicitOffsetMin(s);
  const toUnix = parts => offset == null
    ? zonedToUnix(parts, tz)
    : Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second ?? 0) / 1000) - offset * 60;
  const nowParts = (() => {
    const d = new Date(now * 1000 + (offset == null ? tzOffsetMs(tz, new Date(now * 1000)) : offset * 60000));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  })();
  const withYear = (y, rest) => {
    if (y) return toUnix({ year: y.length === 2 ? 2000 + +y : +y, ...rest });
    let t = toUnix({ year: nowParts.year, ...rest });
    if (t < now - 180 * 86400) t = toUnix({ year: nowParts.year + 1, ...rest });
    return t;
  };
  m = s.match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) return toUnix({ year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5], second: +(m[6] ?? 0) });
  // date first: 16.12.2026 22:39 · 16.12. 22:39:51 · 16/12/26, 22:39
  m = s.match(/(\d{1,2})[./](\d{1,2})[./]?(\d{4}|\d{2}(?!:))?[ ,\-]+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) return withYear(m[3], { month: +m[2], day: +m[1], hour: +m[4], minute: +m[5], second: +(m[6] ?? 0) });
  // time first: 22:39:51, 16.12. · 22:39 16.12.2026
  m = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?[ ,\-]+(\d{1,2})[./](\d{1,2})(?:[./](\d{4}|\d{2})?)?/);
  if (m) return withYear(m[6], { month: +m[5], day: +m[4], hour: +m[1], minute: +m[2], second: +(m[3] ?? 0) });
  m = s.match(/\bin\s+(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?/i);
  if (m && (m[1] || m[2])) return now + (+(m[1] ?? 0)) * 3600 + (+(m[2] ?? 0)) * 60;
  m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:[\s,\-]*(?:UTC|GMT)\s*(?:[+\-\u2212]\s*\d{1,2}(?::?\d{2})?)?)?$/i);
  if (m) {
    let t = toUnix({ ...nowParts, hour: +m[1], minute: +m[2], second: +(m[3] ?? 0) });
    if (t < now - 60) t += 86400;
    return t;
  }
  return null;
}

function findField(embed, test) {
  return (embed?.fields ?? []).find(f => test(String(f.name ?? '').toLowerCase()));
}

// A new def call (not a "troops sent" update). Returns null if it isn't one.
export function parseDefCallEmbed(embed, opts = {}) {
  const title = String(embed?.title ?? '').toLowerCase();
  if (/sent|update/.test(title)) return null;
  if (!/def|call|attack|incoming|reinforc/.test(title)) return null;
  const villageField = findField(embed, n => n.includes('village') || n.includes('target'));
  if (!villageField) return null;
  const village = parseVillage(villageField.value);
  if (village.x == null) return null;
  const impactField = findField(embed, n => /impact|arriv|land|time/.test(n));
  const amountField = findField(embed, n => /amount|need|def|troops|total/.test(n) && !/time|village|target/.test(n));
  const noteField = findField(embed, n => /note|comment|info/.test(n));
  const needed = amountField ? parseAmount(String(amountField.value).split('/').pop()) : null;
  return {
    village,
    impactText: impactField?.value ?? null,
    impactAt: impactField ? parseImpact(impactField.value, opts) : null,
    needed,
    note: noteField?.value ? String(noteField.value).trim() : null,
    requester: embed?.footer?.text ?? embed?.author?.name ?? null,
    url: embed?.url ?? null,
  };
}

// "Update troops sent" -> village + running total, for linking to the call.
export function parseDefSentUpdate(embed) {
  const title = String(embed?.title ?? '').toLowerCase();
  if (!title.includes('troops sent')) return null;
  const villageField = findField(embed, n => n.includes('village'));
  if (!villageField) return null;
  const totalField = findField(embed, n => n.includes('total'));
  const m = String(totalField?.value ?? '').replace(/[\s,.]/g, '').match(/^(\d+)\/(\d+)$/);
  return { village: parseVillage(villageField.value), total: m ? +m[1] : null, needed: m ? +m[2] : null };
}
