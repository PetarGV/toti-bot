// The private farm page: /farms/<key>/ on the bot's own web server. The key is
// random and only given to the owner by /farms.
import { readFileSync } from 'node:fs';
import { logger } from '../utils/logger.js';
import { getSnapshot, getSettings, getMarks, saveSettings, saveMark, isPageKey } from './store.js';
import { refreshFarms } from './sync.js';

const file = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const FILES = {
  '': ['text/html; charset=utf-8', file('./page.html')],
  'page.js': ['text/javascript; charset=utf-8', file('./page.js')],
  'plan.js': ['text/javascript; charset=utf-8', file('./plan.js')],
};
const HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
const REFRESH_PAUSE_MS = 5 * 60_000;
let lastRefresh = 0;

async function readJson(req, max = 20_000) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > max) throw new Error('Too much data');
  }
  return JSON.parse(body || '{}');
}

// Returns true when the request was for the farm page.
export async function handleFarmRequest(req, res) {
  const m = req.url.split('?')[0].match(/^\/farms\/([0-9a-f]+)(?:\/(.*))?$/);
  if (!m) return false;
  const reply = (status, type, body) => { res.writeHead(status, { ...HEADERS, 'Content-Type': type }); res.end(body); };
  const json = (status, data) => reply(status, 'application/json', JSON.stringify(data));
  const [, key, path] = m;
  if (!isPageKey(key)) { reply(404, 'text/plain', 'Not found'); return true; }
  if (path === undefined) { res.writeHead(302, { ...HEADERS, Location: `/farms/${key}/` }); res.end(); return true; }
  try {
    if (req.method === 'GET' && Object.hasOwn(FILES, path)) reply(200, ...FILES[path]);
    else if (req.method === 'GET' && path === 'data') json(200, { snapshot: getSnapshot(), settings: getSettings(), marks: getMarks(), server: process.env.TRAVIAN_SERVER_URL ?? '' });
    else if (req.method === 'POST' && path === 'settings') json(200, saveSettings(await readJson(req)));
    else if (req.method === 'POST' && path === 'mark') {
      const { key: farm, status } = await readJson(req);
      json(200, saveMark(String(farm), status ?? null));
    } else if (req.method === 'POST' && path === 'refresh') {
      if (Date.now() - lastRefresh < REFRESH_PAUSE_MS) json(429, { error: 'Travco was checked a moment ago. Try again in 5 minutes.' });
      else {
        lastRefresh = Date.now();
        await refreshFarms();
        json(200, { ok: true });
      }
    } else reply(404, 'text/plain', 'Not found');
  } catch (err) {
    logger.warn(`Farm page ${path} failed: ${err.message}`);
    if (!res.headersSent) json(400, { error: err.message });
  }
  return true;
}
