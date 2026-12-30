// Daily Travco sync: logs in to travcotools.com with TRAVCO_USERNAME /
// TRAVCO_PASSWORD (Fly secrets) and downloads the alliance's village export,
// which has each village's Tournament Square speed (ts_percentage: 100 = no
// TS, 120 = level 1 ... +20% per level). Stored in travco_villages; the def
// call helper uses it for landing times. Nothing is posted to Discord.
import { prepare, exec } from '../db/client.js';
import { logger } from '../utils/logger.js';

export function travcoConfig(env = process.env) {
  return {
    username: (env.TRAVCO_USERNAME ?? '').trim(),
    password: env.TRAVCO_PASSWORD ?? '',
    group: (env.TRAVCO_GROUP ?? '').trim(),
    baseUrl: (env.TRAVCO_URL ?? 'https://travcotools.com').replace(/\/+$/, ''),
  };
}

export function ensureTravcoTables() {
  exec(`
    CREATE TABLE IF NOT EXISTS travco_villages (
      x            INTEGER NOT NULL,
      y            INTEGER NOT NULL,
      account      TEXT,
      alliance     TEXT,
      village      TEXT,
      ts_pct       INTEGER NOT NULL DEFAULT 100,
      last_updated TEXT,
      fetched_at   INTEGER NOT NULL,
      PRIMARY KEY (x, y)
    )
  `);
}

// Minimal CSV parser (quotes, doubled quotes, commas and newlines in fields).
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  const s = String(text ?? '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(v => v.trim() !== ''));
}

// Travco village export -> [{ account, alliance, village, x, y, tsPct, lastUpdated }]
export function parseVillageExport(text) {
  const [head, ...rows] = parseCsv(text);
  if (!head) return [];
  const col = name => head.findIndex(h => h.trim().toLowerCase() === name);
  const i = { account: col('travian_account'), alliance: col('alliance_name'), village: col('village_name'), x: col('x'), y: col('y'), ts: col('ts_percentage'), updated: col('last_updated') };
  if (i.x < 0 || i.y < 0 || i.ts < 0) throw new Error(`Travco export has unexpected columns: ${head.join(',')}`);
  return rows.map(r => ({
    account: r[i.account]?.trim() ?? null,
    alliance: r[i.alliance]?.trim() ?? null,
    village: r[i.village]?.trim() ?? null,
    x: Number.parseInt(r[i.x], 10),
    y: Number.parseInt(r[i.y], 10),
    tsPct: Number.parseInt(r[i.ts], 10) || 100,
    lastUpdated: r[i.updated]?.trim() || null,
  })).filter(v => Number.isFinite(v.x) && Number.isFinite(v.y));
}

export function saveTravcoVillages(villages, now = Math.floor(Date.now() / 1000)) {
  ensureTravcoTables();
  exec('DELETE FROM travco_villages');
  const ins = prepare('INSERT OR REPLACE INTO travco_villages (x, y, account, alliance, village, ts_pct, last_updated, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const v of villages) ins.run(v.x, v.y, v.account, v.alliance, v.village, v.tsPct, v.lastUpdated, now);
  return villages.length;
}

// "x|y" -> TS speed percent (only villages with a Tournament Square).
export function tsByCoord() {
  ensureTravcoTables();
  return new Map(prepare('SELECT x, y, ts_pct FROM travco_villages WHERE ts_pct > 100').all().map(r => [`${r.x}|${r.y}`, r.ts_pct]));
}

export function lastTravcoFetch() {
  ensureTravcoTables();
  return prepare('SELECT MAX(fetched_at) AS t FROM travco_villages').get()?.t ?? null;
}

// --- HTTP: Django login with CSRF, then the CSV export --------------------

class CookieJar {
  constructor() { this.map = new Map(); }
  take(res) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
    for (const c of list) {
      const [pair] = c.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) this.map.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
  header() { return [...this.map].map(([k, v]) => `${k}=${v}`).join('; '); }
  get(name) { return this.map.get(name); }
}

const attrOf = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)')`, 'i'));
  return m ? (m[1] ?? m[2]).replace(/&amp;/g, '&') : null;
};

// The page holds several forms (language, social login); the one with a
// password field is the login. Returns its address, hidden fields and names.
export function parseLoginForm(html, pageUrl) {
  for (const [, attrs, body] of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const inputs = [...body.matchAll(/<input\b[^>]*>/gi)].map(([tag]) => ({ type: (attrOf(tag, 'type') ?? 'text').toLowerCase(), name: attrOf(tag, 'name'), value: attrOf(tag, 'value') ?? '' })).filter(i => i.name);
    const password = inputs.find(i => i.type === 'password');
    const user = inputs.find(i => i.type === 'text' || i.type === 'email');
    if (!password || !user) continue;
    return {
      url: new URL(attrOf(` ${attrs}`, 'action') || pageUrl, pageUrl).href,
      hidden: inputs.filter(i => i.type === 'hidden').map(i => [i.name, i.value]),
      userField: user.name,
      passwordField: password.name,
    };
  }
  return null;
}

export async function downloadVillageExport(cfg = travcoConfig(), fetchImpl = fetch) {
  if (!cfg.username || !cfg.password || !cfg.group) throw new Error('TRAVCO_USERNAME, TRAVCO_PASSWORD and TRAVCO_GROUP must be set');
  const jar = new CookieJar();
  const loginUrl = `${cfg.baseUrl}/en/account/login/`;
  const page = await fetchImpl(loginUrl, { redirect: 'manual' });
  jar.take(page);
  const form = parseLoginForm(await page.text(), loginUrl);
  if (!form) throw new Error('Travco login page had no login form');
  const origin = new URL(cfg.baseUrl).origin;
  // The password only ever goes to Travco itself.
  if (new URL(form.url).origin !== origin) throw new Error('Travco login form points to another site');
  const body = new URLSearchParams([...form.hidden, [form.userField, cfg.username], [form.passwordField, cfg.password]]);
  const login = await fetchImpl(form.url, {
    method: 'POST', redirect: 'manual', body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: jar.header(), Referer: loginUrl, Origin: origin },
  });
  jar.take(login);
  if (!jar.get('sessionid')) throw new Error(`Travco login failed (HTTP ${login.status}); check TRAVCO_USERNAME / TRAVCO_PASSWORD`);
  const res = await fetchImpl(`${cfg.baseUrl}/en/alliances/${encodeURIComponent(cfg.group)}/export/villages/`, { redirect: 'manual', headers: { Cookie: jar.header() } });
  const type = res.headers.get('content-type') ?? '';
  if (res.status !== 200 || !/csv/i.test(type)) throw new Error(`Travco village export failed (HTTP ${res.status}, ${type || 'no type'})`);
  return res.text();
}

let running = null;
export function syncTravco(cfg = travcoConfig()) {
  if (running) return running;
  running = (async () => {
    const villages = parseVillageExport(await downloadVillageExport(cfg));
    const n = saveTravcoVillages(villages);
    const withTs = villages.filter(v => v.tsPct > 100).length;
    logger.info(`Travco sync: ${n} villages, ${withTs} with a Tournament Square`);
    return { villages: n, withTs };
  })().finally(() => { running = null; });
  return running;
}

// Runs after each daily map fetch, and at startup when the data is over a day old.
export function registerTravcoSync(mapFetchHooks, cfg = travcoConfig()) {
  if (!cfg.username || !cfg.password || !cfg.group) {
    logger.info('Travco sync off (set TRAVCO_USERNAME / TRAVCO_PASSWORD secrets and TRAVCO_GROUP to turn it on)');
    return false;
  }
  mapFetchHooks.push(() => syncTravco(cfg).catch(err => logger.warn(`Travco sync failed: ${err.message}`)));
  const last = lastTravcoFetch();
  if (!last || Date.now() / 1000 - last > 86400) syncTravco(cfg).catch(err => logger.warn(`Travco sync failed: ${err.message}`));
  return true;
}
