// Who can land defence in time: wrap-aware map distance, tribe def speeds.

// Fields per hour at x1 of each tribe's main def units (Smithy doesn't
// change speed). Tournament Square and artefacts only make troops faster,
// so these ETAs are the slow end.
export const DEF_SPEEDS = {
  1: { inf: 5, cav: 14, infName: 'Praetorian', cavName: 'Equites Imperatoris' }, // Romans
  2: { inf: 7, cav: 10, infName: 'Spearman', cavName: 'Paladin' },               // Teutons
  3: { inf: 7, cav: 16, infName: 'Phalanx', cavName: 'Druidrider' },             // Gauls
  6: { inf: 6, cav: 15, infName: 'Ash Warden', cavName: 'Anhur Guard' },         // Egyptians
  7: { inf: 6, cav: 15, infName: 'Mercenary', cavName: 'Marksman' },             // Huns
  8: { inf: 8, cav: 16, infName: 'Shieldsman', cavName: 'Elpida Rider' },        // Spartans
  9: { inf: 7, cav: 12, infName: 'Shield Maiden', cavName: 'Huskarl Rider' },    // Vikings
};
const FALLBACK = { inf: 6, cav: 14, infName: 'infantry', cavName: 'cavalry' };

export function speedsFor(tid, serverSpeed = 1) {
  const s = DEF_SPEEDS[tid] ?? FALLBACK;
  return { ...s, inf: s.inf * serverSpeed, cav: s.cav * serverSpeed };
}

// Map is a 401x401 torus (-200..200).
export function mapDistance(a, b, size = 401) {
  let dx = Math.abs(a.x - b.x);
  let dy = Math.abs(a.y - b.y);
  dx = Math.min(dx, size - dx);
  dy = Math.min(dy, size - dy);
  return Math.sqrt(dx * dx + dy * dy);
}

export const travelSec = (distance, speed) => Math.round((distance / speed) * 3600);

// With a Tournament Square, the part of the trip beyond `threshold` fields is
// faster: tsPct 100 = none, 120 = level 1 ... (+20% per level, from Travco).
export function travelSecTs(distance, speed, tsPct = 100, threshold = 20) {
  const pct = Number(tsPct) > 100 ? Number(tsPct) : 100;
  if (pct === 100 || distance <= threshold) return travelSec(distance, speed);
  return Math.round(((threshold / speed) + ((distance - threshold) / (speed * pct / 100))) * 3600);
}

// villages: [{ uid, player, tid, x, y, village }] of the alliance.
// tsByCoord: Map "x|y" -> Tournament Square speed % (from Travco).
// Returns one row per player (the village whose infantry lands first; cavalry
// time is that player's fastest village too), sorted by infantry time.
export function computeReach({ target, villages, impactAt = null, now = Math.floor(Date.now() / 1000), serverSpeed = 1, excludeUids = [], tsByCoord = null, tsThreshold = 20 }) {
  const exclude = new Set(excludeUids);
  const best = new Map();
  for (const v of villages) {
    if (exclude.has(v.uid)) continue;
    if (v.x === target.x && v.y === target.y) continue;
    const distance = mapDistance(v, target);
    const sp = speedsFor(v.tid, serverSpeed);
    const ts = tsByCoord?.get(`${v.x}|${v.y}`) ?? 100;
    const infSec = travelSecTs(distance, sp.inf, ts, tsThreshold);
    const cavSec = travelSecTs(distance, sp.cav, ts, tsThreshold);
    const cur = best.get(v.uid);
    if (!cur) { best.set(v.uid, { ...v, distance, infSec, cavSec, ts, sp }); continue; }
    if (infSec < cur.infSec || (infSec === cur.infSec && distance < cur.distance)) {
      best.set(v.uid, { ...v, distance, infSec, cavSec: Math.min(cavSec, cur.cavSec), ts, sp });
    } else if (cavSec < cur.cavSec) cur.cavSec = cavSec;
  }
  const left = impactAt == null ? null : impactAt - now;
  return [...best.values()].map(v => ({
    uid: v.uid, player: v.player, tid: v.tid, from: { x: v.x, y: v.y, village: v.village },
    distance: v.distance, infSec: v.infSec, cavSec: v.cavSec, infName: v.sp.infName, cavName: v.sp.cavName,
    tsPct: v.ts,
    landsInf: left == null ? null : v.infSec <= left,
    landsCav: left == null ? null : v.cavSec <= left,
  })).sort((a, b) => a.infSec - b.infSec || a.distance - b.distance || a.player.localeCompare(b.player));
}

export function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h${String(m).padStart(2, '0')}` : `${m}m`;
}
