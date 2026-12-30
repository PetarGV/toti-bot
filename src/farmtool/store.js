// Farm tool state: the last Travco snapshot, settings, marks and the page key.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { prepare, exec } from '../db/client.js';
import { DEFAULT_SETTINGS } from './plan.js';

function ensure() {
  exec('CREATE TABLE IF NOT EXISTS farm_tool (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
}
function read(key, fallback = null) {
  ensure();
  const row = prepare('SELECT value FROM farm_tool WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : fallback;
}
function write(key, value) {
  ensure();
  prepare('INSERT OR REPLACE INTO farm_tool (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
}

export const getSnapshot = () => read('snapshot');
export const saveSnapshot = snapshot => write('snapshot', snapshot);
export const getSettings = () => ({ ...DEFAULT_SETTINGS, ...read('settings', {}) });
export const getMarks = () => read('marks', {});
export const getAnnounced = () => new Set(read('announced', []));
export const saveAnnounced = keys => write('announced', [...keys]);

const whole = (v, min, max) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
};

export function saveSettings(input) {
  const cur = getSettings();
  const next = { ...cur };
  for (const [name, min, max] of [['interval', 1, 1440], ['radius', 1, 60], ['minQuiet', 3, 7], ['scoutPop', 0, 5000]]) {
    if (input?.[name] !== undefined) next[name] = whole(input[name], min, max) ?? cur[name];
  }
  if (input?.troops && typeof input.troops === 'object') {
    next.troops = {};
    for (const [id, t] of Object.entries(input.troops).slice(0, 50)) {
      if (!/^-?\d+\|-?\d+:\d+$/.test(id)) continue;
      const count = t?.count === null || t?.count === '' || t?.count === undefined ? null : whole(t.count, 0, 1e6);
      const perRaid = t?.perRaid ? whole(t.perRaid, 1, 10000) : null;
      next.troops[id] = { ...(count != null && { count }), ...(perRaid != null && { perRaid }) };
    }
  }
  write('settings', next);
  return next;
}

export const MARKS = ['added', 'skip', 'clean', 'defended'];
export function saveMark(key, status, now = Date.now()) {
  if (!/^-?\d+\|-?\d+$/.test(key)) throw new Error('Bad coordinates');
  const marks = getMarks();
  if (status == null) delete marks[key];
  else if (MARKS.includes(status)) marks[key] = { status, at: now };
  else throw new Error('Unknown mark');
  write('marks', marks);
  return marks;
}

export function pageKey({ renew = false } = {}) {
  let key = renew ? null : read('page_key');
  if (!key) {
    key = randomBytes(24).toString('hex');
    write('page_key', key);
  }
  return key;
}
export function isPageKey(given) {
  const key = read('page_key');
  if (!key || typeof given !== 'string' || given.length !== key.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(key));
}
