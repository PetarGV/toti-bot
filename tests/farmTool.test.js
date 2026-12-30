import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setupTestDb } from './helpers/testDb.js';
import { exec, prepare } from '../src/db/client.js';
import { parseRaidExport, parseInactiveRows, readTravcoFarms } from '../src/farmtool/travco.js';
import { summarizeFarms, troopPools, raidPlan, suggestions, listFixes, DEFAULT_SETTINGS } from '../src/farmtool/plan.js';
import { saveSettings, getSettings, saveMark, getMarks, pageKey, isPageKey, saveSnapshot } from '../src/farmtool/store.js';
import { withAlliances, digest } from '../src/farmtool/sync.js';
import { handleFarmRequest } from '../src/farmtool/web.js';
import { handleFarmsCommand } from '../src/handlers/farms.js';

const HEAD = 'travian_farmlist_id,farmlist_name,farmlist_village_name,farmlist_village_x,farmlist_village_y,target_name,target_fid,target_x,target_y,unit_speed,is_inactive,carry_capacity,raid_capacity,stolen,res_lost,raid_time,raid_report_id,result,created_at';
const csvRow = (list, home, target, speed, cap, stolen, hour, id, result = 'WIN') =>
  `1,${list},${home[0]},${home[1]},${home[2]},${target[0]},9,${target[1]},${target[2]},${speed},False,${cap},${cap},${stolen},0,2026-12-30 ${String(hour).padStart(2, '0')}:00:00+00:00,${id},${result},2026-12-30 12:00:00.123+00:00`;
const HOME = ['Home', 0, 0];
const SECOND = ['Second', 20, 0];

const villageRow = ({ name, x, y, pop, player = 'Someone', playerPop = pop, quiet = '7+ d' }) => `<tr id="r" role="row" data-game-url="https://game.example/karte.php?d=1" data-quick-scouting-url="https://game.example/building?id=16&amp;x=${x}&amp;y=${y}" data-row="true"><td role="cell" data-column-role="select"><input></td><td data-column="distance"><span>9.8</span></td><td data-column="village"><span><a href="https://game.example/karte.php?d=1"><span>${name}</span> <span>(${x}|${y})</span></a><span>Pop. ${pop}</span></span></td><td data-column="population"><span>${pop}</span></td><td data-column="account"><img alt="Gauls"><a href="#"><span>${player}</span></a><span>353 · 2 vill.</span></td><td data-column="account_population"><span>${playerPop}</span></td><td data-column="account_village_count"><span>2</span></td><td data-column="quiet_days"><span>${quiet}</span></td></tr>`;
const searchPage = rows => `<div id="inactive-villages"><table><tbody>${rows.join('')}</tbody></table></div>`;

const raidsOf = rows => parseRaidExport([HEAD, ...rows].join('\r\n') + '\r\n');

test('raid export and inactive rows are read', () => {
  const [r] = raidsOf([csvRow('L', HOME, ['Far, away'.replace(',', ''), -5, 3], 14, 100, 42, 5, 'a')]);
  assert.deepEqual([r.x, r.y, r.stolen, r.capacity, r.from.name, r.speed], [-5, 3, 42, 100, 'Home', 14]);
  assert.throws(() => parseRaidExport('a,b\n1,2\n'), /no column/);
  const [v] = parseInactiveRows(searchPage([villageRow({ name: 'Bob&#x27;s (new) &amp; co', x: -12, y: 7, pop: '1 046' })]));
  assert.deepEqual([v.name, v.x, v.y, v.population, v.player, v.quiet], ["Bob's (new) & co", -12, 7, 1046, 'Someone', 7]);
  assert.equal(v.scoutUrl, 'https://game.example/building?id=16&x=-12&y=7');
});

test('a raid listed under two farmlists counts once', () => {
  const [f] = summarizeFarms(raidsOf([
    csvRow('A', HOME, ['F', 5, 0], 14, 100, 80, 5, 'same'), csvRow('B', SECOND, ['F', 5, 0], 14, 100, 80, 5, 'same'),
    csvRow('A', HOME, ['F', 5, 0], 14, 100, 40, 6, 'x'),
  ]));
  assert.equal(f.raids, 2);
  assert.equal(f.loot, 60);
  assert.equal(f.lists.length, 2);
});

test('raid plan ranks by loot per troop, respects troop counts, uses each farm once', () => {
  const raids = raidsOf([
    csvRow('A', HOME, ['Near', 7, 0], 14, 100, 60, 5, '1'),       // 60 min round trip: 7 waves
    csvRow('A', HOME, ['Far', 70, 0], 14, 100, 100, 5, '2'),      // 600 min: 61 waves
    csvRow('A', HOME, ['Shared', 14, 0], 14, 100, 50, 5, '3'),    // 120 min from Home, about 51 from Second
    csvRow('B', SECOND, ['Shared', 14, 0], 14, 100, 50, 6, '4'),
    csvRow('C', HOME, ['Foot', 7, 0.0], 7, 100, 10, 5, '5'),
  ]);
  const settings = { ...DEFAULT_SETTINGS, troops: { '0|0:14': { count: 20 } } };
  const pools = troopPools(raids, settings);
  assert.equal(pools.find(p => p.speed === 7).perRaid, 2); // 100 carry = 2 Imperians
  assert.equal(pools.find(p => p.speed === 14).perRaid, 1);
  const { rows } = raidPlan(summarizeFarms(raids), pools, settings);
  const by = Object.fromEntries(rows.map(r => [`${r.farm.x}|${r.farm.y}`, r]));
  assert.equal(by['14|0'].pool.from.name, 'Second');
  assert.equal(by['14|0'].shared, true);
  assert.equal(by['7|0'].troops, 7);
  assert.equal(by['70|0'], undefined); // 61 troops don't fit in 20
});

test('loot uses the last 7 days and only what the planned raid can carry', () => {
  const old = csvRow('A', HOME, ['F', 5, 0], 14, 100, 0, 5, 'old').replace('2026-12-30 05', '2026-12-18 05');
  const raids = raidsOf([old, csvRow('A', HOME, ['F', 5, 0], 14, 1000, 900, 5, '1'), csvRow('A', HOME, ['F', 5, 0], 14, 100, 10, 6, '2'), csvRow('A', HOME, ['F', 5, 0], 14, 100, 10, 7, '3')]);
  const farms = summarizeFarms(raids);
  assert.equal(farms[0].raids, 3);
  const { rows } = raidPlan(farms, troopPools(raids));
  assert.equal(rows[0].loot, 40); // (100 + 10 + 10) / 3
});

test('suggestions: small and quiet to add, big or recently active to scout, marks move them', () => {
  const raids = raidsOf([csvRow('A', HOME, ['Mine', 1, 0], 14, 100, 60, 5, '1')]);
  const farms = summarizeFarms(raids);
  const c = (x, population, quiet = 7) => ({ x, y: 0, name: `v${x}`, population, quiet });
  const run = (marks, now = 1000) => {
    const s = suggestions({ candidates: [c(1, 50), c(5, 50), c(6, 150), c(7, 50, 3), c(55, 50)], farms, pools: troopPools(raids), marks, now });
    return [s.add, s.scout, s.hidden].map(l => l.map(v => v.x).sort());
  };
  assert.deepEqual(run({}), [[5], [6, 7], []]); // 1 is in a list, 55 is too far
  assert.deepEqual(run({ '6|0': { status: 'clean', at: 0 }, '5|0': { status: 'added', at: 0 }, '7|0': { status: 'defended', at: 0 } }), [[6], [], [5, 7]]);
  assert.deepEqual(run({ '7|0': { status: 'defended', at: 0 } }, 8 * 86400_000)[1], [6, 7]);
});

test('list fixes: losses, active players, full and empty raids', () => {
  const many = (t, loots, id) => loots.map((s, i) => csvRow('A', HOME, t, 14, 100, s, 5 + i, `${id}${i}`));
  const raids = raidsOf([
    csvRow('A', HOME, ['Lost', 1, 0], 14, 100, 0, 9, 'l', 'DEFEAT'),
    csvRow('A', HOME, ['Recovered', 2, 0], 14, 100, 0, 5, 'r1', 'DEFEAT'), csvRow('A', HOME, ['Recovered', 2, 0], 14, 100, 20, 9, 'r2'),
    ...many(['Full', 3, 0], [100, 100, 10], 'f'), ...many(['Empty', 4, 0], [50, 0, 0, 0], 'e'), ...many(['Back', 5, 0], [10, 20], 'b'),
  ]);
  const farms = summarizeFarms(raids, [{ x: 5, y: 0, quiet: 0, population: 90, player: 'P' }]);
  assert.deepEqual(listFixes(farms).map(f => [f.name, f.fix]), [['Lost', 'scout'], ['Back', 'active'], ['Full', 'more'], ['Empty', 'drop']]);
});

test('Travco is read from every raiding village, page by page', async () => {
  const urls = [];
  const full = Array.from({ length: 100 }, (_, i) => villageRow({ name: `n${i}`, x: i, y: 1, pop: 10 }));
  const get = async path => {
    urls.push(path);
    if (path.includes('/export/raids/')) return { status: 200, text: async () => [HEAD, csvRow('A', HOME, ['F', 5, 0], 14, 100, 1, 5, '1'), csvRow('B', SECOND, ['G', 6, 0], 14, 100, 1, 5, '2')].join('\n') };
    if (path.includes('in_farmlist') && !path.includes('not_in')) return { status: 200, text: async () => searchPage([villageRow({ name: 'F', x: 5, y: 0, pop: 70 })]) };
    return { status: 200, text: async () => searchPage(path.endsWith('page=1') ? full : [villageRow({ name: 'last', x: -3, y: 3, pop: 9 })]) };
  };
  const data = await readTravcoFarms(get, 'my-list');
  assert.equal(data.candidates.length, 101);
  assert.equal(data.known[0].population, 70);
  assert.equal(urls.length, 1 + 2 * (2 + 1));
  await assert.rejects(readTravcoFarms(async p => (p.includes('export') ? get(p) : { status: 302, text: async () => '' }), 'my-list'), /HTTP 302/);
});

test('allies are left out and the daily message lists only new farms', async () => {
  await setupTestDb();
  exec('DELETE FROM x_world');
  const ins = prepare('INSERT INTO x_world (id, x, y, tid, vid, village, uid, player, aid, alliance, population) VALUES (?, ?, ?, 1, ?, ?, ?, ?, 0, ?, ?)');
  ins.run(1, 5, 0, 1, 'v', 5, 'Ally', 'AXE', 50);
  ins.run(2, 6, 0, 2, 'v', 6, 'Other', 'BAD', 50);
  const c = x => ({ x, y: 0, name: 'a_b', population: 50, quiet: 7 });
  const data = withAlliances({ raids: raidsOf([csvRow('A', HOME, ['Mine', 1, 0], 14, 100, 60, 5, '1')]), candidates: [c(5), c(6), c(7)], known: [] }, ['axe']);
  assert.deepEqual(data.candidates.map(v => [v.x, v.alliance]), [[6, 'BAD'], [7, null]]);
  const now = Date.parse('2026-12-30T13:00:00Z');
  const d = digest(data, { announced: new Set(['6|0']), url: 'https://x.example/f/', now });
  assert.match(d.text, /New farms to add: 1/);
  assert.match(d.text, /\(7\|0\) a\\_b/);
  assert.doesNotMatch(d.text, /\(6\|0\)|upload/);
  assert.deepEqual(d.keys.sort(), ['6|0', '7|0']);
  assert.match(digest(data, { url: 'u', now: now + 3 * 86400_000 }).text, /last farmlist upload/);
});

test('settings and marks are cleaned before saving', async () => {
  await setupTestDb();
  saveSettings({ interval: '15', radius: 999, troops: { '0|0:14': { count: '300', perRaid: 0 }, '<x>': { count: 1 } } });
  assert.deepEqual(getSettings(), { ...DEFAULT_SETTINGS, interval: 15, radius: 60, troops: { '0|0:14': { count: 300 } } });
  saveMark('1|-2', 'added', 5);
  assert.deepEqual(getMarks(), { '1|-2': { status: 'added', at: 5 } });
  assert.throws(() => saveMark('1|2', 'boom'));
  saveMark('1|-2', null);
  assert.deepEqual(getMarks(), {});
});

test('the page opens only with the right key, and a new link stops the old one', async () => {
  await setupTestDb();
  saveSnapshot({ raids: [], candidates: [], known: [], fetchedAt: 1 });
  const server = createServer(async (req, res) => { if (!await handleFarmRequest(req, res)) { res.writeHead(418); res.end(); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const key = pageKey();
    const ok = await fetch(`${base}/farms/${key}`);
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /page\.js/);
    assert.equal((await fetch(`${base}/farms/${key}/plan.js`)).status, 200);
    assert.equal((await fetch(`${base}/farms/${'0'.repeat(48)}/data`)).status, 404);
    assert.equal((await fetch(`${base}/farms/${key}/store.js`)).status, 404);
    assert.equal((await fetch(`${base}/health`)).status, 418);
    const post = await fetch(`${base}/farms/${key}/mark`, { method: 'POST', body: '{"key":"3|4","status":"skip"}' });
    assert.equal((await post.json())['3|4'].status, 'skip');
    assert.equal((await (await fetch(`${base}/farms/${key}/data`)).json()).marks['3|4'].status, 'skip');
    pageKey({ renew: true });
    assert.equal(isPageKey(key), false);
    assert.equal((await fetch(`${base}/farms/${key}/data`)).status, 404);
  } finally { server.close(); }
});

test('/farms without coordinates gives the link only to the owner', async () => {
  await setupTestDb();
  Object.assign(process.env, { TRAVCO_USERNAME: 'u', TRAVCO_PASSWORD: 'p', TRAVCO_FARMLIST: 'l', PUBLIC_URL: 'https://bot.example' });
  const ask = async (userId, options = {}) => {
    let said;
    await handleFarmsCommand({ user: { id: userId }, guild: { ownerId: 'owner' }, reply: m => { said = m; }, options: { getInteger: n => options[n] ?? null, getBoolean: () => null } });
    assert.equal(said.ephemeral, true);
    return said.content;
  };
  assert.match(await ask('owner'), new RegExp(`https://bot\\.example/farms/${pageKey()}/`));
  assert.doesNotMatch(await ask('member'), /bot\.example/);
  assert.match(await ask('member', { x: 1 }), /both x and y/);
});
