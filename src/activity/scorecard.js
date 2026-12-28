// Weekly activity scorecard: growth ranking, no-growth streaks, push/def
// contribution, and a 🟢🟡🔴 status per player. Pure logic, no Discord.

export const STATUS = { green: '🟢', yellow: '🟡', red: '🔴' };

// Consecutive most-recent daily snapshots with no population growth.
// series: [{ day, population }] ascending by day.
export function noGrowthStreak(series = []) {
  let days = 0;
  for (let i = series.length - 1; i > 0; i--) {
    if (Number(series[i].population) > Number(series[i - 1].population)) break;
    days++;
  }
  return days;
}

function median(values) {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// players:      [{ uid, player, population }] current alliance members
// basePop:      Map(uid -> population a week ago); missing = new this week
// seriesByUid:  Map(uid -> [{ day, population }]) recent daily snapshots
// pushByUid / defByUid: Map(uid -> amount this week)
// prevStatus:   Map(uid -> 'green'|'yellow'|'red') from last week's scorecard
export function buildScorecard({
  players, basePop = new Map(), seriesByUid = new Map(), pushByUid = new Map(), defByUid = new Map(),
  prevStatus = new Map(), stallDays = 3,
}) {
  const rows = players.map(p => {
    const before = basePop.get(p.uid);
    const delta = before == null ? null : Number(p.population) - Number(before);
    const pct = before ? (delta / before) * 100 : null;
    return {
      uid: p.uid,
      player: p.player,
      population: Number(p.population),
      delta,
      pct,
      streak: noGrowthStreak(seriesByUid.get(p.uid)),
      push: pushByUid.get(p.uid) ?? 0,
      def: defByUid.get(p.uid) ?? 0,
    };
  });

  const growthMedian = median(rows.filter(r => r.delta != null).map(r => r.delta));
  for (const r of rows) {
    const helped = r.push > 0 || r.def > 0;
    const stalled = r.streak >= stallDays;
    const shrank = r.delta != null && r.delta < 0;
    const slow = r.delta != null && growthMedian > 0 && r.delta < growthMedian * 0.25;
    const reasons = [];
    if (stalled) reasons.push(`no growth ${r.streak}d`);
    if (shrank) reasons.push('population dropped');
    if (slow && !stalled && !shrank) reasons.push('slow growth');
    if (!helped) reasons.push('no push/def');
    if ((stalled || shrank) && !helped) r.status = 'red';
    else if (stalled || shrank || (slow && !helped)) r.status = 'yellow';
    else r.status = 'green';
    r.reasons = r.status === 'green' ? [] : reasons;
    r.redTwice = r.status === 'red' && prevStatus.get(r.uid) === 'red';
  }

  rows.sort((a, b) => (b.delta ?? -Infinity) - (a.delta ?? -Infinity) || a.player.localeCompare(b.player));
  rows.forEach((r, i) => { r.rank = i + 1; });
  return { rows, growthMedian };
}

const fmt = n => Number(n).toLocaleString('en-US');
const short = n => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}m`
  : n >= 1_000 ? `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k` : String(n));

export function formatScorecardLine(r) {
  const growth = r.delta == null ? 'new this week'
    : `${r.delta >= 0 ? '+' : ''}${fmt(r.delta)} pop${r.pct != null ? ` (${r.pct >= 0 ? '+' : ''}${r.pct.toFixed(1)}%)` : ''}`;
  const parts = [growth];
  if (r.push) parts.push(`push ${short(r.push)}`);
  if (r.def) parts.push(`def ${short(r.def)}`);
  if (r.streak >= 1) parts.push(`⏸ ${r.streak}d no growth`);
  return `${STATUS[r.status]} ${r.rank}. **${r.player}** · ${parts.join(' · ')}`;
}

export function formatActivityReport({ allianceTag, dateLabel, scorecard, baseDay, stallDays = 3, historyDays = 0 }) {
  const { rows } = scorecard;
  const count = s => rows.filter(r => r.status === s).length;
  const lines = [
    `# 📊 ${allianceTag} activity scorecard · ${dateLabel}`,
    `${STATUS.green} ${count('green')} · ${STATUS.yellow} ${count('yellow')} · ${STATUS.red} ${count('red')} · ranked by population growth${baseDay ? ` since ${baseDay}` : ''}, best to worst.`,
    `-# 🔴 = no growth for ${stallDays}+ days (or population dropped) and no push/def this week. 🟡 = stalled but helping, or slow growth and not helping. Push = "sent" posts in the push rooms (Travco's posts don't say who sent resources, so sends logged only on Travco are missing); def = Travco def sent (def calls + static def).`,
  ];
  if (!baseDay) lines.push(`-# Only ${historyDays} day(s) of map snapshots so far, so weekly growth isn't available yet.`);

  const redTwice = rows.filter(r => r.redTwice);
  const warn = rows.filter(r => r.status === 'red' && !r.redTwice);
  lines.push('', `## 🚨 Red two weeks in a row (leaders: act)`);
  lines.push(redTwice.length ? redTwice.map(r => `• **${r.player}** · ${r.reasons.join(', ')}`).join('\n') : '• none ✅');
  lines.push('', `## ⚠️ Warn this week`);
  lines.push(warn.length ? warn.map(r => `• **${r.player}** · ${r.reasons.join(', ')}`).join('\n') : '• none ✅');
  lines.push('', '## Ranking');
  lines.push(...rows.map(formatScorecardLine));
  lines.push('', '-# Travco troop-update freshness isn\'t included: Travco needs a login the bot doesn\'t have.');
  return lines.join('\n');
}
