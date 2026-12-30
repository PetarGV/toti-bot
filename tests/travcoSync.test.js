import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, parseVillageExport, saveTravcoVillages, tsByCoord, downloadVillageExport } from '../src/travco/sync.js';
import { computeReach, travelSecTs, travelSec } from '../src/defhelper/reach.js';
import { setupTestDb } from './helpers/testDb.js';

const CSV = 'travian_account,alliance_name,village_name,population,x,y,ts_percentage,troop_count1,is_important,is_offensive,last_updated\r\n'
  + 'Twix,AXE,"Home, sweet",500,15,41,300,0,False,False,2026-12-15\r\n'
  + 'Bente,AXE,Ny landsby,528,77,9,100,0,False,False,\r\n';

test('parseCsv handles quotes and commas', () => {
  assert.deepEqual(parseCsv('a,"b, c","d ""e"""\n1,2,3\n'), [['a', 'b, c', 'd "e"'], ['1', '2', '3']]);
});

test('parseVillageExport reads Travco TS percentages', () => {
  const v = parseVillageExport(CSV);
  assert.equal(v.length, 2);
  assert.deepEqual(v[0], { account: 'Twix', alliance: 'AXE', village: 'Home, sweet', x: 15, y: 41, tsPct: 300, lastUpdated: '2026-12-15' });
  assert.equal(v[1].tsPct, 100);
  assert.throws(() => parseVillageExport('foo,bar\n1,2\n'));
});

test('TS speeds up only the part beyond 20 fields', () => {
  assert.equal(travelSecTs(10, 5, 300), travelSec(10, 5));
  // 40 fields at 5/h: 20 fields = 4h, then 20 fields at 15/h = 1h20 -> 5h20
  assert.equal(travelSecTs(40, 5, 300), 5 * 3600 + 20 * 60);
  assert.equal(travelSecTs(40, 5, 100), 8 * 3600);
});

test('computeReach picks the fastest village with TS', () => {
  const villages = [
    { uid: 1, player: 'A', tid: 1, x: 30, y: 0, village: 'near' },  // 30 fields, no TS: 6h
    { uid: 1, player: 'A', tid: 1, x: 60, y: 0, village: 'ts' },    // 60 fields, TS 500%: 4h + 40/25 = 5h36
    { uid: 2, player: 'B', tid: 1, x: 25, y: 0, village: 'b' },     // 25 fields: 5h
  ];
  const ts = new Map([['60|0', 500]]);
  const now = 0;
  const r = computeReach({ target: { x: 0, y: 0 }, villages, impactAt: 5.5 * 3600, now, tsByCoord: ts });
  assert.deepEqual(r.map(x => [x.player, x.from.village]), [['B', 'b'], ['A', 'ts']]);
  assert.equal(r[1].infSec, 4 * 3600 + 96 * 60);
  assert.equal(r[1].tsPct, 500);
  assert.equal(r[1].landsInf, false);
  const noTs = computeReach({ target: { x: 0, y: 0 }, villages, impactAt: 5.5 * 3600, now });
  assert.equal(noTs.find(x => x.player === 'A').from.village, 'near');
});

test('stored villages give the TS map', async () => {
  await setupTestDb();
  saveTravcoVillages(parseVillageExport(CSV), 1000);
  assert.deepEqual([...tsByCoord()], [['15|41', 300]]);
});

test('downloadVillageExport logs in with CSRF and reads the CSV', async () => {
  const calls = [];
  const res = (status, body, headers = {}) => ({
    status, text: async () => body,
    headers: { get: k => headers[k.toLowerCase()] ?? null, getSetCookie: () => headers['set-cookie'] ?? [] },
  });
  const fakeFetch = async (url, opts = {}) => {
    calls.push([url, opts.method ?? 'GET', opts.headers?.Cookie ?? '']);
    if (url.endsWith('/en/account/login/') && !opts.method) return res(200, '<form action="/en/language/"><input type="hidden" name="csrfmiddlewaretoken" value="other"></form><form method="post" action="/en/account/login/"><input type="hidden" name="csrfmiddlewaretoken" value="tok123"><input type="text" name="login"><input type="password" name="password"></form>', { 'set-cookie': ['csrftoken=c1; Path=/'] });
    if (url.endsWith('/en/account/login/')) { assert.match(String(opts.body), /^csrfmiddlewaretoken=tok123&login=[^&]+&password=/); return res(302, '', { 'set-cookie': ['sessionid=s1; Path=/', 'csrftoken=c2; Path=/'] }); }
    return res(200, CSV, { 'content-type': 'text/csv' });
  };
  const text = await downloadVillageExport({ username: 'u', password: 'p', group: 'axe-vikings', baseUrl: 'https://t.example' }, fakeFetch);
  assert.equal(text, CSV);
  assert.equal(calls[2][0], 'https://t.example/en/alliances/axe-vikings/export/villages/');
  assert.match(calls[2][2], /sessionid=s1/);
  await assert.rejects(downloadVillageExport({ username: '', password: '', group: '' }, fakeFetch));
});
