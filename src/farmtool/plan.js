// Farm planning rules. Pure functions with no imports from the bot, because
// the farm page loads this same file in the browser.

export const DEFAULT_SETTINGS = {
  interval: 10,     // minutes between two raids on the same farm
  radius: 40,       // how far from a raiding village a new farm may be
  minQuiet: 3,      // days without growth before a village is suggested
  scoutPop: 100,    // from this population on: scout before the first raid
  troops: {},       // "x|y:speed" -> { count, perRaid }
};

// Units by map speed (Romans). Travco's export only gives the speed.
const UNITS = {
  16: { name: 'EL', carry: 0 },
  14: { name: 'EI', carry: 100 },
  10: { name: 'EC', carry: 70 },
  7: { name: 'IMP', carry: 50 },
  6: { name: 'LEG', carry: 50 },
  5: { name: 'PRAE', carry: 20 },
};
export const unitFor = speed => UNITS[speed] ?? { name: `speed ${speed}`, carry: 50 };

export function distance(a, b, size = 401) {
  let dx = Math.abs(a.x - b.x);
  let dy = Math.abs(a.y - b.y);
  dx = Math.min(dx, size - dx);
  dy = Math.min(dy, size - dy);
  return Math.hypot(dx, dy);
}

const DEFENDED_RECHECK_MS = 7 * 86400_000;
const RECENT_MS = 7 * 86400_000;
const keyOf = v => `${v.x}|${v.y}`;
const avg = list => (list.length ? list.reduce((s, n) => s + n, 0) / list.length : 0);
const isScoutRaid = r => !r.capacity;

// Pools of raiding troops: one per village and unit speed seen in the export.
export function troopPools(raids, settings = DEFAULT_SETTINGS) {
  const pools = new Map();
  for (const r of raids) {
    if (isScoutRaid(r)) continue;
    const id = `${r.from.x}|${r.from.y}:${r.speed}`;
    if (!pools.has(id)) pools.set(id, { id, from: r.from, speed: r.speed, unit: unitFor(r.speed).name, capacities: [] });
    pools.get(id).capacities.push(r.capacity);
  }
  return [...pools.values()].map(({ capacities, ...p }) => {
    const sorted = capacities.sort((a, b) => a - b);
    const usual = sorted[Math.floor(sorted.length / 2)];
    const set = settings.troops?.[p.id] ?? {};
    return {
      ...p,
      count: Number.isFinite(set.count) ? set.count : null,
      perRaid: set.perRaid > 0 ? set.perRaid : Math.max(1, Math.round(usual / (unitFor(p.speed).carry || usual))),
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
}

// One entry per farm. Travco lists a raid under every farmlist that holds the
// farm, so raids are counted once by report id. Numbers are from the last 7
// days, or from all raids when a farm has fewer than 3 in that time.
export function summarizeFarms(raids, known = []) {
  const info = new Map(known.map(v => [keyOf(v), v]));
  const farms = new Map();
  for (const r of raids) {
    const k = keyOf(r);
    if (!farms.has(k)) farms.set(k, { key: k, x: r.x, y: r.y, name: r.name, lists: new Map(), reports: new Map() });
    const f = farms.get(k);
    f.lists.set(`${r.list}@${keyOf(r.from)}:${r.speed}`, { list: r.list, from: r.from, speed: r.speed, scout: isScoutRaid(r) });
    f.reports.set(r.reportId, r);
  }
  const newest = raids.reduce((max, r) => Math.max(max, Date.parse(r.time) || 0), 0);
  return [...farms.values()].map(f => {
    const all = [...f.reports.values()].sort((a, b) => (a.time < b.time ? 1 : -1));
    const every = all.filter(r => !isScoutRaid(r));
    const week = every.filter(r => newest - Date.parse(r.time) <= RECENT_MS);
    const raided = week.length >= 3 ? week : every;
    const v = info.get(f.key);
    // A defeat counts until a later raid came home.
    const lost = all.length > 0 && all[0].result === 'DEFEAT';
    return {
      key: f.key, x: f.x, y: f.y, name: f.name, lists: [...f.lists.values()],
      player: v?.player ?? null, alliance: v?.alliance ?? null, population: v?.population ?? null, quiet: v?.quiet ?? null,
      raids: raided.length,
      loot: avg(raided.map(r => r.stolen)),
      stolen: raided.map(r => r.stolen),
      full: raided.filter(r => r.stolen >= r.capacity).length,
      emptyStreak: raided.length >= 3 && raided.slice(0, 3).every(r => r.stolen === 0),
      lost,
      lastRaid: all[0]?.time ?? null,
    };
  });
}

// Which farms to loop every `interval` minutes. Ranked by loot per troop tied
// up: a farm needs a new wave every interval until the first one is home.
export function raidPlan(farms, pools, settings = DEFAULT_SETTINGS) {
  const interval = Math.max(1, Number(settings.interval) || 10);
  const poolBy = new Map(pools.map(p => [p.id, p]));
  const options = [];
  for (const f of farms) {
    if (!f.raids || f.lost || f.emptyStreak || !(f.loot > 0)) continue;
    const seen = new Set();
    for (const l of f.lists) {
      const pool = poolBy.get(`${keyOf(l.from)}:${l.speed}`);
      if (!pool || seen.has(pool.id)) continue;
      seen.add(pool.id);
      const dist = distance(f, l.from);
      const roundTrip = (2 * dist / l.speed) * 60;
      const waves = Math.floor(roundTrip / interval) + 1;
      const troops = waves * pool.perRaid;
      const carry = pool.perRaid * unitFor(pool.speed).carry;
      // Past raids with more troops only count for what this one can carry.
      const loot = avg(f.stolen.map(s => (carry ? Math.min(s, carry) : s)));
      // Infantry and cavalry are compared by what they carry.
      options.push({ farm: f, pool, dist, roundTrip, waves, troops, loot, score: loot / (waves * (carry || 1)) });
    }
  }
  options.sort((a, b) => b.score - a.score || a.dist - b.dist);
  const used = new Map(pools.map(p => [p.id, 0]));
  const taken = new Set();
  const rows = [];
  for (const o of options) {
    if (taken.has(o.farm.key)) continue;
    const spent = used.get(o.pool.id);
    if (o.pool.count != null && spent + o.troops > o.pool.count) continue;
    used.set(o.pool.id, spent + o.troops);
    taken.add(o.farm.key);
    rows.push({ ...o, total: spent + o.troops, shared: new Set(o.farm.lists.filter(l => !l.scout).map(l => keyOf(l.from))).size > 1 });
  }
  return { rows, used: Object.fromEntries(used), perHour: rows.reduce((s, r) => s + r.loot * 60 / interval, 0) };
}

const SIZES = [50, 100, 200, 400, Infinity];
const sizeOf = pop => SIZES.findIndex(max => pop < max);

// What raids on farms of the same size brought back so far.
export function lootBySize(farms) {
  const buckets = SIZES.map(() => []);
  for (const f of farms) if (f.population != null && f.raids) buckets[sizeOf(f.population)].push(f.loot);
  return buckets.map(b => (b.length >= 3 ? avg(b) : null));
}
export const expectedLoot = (pop, table) => table[sizeOf(pop)] ?? null;

// Villages that are in no farmlist yet, split into "add" and "scout first".
export function suggestions({ candidates, farms, pools, marks = {}, settings = DEFAULT_SETTINGS, now = Date.now() }) {
  const table = lootBySize(farms);
  const inLists = new Set(farms.map(f => f.key));
  const homes = [...new Map(pools.map(p => [keyOf(p.from), p.from])).values()];
  const add = [];
  const scout = [];
  const hidden = [];
  for (const c of candidates) {
    const key = keyOf(c);
    if (inLists.has(key)) continue;
    const home = homes.map(h => ({ ...h, dist: distance(h, c) })).sort((a, b) => a.dist - b.dist)[0];
    if (!home || home.dist > settings.radius || c.quiet < settings.minQuiet) continue;
    const loot = expectedLoot(c.population, table);
    const mark = marks[key];
    const row = { ...c, key, home, dist: home.dist, loot, mark: mark?.status ?? null, score: (loot ?? 0) / Math.max(1, home.dist) };
    if (mark && ['added', 'skip'].includes(mark.status)) { hidden.push(row); continue; }
    if (mark?.status === 'defended' && now - mark.at < DEFENDED_RECHECK_MS) { hidden.push(row); continue; }
    if (mark?.status === 'clean') { add.push({ ...row, why: 'You scouted it: no troops' }); continue; }
    if (mark?.status === 'defended') scout.push({ ...row, why: 'Had troops a week ago, look again' });
    else if (c.population >= settings.scoutPop) scout.push({ ...row, why: `${c.population} pop, big enough to hide troops` });
    else if (c.quiet < 5) scout.push({ ...row, why: `Quiet for only ${c.quiet} days` });
    else add.push({ ...row, why: `Small, quiet for ${c.quiet >= 7 ? '7+' : c.quiet} days` });
  }
  const order = (a, b) => b.score - a.score || a.dist - b.dist;
  return { add: add.sort(order), scout: scout.sort(order), hidden };
}

// Farms already in the lists that need a change.
export function listFixes(farms) {
  const out = [];
  for (const f of farms) {
    if (f.lost) out.push({ ...f, fix: 'scout', why: 'Your last troops there died: scout before raiding again' });
    else if (f.quiet != null && f.quiet < 2) out.push({ ...f, fix: 'active', why: 'The village is growing again, the player may be back' });
    else if (f.emptyStreak) out.push({ ...f, fix: 'drop', why: 'Last 3 raids came back empty: raid less often or drop it' });
    else if (f.raids >= 3 && f.full / f.raids >= 0.5) out.push({ ...f, fix: 'more', why: `${f.full} of ${f.raids} raids came back full: send more troops` });
  }
  const rank = { scout: 0, active: 1, more: 2, drop: 3 };
  return out.sort((a, b) => rank[a.fix] - rank[b.fix] || b.loot - a.loot);
}

export function buildView(snapshot, settings, marks, now = Date.now()) {
  const farms = summarizeFarms(snapshot.raids, snapshot.known);
  const pools = troopPools(snapshot.raids, settings);
  return {
    farms, pools,
    plan: raidPlan(farms, pools, settings),
    ...suggestions({ candidates: snapshot.candidates, farms, pools, marks, settings, now }),
    fixes: listFixes(farms),
  };
}
