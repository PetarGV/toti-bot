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

// villages: [{ uid, player, tid, x, y, village }] of the alliance.
// Returns one row per player (closest village), sorted by distance.
export function computeReach({ target, villages, impactAt = null, now = Math.floor(Date.now() / 1000), serverSpeed = 1, excludeUids = [] }) {
  const exclude = new Set(excludeUids);
  const best = new Map();
  for (const v of villages) {
    if (exclude.has(v.uid)) continue;
    if (v.x === target.x && v.y === target.y) continue;
    const distance = mapDistance(v, target);
    const cur = best.get(v.uid);
    if (!cur || distance < cur.distance) best.set(v.uid, { ...v, distance });
  }
  const left = impactAt == null ? null : impactAt - now;
  return [...best.values()].map(v => {
    const sp = speedsFor(v.tid, serverSpeed);
    const infSec = travelSec(v.distance, sp.inf);
    const cavSec = travelSec(v.distance, sp.cav);
    return {
      uid: v.uid, player: v.player, tid: v.tid, from: { x: v.x, y: v.y, village: v.village },
      distance: v.distance, infSec, cavSec, infName: sp.infName, cavName: sp.cavName,
      landsInf: left == null ? null : infSec <= left,
      landsCav: left == null ? null : cavSec <= left,
    };
  }).sort((a, b) => a.distance - b.distance || a.player.localeCompare(b.player));
}

export function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h${String(m).padStart(2, '0')}` : `${m}m`;
}
