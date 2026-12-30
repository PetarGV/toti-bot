// Reads the raid export and the inactive search of one Travco farmlist page.
import { parseCsv } from '../travco/sync.js';

const COLUMNS = ['farmlist_name', 'farmlist_village_name', 'farmlist_village_x', 'farmlist_village_y', 'target_name', 'target_x', 'target_y', 'unit_speed', 'raid_capacity', 'stolen', 'raid_time', 'raid_report_id', 'result', 'created_at'];

export function parseRaidExport(text) {
  const [head, ...rows] = parseCsv(text);
  if (!head) return [];
  const at = Object.fromEntries(COLUMNS.map(c => [c, head.findIndex(h => h.trim() === c)]));
  const missing = COLUMNS.filter(c => at[c] < 0);
  if (missing.length) throw new Error(`Travco raid export has no column ${missing.join(', ')}`);
  return rows.map(r => ({
    list: r[at.farmlist_name],
    from: { name: r[at.farmlist_village_name], x: Number(r[at.farmlist_village_x]), y: Number(r[at.farmlist_village_y]) },
    name: r[at.target_name],
    x: Number(r[at.target_x]),
    y: Number(r[at.target_y]),
    speed: Number(r[at.unit_speed]),
    capacity: Number(r[at.raid_capacity]) || 0,
    stolen: Number(r[at.stolen]) || 0,
    time: r[at.raid_time],
    reportId: r[at.raid_report_id],
    result: r[at.result],
    uploadedAt: r[at.created_at],
  })).filter(r => Number.isFinite(r.x) && Number.isFinite(r.y) && r.speed > 0);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = s => s
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&(\w+);/g, (m, n) => ENTITIES[n] ?? m);
const textOf = html => decode(html.replace(/<[^>]*>/g, ' ')).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\u2212/g, '-').replace(/\s+/g, ' ').trim();
const numberOf = s => Number(String(s ?? '').replace(/\D/g, ''));

// Rows of the inactive search table.
export function parseInactiveRows(html) {
  const out = [];
  for (const [, attrs, body] of html.matchAll(/<tr\b([^>]*\bdata-row="true"[^>]*)>([\s\S]*?)<\/tr>/g)) {
    const cells = {};
    for (const [, cellAttrs, cell] of body.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/g)) {
      const name = cellAttrs.match(/data-column="([^"]+)"/)?.[1];
      if (name) cells[name] = cell;
    }
    const village = textOf(cells.village ?? '');
    const m = village.match(/^(.*?)\s*\((-?\d+)\s*\|\s*(-?\d+)\)/);
    if (!m) continue;
    const scoutUrl = attrs.match(/data-quick-scouting-url="([^"]+)"/)?.[1];
    out.push({
      name: m[1], x: Number(m[2]), y: Number(m[3]),
      capital: /capital/i.test(village),
      population: numberOf(textOf(cells.population ?? '')),
      player: textOf((cells.account ?? '').match(/<a\b[^>]*>([\s\S]*?)<\/a>/)?.[1] ?? ''),
      playerPop: numberOf(textOf(cells.account_population ?? '')),
      villages: numberOf(textOf(cells.account_village_count ?? '')),
      quiet: numberOf(textOf(cells.quiet_days ?? '')),
      scoutUrl: scoutUrl ? decode(scoutUrl) : null,
    });
  }
  return out;
}

export const inactivePath = (slug, { x, y, distance, shown, days, growth, page }) =>
  `/en/inactive-search/membership/${encodeURIComponent(slug)}/?${new URLSearchParams({ x, y, inactive_days: days, max_population_increase: growth, distance_max: distance, shown, page_size: 100, sort: 'distance', page })}`;

async function readOk(res, what) {
  if (res.status !== 200) throw new Error(`Travco ${what} failed (HTTP ${res.status})`);
  return res.text();
}

// All pages of one search. Travco repeats the last page past the end.
async function search(get, slug, query, maxPages = 12) {
  const found = new Map();
  for (let page = 1; page <= maxPages; page++) {
    const html = await readOk(await get(inactivePath(slug, { ...query, page })), 'inactive search');
    if (!html.includes('inactive-villages')) throw new Error('Travco inactive search page looks different than expected');
    const rows = parseInactiveRows(html);
    const before = found.size;
    for (const r of rows) found.set(`${r.x}|${r.y}`, r);
    if (rows.length < 100 || found.size === before) break;
  }
  return found;
}

export const SEARCH_RADIUS = 60;

export async function readTravcoFarms(get, slug) {
  const raids = parseRaidExport(await readOk(await get(`/en/farmlist/${encodeURIComponent(slug)}/export/raids/`), 'raid export'));
  const homes = [...new Map(raids.map(r => [`${r.from.x}|${r.from.y}`, r.from])).values()];
  const candidates = new Map();
  const known = new Map();
  for (const h of homes) {
    const at = { x: h.x, y: h.y, distance: SEARCH_RADIUS };
    for (const [k, v] of await search(get, slug, { ...at, shown: 'not_in_farmlist', days: 3, growth: 0 })) candidates.set(k, v);
    // Every farm in the lists with its growth, to see who is active again.
    for (const [k, v] of await search(get, slug, { ...at, shown: 'in_farmlist', days: 1, growth: 99999 })) known.set(k, v);
  }
  return { raids, candidates: [...candidates.values()], known: [...known.values()] };
}
