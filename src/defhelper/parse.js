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

// Impact time as Travco may write it. Returns unix seconds or null.
//   <t:1765473600:F> · 2026-12-11 18:05:00 · 11.12.2026 18:05:00 · 11.12.26 18:05
//   18:05:00 (next occurrence) · "in 2h 30m"
export function parseImpact(text, { now = Math.floor(Date.now() / 1000), tz = 'UTC' } = {}) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  let m = s.match(/<t:(\d{9,11})(?::\w)?>/);
  if (m) return Number(m[1]);
  m = s.match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) return zonedToUnix({ year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5], second: +(m[6] ?? 0) }, tz);
  m = s.match(/(\d{1,2})[./](\d{1,2})[./](\d{2,4})[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    const year = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return zonedToUnix({ year, month: +m[2], day: +m[1], hour: +m[4], minute: +m[5], second: +(m[6] ?? 0) }, tz);
  }
  m = s.match(/\bin\s+(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?/i);
  if (m && (m[1] || m[2])) return now + (+(m[1] ?? 0)) * 3600 + (+(m[2] ?? 0)) * 60;
  m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    const d = new Date((now + tzOffsetMs(tz, new Date(now * 1000)) / 1000) * 1000);
    let t = zonedToUnix({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: +m[1], minute: +m[2], second: +(m[3] ?? 0) }, tz);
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
  const needed = amountField ? parseAmount(String(amountField.value).split('/').pop()) : null;
  return {
    village,
    impactText: impactField?.value ?? null,
    impactAt: impactField ? parseImpact(impactField.value, opts) : null,
    needed,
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
