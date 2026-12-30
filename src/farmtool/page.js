import { buildView } from './plan.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  n.append(...kids.flat().filter(k => k != null && k !== false));
  return n;
};
const fmt = n => Math.round(n).toLocaleString('en');
const hm = min => `${Math.floor(Math.round(min) / 60)}h ${String(Math.round(min) % 60).padStart(2, '0')}m`;

let state;
let tab = 'plan';
let showHidden = false;
const sorts = {};

async function post(path, body = {}) {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `The bot answered ${res.status}`);
  return data;
}
function notice(text) {
  $('notice').replaceChildren(...(text ? [el('p', { class: 'warn' }, text)] : []));
}
async function attempt(fn) {
  try { await fn(); } catch (err) { notice(`That didn't work: ${err.message}`); }
}

const gameUrl = path => `${state.server.replace(/\/$/, '')}/${path}`;
const out = (href, text) => el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
const farmCell = f => el('td', { class: 'l' }, out(gameUrl(`karte.php?x=${f.x}&y=${f.y}`), `${f.name || 'Village'} (${f.x}|${f.y})`),
  el('small', {}, [f.player, f.alliance && `[${f.alliance}]`, f.capital && 'capital'].filter(Boolean).join(' ')));
const num = (label, text) => el('td', { 'data-label': label }, text);

// columns: [label, value for sorting, cell, left aligned]
function table(id, columns, rows, emptyText) {
  if (!rows.length) return el('p', { class: 'empty' }, emptyText);
  const s = sorts[id];
  const sorted = s ? [...rows].sort((a, b) => {
    const [x, y] = [columns[s.col][1](a), columns[s.col][1](b)];
    return (typeof x === 'string' ? x.localeCompare(y) : (x ?? -1) - (y ?? -1)) * s.dir;
  }) : rows;
  const head = columns.map(([label, value, , left], i) => el('th', { scope: 'col', class: left && 'l', 'aria-sort': s?.col === i ? (s.dir > 0 ? 'ascending' : 'descending') : null },
    value ? el('button', { type: 'button', onclick: () => { sorts[id] = { col: i, dir: s?.col === i ? -s.dir : (typeof value(rows[0]) === 'string' ? 1 : -1) }; render(); } }, label) : label));
  return el('div', { class: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, head)),
    el('tbody', {}, sorted.map(r => el('tr', {}, columns.map(([label, , cell]) => cell(r, label)))))));
}

function numberInput(label, value, save, props = {}) {
  return el('label', {}, label, el('input', { type: 'number', inputmode: 'numeric', value: value ?? '', ...props, onchange: e => attempt(() => save(e.target.value)) }));
}
async function saveSettings(change) {
  state.settings = await post('settings', change);
  render();
}
async function mark(key, status) {
  state.marks = await post('mark', { key, status });
  render();
}
const act = (text, key, status) => el('button', { type: 'button', onclick: () => attempt(() => mark(key, status)) }, text);

function planTab(view) {
  const { settings } = state;
  const setTroops = (pool, change) => {
    const troops = { ...settings.troops, [pool.id]: { ...settings.troops[pool.id], ...change } };
    return saveSettings({ troops });
  };
  const controls = el('div', { class: 'controls' },
    numberInput('Raid every (minutes)', settings.interval, v => saveSettings({ interval: v }), { min: 1 }),
    view.pools.map(p => el('fieldset', {}, el('legend', {}, `${p.from.name} · ${p.unit}`),
      numberInput('I have', p.count, v => setTroops(p, { count: v }), { min: 0, placeholder: 'all' }),
      numberInput('Send per raid', p.perRaid, v => setTroops(p, { perRaid: v }), { min: 1 }))));
  const { rows, perHour, used } = view.plan;
  const usage = view.pools.filter(p => used[p.id]).map(p => `${fmt(used[p.id])}${p.count != null ? ` of ${fmt(p.count)}` : ''} ${p.unit} from ${p.from.name}`);
  const note = r => [r.shared && `In both villages' lists: raid it only from ${r.pool.from.name}`, r.farm.raids <= 3 && `Only ${r.farm.raids} raid${r.farm.raids === 1 ? '' : 's'} so far`,
    r.farm.raids > 3 && r.farm.full / r.farm.raids >= 0.5 && 'Comes back full: try sending more'].filter(Boolean).join('. ');
  return [controls,
    view.pools.some(p => p.count == null) && el('p', { class: 'warn' }, 'Fill in how many troops you have, and the plan stops when they run out. Until then it lists every farm.'),
    rows.length > 0 && el('p', {}, `${rows.length} farms, up to ${fmt(perHour)} resources per hour if they keep refilling. Needs ${usage.join(', ')}.`),
    table('plan', [
      ['Farm', r => r.farm.name.toLowerCase(), r => farmCell(r.farm), true],
      ['From', r => `${r.pool.from.name} ${r.pool.unit}`, r => el('td', { class: 'l' }, r.pool.from.name, el('small', {}, [...new Set(r.farm.lists.filter(l => l.from.name === r.pool.from.name && l.speed === r.pool.speed).map(l => l.list))].join(', '))), true],
      ['Pop', r => r.farm.population, (r, l) => num(l, r.farm.population ?? '?')],
      ['Round trip', r => r.roundTrip, (r, l) => num(l, hm(r.roundTrip))],
      ['Send', r => r.pool.perRaid, (r, l) => num(l, `${r.pool.perRaid} ${r.pool.unit}`)],
      ['Troops needed', r => r.troops, (r, l) => num(l, fmt(r.troops))],
      ['Total used', r => r.total, (r, l) => num(l, `${fmt(r.total)} ${r.pool.unit}`)],
      ['Loot per raid', r => r.farm.loot, (r, l) => num(l, fmt(r.farm.loot))],
      ['Full', r => r.farm.full / r.farm.raids, (r, l) => num(l, `${r.farm.full} of ${r.farm.raids}`)],
      ['Note', null, r => el('td', { class: 'l' }, el('small', {}, note(r))), true],
    ], rows, 'No farms fit. Give more troops or a longer interval.')];
}

function newTab(view, kind) {
  const { settings } = state;
  const rows = view[kind];
  const cell = r => el('td', { class: 'acts' }, kind === 'add'
    ? [act('Added', r.key, 'added'), act('Skip', r.key, 'skip')]
    : [r.scoutUrl?.startsWith(gameUrl('')) && out(r.scoutUrl, 'Scout'), act('No troops', r.key, 'clean'), act('Has troops', r.key, 'defended'), act('Skip', r.key, 'skip')]);
  const columns = [
    ['Farm', r => r.name.toLowerCase(), farmCell, true],
    ['Pop', r => r.population, (r, l) => num(l, fmt(r.population))],
    ['Player pop', r => r.playerPop, (r, l) => num(l, fmt(r.playerPop))],
    ['Quiet', r => r.quiet, (r, l) => num(l, `${r.quiet >= 7 ? '7+' : r.quiet} days`)],
    ['Fields', r => r.dist, (r, l) => num(l, r.dist.toFixed(1))],
    ['Closest to', r => r.home.name, r => el('td', { class: 'l' }, r.home.name), true],
    ['Likely loot', r => r.loot, (r, l) => num(l, r.loot == null ? '?' : fmt(r.loot))],
    ['Why', r => r.why, r => el('td', { class: 'l' }, el('small', {}, r.why)), true],
  ];
  const parts = [el('div', { class: 'controls' },
    numberInput('Up to (fields)', settings.radius, v => saveSettings({ radius: v }), { min: 1, max: 60 }),
    numberInput('Quiet for (days)', settings.minQuiet, v => saveSettings({ minQuiet: v }), { min: 3, max: 7 }),
    numberInput('Scout from (pop)', settings.scoutPop, v => saveSettings({ scoutPop: v }), { min: 0 })),
  el('p', { class: 'muted' }, kind === 'add'
    ? 'In none of your farmlists. Likely loot is what your raids on farms of the same size bring back on average.'
    : 'Scout these first. "No troops" moves a village to the add list. "Has troops" hides it for a week.'),
  table(kind, [...columns, ['', null, cell]], rows, kind === 'add' ? 'Nothing to add right now.' : 'Nothing to scout right now.')];
  if (view.hidden.length) {
    parts.push(el('p', {}, el('button', { type: 'button', 'aria-expanded': String(showHidden), onclick: () => { showHidden = !showHidden; render(); } }, `${showHidden ? 'Hide' : 'Show'} ${view.hidden.length} you already handled`)));
    const names = { added: 'Added', skip: 'Skipped', defended: 'Has troops' };
    if (showHidden) parts.push(table('hidden', [...columns.slice(0, 5), ['Marked', r => names[r.mark], r => el('td', { class: 'l' }, names[r.mark]), true], ['', null, r => el('td', { class: 'acts' }, act('Undo', r.key, null))]], view.hidden, ''));
  }
  return parts;
}

function fixTab(view) {
  const names = { scout: 'Scout', active: 'Watch', more: 'Send more', drop: 'Drop' };
  return [el('p', { class: 'muted' }, 'Farms already in your lists that need a change.'),
    table('fixes', [
      ['Farm', r => r.name.toLowerCase(), farmCell, true],
      ['Do', r => names[r.fix], r => el('td', { class: `l ${r.fix === 'more' ? 'gain' : r.fix === 'scout' ? 'loss' : ''}` }, names[r.fix]), true],
      ['Why', r => r.why, r => el('td', { class: 'l' }, r.why), true],
      ['Farmlists', r => r.lists.map(l => l.list).join(), r => el('td', { class: 'l' }, [...new Set(r.lists.map(l => l.list))].join(', ')), true],
      ['Pop', r => r.population, (r, l) => num(l, r.population ?? '?')],
      ['Loot per raid', r => r.loot, (r, l) => num(l, fmt(r.loot))],
    ], view.fixes, 'Your lists look fine.')];
}

function render() {
  const { snapshot } = state;
  if (!snapshot) {
    $('when').textContent = 'Travco has not been checked yet.';
    $('panel').replaceChildren(el('p', { class: 'empty' }, 'Press "Check Travco now" to load your farms.'));
    return;
  }
  const view = buildView(snapshot, state.settings, state.marks);
  const upload = Math.max(...snapshot.raids.map(r => Date.parse(r.uploadedAt) || 0));
  const time = t => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  $('when').textContent = `Travco checked ${time(snapshot.fetchedAt)}. Your last farmlist upload: ${upload ? time(upload) : 'none'}.${upload && Date.now() - upload > 2 * 86400_000 ? ' Upload again for a correct plan.' : ''}`;
  const tabs = [['plan', 'Raid plan', view.plan.rows], ['add', 'To add', view.add], ['scout', 'To scout', view.scout], ['fix', 'Fix lists', view.fixes]];
  $('tabs').replaceChildren(...tabs.map(([id, label, rows]) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === id), onclick: () => { tab = id; notice(''); render(); } }, `${label} (${rows.length})`)));
  const body = tab === 'plan' ? planTab(view) : tab === 'fix' ? fixTab(view) : newTab(view, tab);
  $('panel').replaceChildren(...body.flat().filter(Boolean));
}

async function load() {
  const res = await fetch('data');
  if (!res.ok) throw new Error(`the bot answered ${res.status}`);
  state = await res.json();
  render();
}
$('refresh').addEventListener('click', async e => {
  const b = e.currentTarget;
  b.disabled = true;
  b.textContent = 'Checking…';
  await attempt(async () => { await post('refresh'); notice(''); await load(); });
  b.disabled = false;
  b.textContent = 'Check Travco now';
});
attempt(load);
