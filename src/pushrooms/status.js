// Per-player view of one push room: who logged how much, on which days, and
// (for an open push) which alliance members logged nothing today.
import { totalsLine } from './handler.js';

const fmt = n => Number(n).toLocaleString('en-US');

// YYYY-MM-DD of a unix time in the given time zone.
export function dayKey(unix, tz = 'UTC') {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(unix * 1000));
}

const shortDay = key => `${Number(key.slice(8, 10))}.${Number(key.slice(5, 7))}.`;

// entries: [{ key, name, amount, created_at }]
// members: [{ id, displayName }] of the alliance role(s); null skips the "nothing today" list.
export function buildPushStatus(room, entries, members, { now = Math.floor(Date.now() / 1000), tz = 'UTC', limit = 40 } = {}) {
  const byKey = new Map();
  for (const e of entries) {
    const p = byKey.get(e.key) ?? { key: e.key, name: e.name, total: 0, sends: 0, days: new Map() };
    p.name = e.name;
    p.total += Number(e.amount);
    p.sends += 1;
    const d = dayKey(e.created_at, tz);
    p.days.set(d, (p.days.get(d) ?? 0) + Number(e.amount));
    byKey.set(e.key, p);
  }
  const players = [...byKey.values()].sort((a, b) => b.total - a.total);
  const discord = players.reduce((s, p) => s + p.total, 0);
  const lines = [`📦 **${room.village}**${room.status !== 'open' ? ' (closed)' : ''}`, totalsLine(room, discord), ''];

  if (players.length === 0) {
    lines.push('Nobody has logged a send in this room yet.');
  } else {
    lines.push(`**Logged in this room (${players.length} players):**`);
    for (const [i, p] of players.slice(0, limit).entries()) {
      const days = [...p.days.entries()].map(([d, a]) => `${shortDay(d)} ${fmt(a)}`).join(' · ');
      lines.push(`${i + 1}. **${p.name}** ${fmt(p.total)} (${p.sends} send${p.sends === 1 ? '' : 's'}): ${days}`);
    }
    if (players.length > limit) lines.push(`…and ${players.length - limit} more.`);
  }

  if (members && room.status === 'open') {
    const today = dayKey(now, tz);
    const sentToday = new Set(players.filter(p => p.days.has(today)).map(p => p.key));
    const missing = members
      .filter(m => !sentToday.has(m.id))
      .map(m => m.displayName)
      .sort((a, b) => a.localeCompare(b));
    lines.push('');
    lines.push(missing.length
      ? `**Nothing logged today, ${shortDay(today)} (${missing.length}):** ${missing.join(', ')}`
      : `Everyone has logged a send today (${shortDay(today)}). 🎉`);
  }
  lines.push('', '_Only sends posted in this room are counted per player. Travco only reports an overall total._');

  // Discord message limit: trim the player list, never the totals.
  let text = lines.join('\n');
  if (text.length > 2000) text = `${text.slice(0, 1990)}\n…`;
  return text;
}
