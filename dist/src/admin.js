// Owner dashboard controller. Reads and writes the same app Function as the game
// portal and renders it as plain text — every server string goes through
// textContent, so a driver who names themselves "<img src=x onerror=…>" is a
// label, not markup.
//
// No automatic entry either: this page always asks for the owner password, the
// same way the game gate always asks for the driver's.

import { isUser, MESSAGES, request } from './portal-api.js';

const $ = (id) => document.getElementById(id);

const shellEl = $('adminShell');
const signInEl = $('adminSignIn');
const statsEl = $('adminStats');
const playersBody = $('playersBody');
const visitorsBody = $('visitorsBody');
const playersEmpty = $('playersEmpty');
const visitorsEmpty = $('visitorsEmpty');
const playersNote = $('playersNote');
const playersAction = $('playersAction');
const playersActionText = $('playersActionText');
const playersUndo = $('playersUndo');
const visitorsNote = $('visitorsNote');
const onlineBody = $('onlineBody');
const onlineEmpty = $('onlineEmpty');
const onlineNote = $('onlineNote');
const adminWho = $('adminWho');
const ownerMsg = $('ownerMsg');
const ownerForm = $('ownerForm');
const ownerSubmit = $('ownerSubmit');
const ownerSubmitLabel = $('ownerSubmitLabel');
const detailEl = $('playerDetail');
const detailTitle = $('detailTitle');
const detailNote = $('detailNote');
const detailActs = $('detailActs');
const detailStats = $('detailStats');
const detailRacesBody = $('detailRacesBody');
const detailRacesEmpty = $('detailRacesEmpty');
const detailSessionsBody = $('detailSessionsBody');
const chartSvg = $('chartSvg');
const chartLegend = $('chartLegend');
const chartEmpty = $('chartEmpty');
const chartNote = $('chartNote');
const nightButtons = [$('chart7'), $('chart14'), $('chart30')];
const ctlMaintenance = $('ctlMaintenance');
const ctlSignups = $('ctlSignups');
const ctlReward = $('ctlReward');
const ctlTraffic = $('ctlTraffic');
const ctlWeather = $('ctlWeather');
const ctlNote = $('ctlNote');
const ctlApply = $('ctlApply');
const themeBtn = $('adminTheme');

const sortButtons = [$('sortSeen'), $('sortNew')];
const PAGE = 200;
const REFRESH_MS = 60_000;
const LIVE_MS = 20_000;

let sort = 'last_seen';
let nights = 14;
let owner = null;
let timer = null;
let liveTimer = null;
let busy = false;
let liveBusy = false;
let detailFor = null;
let detailPlayer = null;
// The last roster payload. An action reads the row from here and writes its result
// back before the server answers, so the change is on screen the moment it is asked
// for rather than one poll later.
let roster = [];
let rosterSort = null;
let actionBusy = false;
let undoAction = null;

// The empty-state lines in the markup are the copy; a failed read borrows the slot
// to show why there is nothing to list, and giving it back restores them.
for (const node of [playersEmpty, visitorsEmpty, onlineEmpty, detailRacesEmpty, chartEmpty]) {
  node.dataset.empty = node.textContent.trim();
}

const pad = (n) => String(n).padStart(2, '0');

function fmtLap(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) return '—';
  const cs = Math.round(ms / 10);
  return `${Math.floor(cs / 6000)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
}

function fmtDate(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtTime(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return `${fmtDate(value)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtAgo(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  const secs = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (secs < 45) return 'just now';
  if (secs < 5400) return `${Math.round(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.round(secs / 3600)}h ago`;
  if (secs < 604800) return `${Math.round(secs / 86400)}d ago`;
  return fmtDate(value);
}

function cell(text, className) {
  const td = document.createElement('td');
  if (className) td.className = className;
  td.textContent = text;
  return td;
}

// The login is the key; the real name is the person behind it, so it rides as a
// second line under the same cell instead of a new column the table has no room for.
function nameCell(row) {
  const td = cell(row.username, 'name');
  if (typeof row.real_name === 'string' && row.real_name) {
    const real = document.createElement('span');
    real.className = 'name-real';
    real.textContent = row.real_name;
    real.title = 'Real name given at sign-up';
    td.append(real);
  }
  return td;
}

function badge(text) {
  const span = document.createElement('span');
  span.className = 'admin-badge';
  span.textContent = text;
  return span;
}

function act(label, kind, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `admin-act ${kind}`.trim();
  button.textContent = label;
  button.addEventListener('click', handler);
  return button;
}

function num(value) {
  return Number.isSafeInteger(value) && value > 0 ? String(value) : '0';
}

// Quiet minutes used to cost the same as busy ones: every poll tore the tables
// down and rebuilt all of it, and the "12m ago" cells were the excuse — a row
// that is not redrawn cannot move its own clock. So a section keeps the payload
// it last drew, and its time cells are ticked in place instead.
const drawn = new Map();
const agoNodes = { players: [], online: [], visitors: [] };

function changed(key, value) {
  const json = JSON.stringify(value);
  if (drawn.get(key) === json) return false;
  drawn.set(key, json);
  return true;
}

function forget(...keys) {
  for (const key of keys) drawn.delete(key);
  for (const key of keys) {
    if (agoNodes[key]) agoNodes[key] = [];
  }
}

function agoCell(list, node, value) {
  const text = fmtAgo(value);
  if (node.textContent !== text) node.textContent = text;
  list.push({ node, value });
  return node;
}

function tickAgo() {
  for (const list of Object.values(agoNodes)) {
    for (const row of list) {
      const text = fmtAgo(row.value);
      if (row.node.textContent !== text) row.node.textContent = text;
    }
  }
}

function clear(node) {
  node.replaceChildren();
}

function setNotice(node, message) {
  node.classList.remove('hidden');
  node.classList.toggle('admin-error', !!message);
  node.textContent = message || node.dataset.empty || '';
}

function renderStats(o) {
  clear(statsEl);
  const cards = [
    ['Drivers registered', o.playersTotal, 'is-accent'],
    ['Seen in 24h', o.playersLast24h, ''],
    ['Seen in 7d', o.playersLast7d, ''],
    ['Visitor browsers', o.visitorsTotal, 'is-cyan'],
    ['Without account', o.visitorsUnlinked, ''],
    ['New visitors 24h', o.visitorsUnlinkedLast24h, ''],
  ];
  for (const [label, value, kind] of cards) {
    const card = document.createElement('div');
    card.className = `admin-stat ${kind}`.trim();
    const b = document.createElement('b');
    b.textContent = Number.isSafeInteger(value) ? String(value) : '—';
    const s = document.createElement('span');
    s.textContent = label.toUpperCase();
    card.append(b, s);
    statsEl.append(card);
  }
}

// A driver out on the grid moves their own "last seen" every thirty seconds, so the
// roster payload changes on almost every poll. Rebuilding the tbody each time tore
// the button out from under the owner's pointer between press and release — which is
// why SUSPEND and SIGN OUT read as dead exactly when somebody was playing. Rows are
// keyed by id and reconciled in place: a cell is written only when its text differs,
// and the action buttons are rebuilt only when the state they describe changes.
const playerNodes = new Map();

function put(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function resetRoster() {
  for (const [, entry] of playerNodes) entry.tr.remove();
  playerNodes.clear();
  roster = [];
  rosterSort = null;
}

function rosterRow(row) {
  const found = playerNodes.get(row.id);
  if (found) return found;
  const entry = {
    tr: document.createElement('tr'),
    name: cell('', 'name'),
    state: cell('', 'state'),
    seen: cell('', 'admin-ts'),
    visits: cell('', 'num'),
    races: cell('', 'num'),
    best: cell('', 'num'),
    acts: cell('', 'acts'),
    nameKey: null,
    actsKey: null,
  };
  entry.tr.dataset.id = row.id;
  // The card layout the roster falls back to on a narrow window reads its labels
  // from here, so thead can stay the single source of truth for the wide table.
  entry.seen.dataset.label = 'LAST SEEN';
  entry.visits.dataset.label = 'VISITS';
  entry.races.dataset.label = 'RACES';
  entry.best.dataset.label = 'BEST RUN';
  entry.tr.append(entry.name, entry.state, entry.seen, entry.visits, entry.races, entry.best, entry.acts);
  // Anywhere on the row opens the driver, so a click still lands even when the
  // far-right button is the one sitting under something.
  entry.tr.addEventListener('click', (event) => {
    if (event.target.closest('button')) return;
    openDetail(row.id, row.username);
  });
  playerNodes.set(row.id, entry);
  return entry;
}

function paintRosterName(entry, row) {
  const key = JSON.stringify([row.username, row.real_name, row.admin === true]);
  if (entry.nameKey === key) return;
  entry.nameKey = key;
  entry.name.replaceChildren();
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'driver-open';
  open.textContent = row.username;
  open.title = `Open ${row.username}'s record`;
  open.addEventListener('click', () => openDetail(row.id, row.username));
  entry.name.append(open);
  if (typeof row.real_name === 'string' && row.real_name) {
    const real = document.createElement('span');
    real.className = 'name-real';
    real.textContent = row.real_name;
    real.title = 'Real name given at sign-up';
    entry.name.append(real);
  }
  if (row.admin === true) entry.name.append(badge('OWNER'));
}

function paintRosterState(entry, row) {
  if (row.admin === true) {
    put(entry.state, '—');
    entry.state.title = 'Your own account cannot be suspended from here.';
    entry.state.classList.remove('is-bad');
    return;
  }
  const held = row.state === 'suspended';
  put(entry.state, held ? 'ON HOLD' : 'ACTIVE');
  entry.state.title = '';
  entry.state.classList.toggle('is-bad', held);
}

function paintRosterActs(entry, row) {
  const held = row.state === 'suspended';
  const key = JSON.stringify([row.admin === true, held]);
  if (entry.actsKey === key) return;
  entry.actsKey = key;
  entry.acts.replaceChildren();
  if (row.admin !== true) {
    entry.acts.append(
      act(held ? 'REINSTATE' : 'SUSPEND', 'warn',
        () => controlPlayer(row.id, row.username, held ? 'reinstate' : 'suspend')),
      act('SIGN OUT', '', () => controlPlayer(row.id, row.username, 'signout')),
    );
  }
  entry.acts.append(act('STATS', 'cyan', () => openDetail(row.id, row.username)));
}

function renderPlayers(items, total) {
  roster = items;
  agoNodes.players = [];
  if (!items.length) {
    resetRoster();
    setNotice(playersEmpty, '');
    playersNote.textContent = 'Showing 0 of 0';
    return;
  }
  playersEmpty.classList.add('hidden');
  const live = new Set();
  const order = [];
  for (const row of items) {
    const entry = rosterRow(row);
    live.add(row.id);
    paintRosterName(entry, row);
    paintRosterState(entry, row);
    paintRosterActs(entry, row);
    put(entry.visits, num(row.visits));
    put(entry.races, num(row.races));
    put(entry.best, fmtLap(row.best_lap_ms));
    agoCell(agoNodes.players, entry.seen, row.last_seen_at);
    order.push(entry.tr);
  }
  for (const [id, entry] of playerNodes) {
    if (live.has(id)) continue;
    entry.tr.remove();
    playerNodes.delete(id);
  }
  // "Last seen" re-sorts the server's answer every time a driver's heartbeat
  // lands. Adopting that order would slide the row out from under a pressed
  // pointer, so the screen keeps its own order and only a sort click re-lays it.
  // A driver who was not on screen is slotted where the server puts them.
  let settled = order;
  if (rosterSort === sort) {
    const kept = [...playersBody.children].filter((tr) => live.has(tr.dataset.id));
    settled = kept;
    for (const tr of order) {
      if (kept.includes(tr)) continue;
      const at = order.indexOf(tr);
      let index = settled.length;
      for (let i = 0; i < settled.length; i += 1) {
        if (order.indexOf(settled[i]) > at) {
          index = i;
          break;
        }
      }
      settled.splice(index, 0, tr);
    }
  }
  rosterSort = sort;
  for (let i = 0; i < settled.length; i += 1) {
    if (playersBody.children[i] !== settled[i]) {
      playersBody.insertBefore(settled[i], playersBody.children[i] || null);
    }
  }
  playersNote.textContent = `Showing ${items.length} of ${total}`;
}

function renderOnline(items, windowSeconds, maintenance) {
  clear(onlineBody);
  agoNodes.online = [];
  if (!items.length) {
    setNotice(onlineEmpty, maintenance ? 'The grid is closed, so drivers cannot start a session.' : '');
    onlineNote.textContent = 'Nobody is in the city right now';
    return;
  }
  onlineEmpty.classList.add('hidden');
  for (const row of items) {
    const tr = document.createElement('tr');
    const name = nameCell(row);
    if (row.admin === true) name.append(badge('OWNER'));
    if (row.state === 'suspended') name.append(badge('ON HOLD'));
    const dot = document.createElement('span');
    dot.className = 'online-dot';
    const seen = cell('');
    seen.append(dot, agoCell(agoNodes.online, document.createTextNode(''), row.last_seen_at));
    tr.append(
      name,
      seen,
      cell(row.last_device || '—'),
      cell(num(row.races), 'num'),
      cell(fmtLap(row.best_lap_ms), 'num'),
    );
    onlineBody.append(tr);
  }
  onlineNote.textContent = maintenance
    ? `${items.length} session(s) open · grid closed for drivers`
    : `${items.length} session(s) open · heartbeat window ${windowSeconds || 150}s`;
}

function renderVisitors(items, total) {
  clear(visitorsBody);
  agoNodes.visitors = [];
  if (!items.length) {
    setNotice(visitorsEmpty, '');
    visitorsNote.textContent = 'Showing 0 of 0';
    return;
  }
  visitorsEmpty.classList.add('hidden');
  for (const row of items) {
    const key = cell(`browser ${String(row.visitor_key || '').slice(0, 8)}`, 'name');
    if (row.player_id) key.append(badge('SIGNED IN'));
    const tr = document.createElement('tr');
    tr.append(
      key,
      cell(fmtDate(row.first_seen_at), 'admin-ts'),
      agoCell(agoNodes.visitors, cell('', 'admin-ts'), row.last_seen_at),
      cell(num(row.visits), 'num'),
      cell(row.last_device || '—'),
    );
    visitorsBody.append(tr);
  }
  visitorsNote.textContent = `Showing ${items.length} of ${total}`;
}

// ── daily player chart ──────────────────────────────────────────────────────
const SVG_NS = 'http://www.w3.org/2000/svg';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const CHART = { w: 720, h: 208, left: 30, right: 10, top: 16, bottom: 42 };
const SERIES_CAP = 200;

function mark(name, attrs, text) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}

function midnight(value) {
  const d = new Date(value);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// One column per calendar night in this browser's timezone. Rounding rather than
// a flat 24-hour divisor keeps a two-hour DST shift from pushing an event into the
// neighbouring night.
function nightBuckets(data, count) {
  const first = midnight(Date.now()) - (count - 1) * 86_400_000;
  const cols = [];
  for (let i = 0; i < count; i += 1) {
    const date = new Date(first + i * 86_400_000);
    date.setHours(0, 0, 0, 0);
    cols.push({
      at: date.getTime(), date, drivers: 0, lastSeen: 0,
      activeIds: new Set(),
    });
  }
  const slotOf = (value) => {
    const at = Date.parse(value);
    if (Number.isNaN(at)) return null;
    const index = Math.round((midnight(at) - cols[0].at) / 86_400_000);
    return index >= 0 && index < count ? index : null;
  };
  for (const stamp of data.drivers ?? []) {
    const index = slotOf(stamp);
    if (index !== null) cols[index].drivers += 1;
  }
  for (const row of data.lastSeen ?? []) {
    const index = slotOf(row?.at);
    if (index === null || typeof row?.id !== 'string' || !row.id) continue;
    cols[index].lastSeen += 1;
    cols[index].activeIds.add(row.id);
  }
  for (const row of data.arrivals ?? []) {
    const index = slotOf(row?.at);
    if (index !== null && typeof row?.id === 'string' && row.id) cols[index].activeIds.add(row.id);
  }
  for (const col of cols) {
    col.players = col.activeIds.size;
    col.returning = Math.max(0, col.players - col.drivers);
  }
  return cols;
}

function niceMax(value) {
  if (value <= 4) return 4;
  if (value <= 10) return 10;
  if (value <= 25) return 25;
  if (value <= 50) return 50;
  return Math.ceil(value / 50) * 50;
}

function chartKey(label, kind) {
  const wrap = document.createElement('span');
  wrap.className = 'chart-key';
  const swatch = document.createElement('i');
  swatch.className = `chart-swatch ${kind}`;
  const text = document.createElement('span');
  text.textContent = label;
  wrap.append(swatch, text);
  return wrap;
}

function renderChart(data) {
  const count = nights;
  const cols = nightBuckets(data, count);
  const totals = cols.reduce((acc, col) => ({
    drivers: acc.drivers + col.drivers,
    returning: acc.returning + col.returning,
    players: acc.players + col.players,
    lastSeen: acc.lastSeen + col.lastSeen,
  }), { drivers: 0, returning: 0, players: 0, lastSeen: 0 });
  // Latest-day marks sit in their own lane, so they must not stretch the value axis.
  const peak = cols.reduce((acc, col) => Math.max(acc, col.drivers, col.returning, col.players), 0);

  clear(chartSvg);
  clear(chartLegend);
  if (peak === 0) setNotice(chartEmpty, '');
  else chartEmpty.classList.add('hidden');
  chartSvg.classList.toggle('hidden', peak === 0);
  chartLegend.classList.toggle('hidden', peak === 0);

  const capped = [];
  if ((data.drivers ?? []).length >= SERIES_CAP) capped.push('new drivers');
  if ((data.arrivals ?? []).length >= SERIES_CAP) capped.push('signed arrivals');
  if ((data.lastSeen ?? []).length >= SERIES_CAP) capped.push('latest driver records');
  chartNote.textContent = peak === 0
    ? `No driver activity in the last ${count} days yet.`
    : `${totals.drivers} new drivers · ${totals.returning} returning drivers · ${totals.players} daily players · `
      + `${totals.lastSeen} latest-driver marks`
      + (capped.length ? ` (only the 200 most recent ${capped.join(', ')} are counted)` : '');
  chartSvg.setAttribute('aria-label',
    `Daily player chart for the last ${count} days: ${totals.drivers} new drivers, `
    + `${totals.returning} returning drivers, ${totals.players} total daily players, `
    + `${totals.lastSeen} drivers shown on their latest day.`);
  chartSvg.append(mark('title', {}, `Drivers per day, last ${count} days`));
  if (peak === 0) return;

  const scale = niceMax(peak);
  const base = CHART.top + (CHART.h - CHART.top - CHART.bottom);
  const plotH = CHART.h - CHART.top - CHART.bottom;
  const plotW = CHART.w - CHART.left - CHART.right;
  const step = plotW / count;
  const barW = Math.min(11, Math.max(3, step * 0.2));
  for (let line = 0; line <= 4; line += 1) {
    const value = Math.round((scale * line) / 4);
    const y = base - (value / scale) * plotH;
    chartSvg.append(mark('line', {
      x1: CHART.left, x2: CHART.w - CHART.right, y1: y, y2: y,
      class: line === 0 ? 'chart-axis' : 'chart-grid',
    }));
    chartSvg.append(mark('text', { x: CHART.left - 8, y: y + 3.5, class: 'chart-num' }, String(value)));
  }

  const playerLine = [];
  for (let i = 0; i < count; i += 1) {
    const col = cols[i];
    const centre = CHART.left + step * i + step / 2;
    for (const [key, kind, offset] of [
      ['drivers', 'is-drivers', -barW - 1],
      ['returning', 'is-returning', 1],
    ]) {
      if (col[key] === 0) continue;
      const h = (col[key] / scale) * plotH;
      chartSvg.append(mark('rect', {
        x: centre + offset, y: base - h, width: barW, height: h, rx: 1.5,
        class: `chart-bar ${kind}`,
      }));
    }

    // Daily counts are steps: a diagonal would imply players arrived gradually
    // between two midnights. Two points at the same height make the column flat;
    // the jump to the next day happens on the shared boundary. Zero stays on the axis.
    const y = base - (col.players / scale) * plotH;
    playerLine.push(`${(centre - step / 2).toFixed(1)},${y.toFixed(1)}`);
    playerLine.push(`${(centre + step / 2).toFixed(1)},${y.toFixed(1)}`);
    chartSvg.append(mark('circle', { cx: centre, cy: y, r: 2, class: 'chart-player-dot' }));
    if (col.lastSeen > 0) {
      // A lane of its own: on the value axis these low counts landed on top of the
      // new-driver bars, and "which day" is not a magnitude anyway.
      const lastY = base + 9;
      chartSvg.append(mark('path', {
        d: `M ${centre} ${lastY - 3.5} L ${centre + 3.5} ${lastY} L ${centre} ${lastY + 3.5} L ${centre - 3.5} ${lastY} Z`,
        class: 'chart-last-dot',
      }));
    }

    const labelEvery = count > 16 ? 5 : (count > 8 ? 2 : 1);
    if (i % labelEvery === 0 || i === count - 1) {
      const d = col.date;
      const previous = i > 0 ? cols[i - 1].date.getMonth() : d.getMonth();
      const text = d.getDate() === 1 || d.getMonth() !== previous
        ? `${MONTHS[d.getMonth()]} ${d.getDate()}` : String(d.getDate());
      chartSvg.append(mark('text', { x: centre, y: base + 26, class: 'chart-tick' }, text));
    }
    // A full-height invisible column carries the hover text, so the bars do not
    // have to be hit precisely. The readout must be a <title> child: textContent
    // on a <rect> is in the DOM but the browser shows no tooltip for it.
    const band = mark('rect', {
      x: CHART.left + step * i, y: CHART.top, width: step, height: plotH + 14,
      class: 'chart-hover',
    });
    band.append(mark('title', {}, `${col.date.toLocaleDateString()} — ${col.players} players: `
      + `${col.drivers} new, ${col.returning} returning; ${col.lastSeen} latest-driver marks`));
    chartSvg.append(band);
  }
  if (playerLine.length > 1) {
    chartSvg.append(mark('polyline', { points: playerLine.join(' '), class: 'chart-player-line' }));
  }
  chartLegend.append(
    chartKey('NEW DRIVERS', 'is-drivers'),
    chartKey('RETURNING DRIVERS', 'is-returning'),
    chartKey('PLAYERS PER DAY', 'is-players'),
    chartKey('LAST SEEN · LATEST DAY', 'is-last'),
  );
}

async function refreshLive() {
  if (liveBusy) return;
  liveBusy = true;
  const out = await request('/api/admin/live');
  liveBusy = false;
  if (!out.ok) {
    clear(onlineBody);
    forget('online');
    setNotice(onlineEmpty, out.message);
    onlineNote.textContent = '—';
    return;
  }
  const maintenance = out.data.maintenance === true;
  const items = out.data.items ?? [];
  if (changed('online', [items, out.data.windowSeconds, maintenance])) {
    renderOnline(items, out.data.windowSeconds, maintenance);
  }
  tickAgo();
}

async function refreshChart() {
  const out = await request(`/api/admin/activity?days=${nights}`);
  if (out.ok) {
    // Record what is on screen (the click asked for this draw, so it happens
    // either way) or the next poll would rebuild the identical chart.
    changed('chart', [new Date().toDateString(), nights, out.data]);
    renderChart({ days: nights, ...out.data });
    return;
  }
  clear(chartSvg);
  clear(chartLegend);
  setNotice(chartEmpty, out.message);
}

async function refresh() {
  if (busy) return;
  busy = true;
  const [over, players, visitors, activity] = await Promise.all([
    request('/api/admin/overview'),
    request(`/api/admin/players?sort=${sort}&limit=${PAGE}`),
    request(`/api/admin/visitors?limit=${PAGE}`),
    request(`/api/admin/activity?days=${nights}`),
  ]);
  busy = false;

  if (!over.ok) {
    statsEl.classList.add('hidden');
    setNotice(playersEmpty, over.message);
    setNotice(visitorsEmpty, over.message);
    clear(chartSvg);
    setNotice(chartEmpty, over.message);
    forget('stats', 'players', 'visitors', 'chart');
    return;
  }
  statsEl.classList.remove('hidden');
  if (changed('stats', over.data)) renderStats(over.data);

  if (players.ok) {
    const items = players.data.items ?? [];
    // A read that started before a suspend landed must not undo the state the owner
    // just asked for; the action re-reads once it settles.
    if (!actionBusy && changed('players', [items, players.data.total ?? 0, sort])) {
      renderPlayers(items, players.data.total ?? 0);
    }
  } else {
    resetRoster();
    clear(playersBody);
    forget('players');
    setNotice(playersEmpty, players.message);
  }

  if (visitors.ok) {
    const items = visitors.data.items ?? [];
    if (changed('visitors', [items, visitors.data.total ?? 0])) {
      renderVisitors(items, visitors.data.total ?? 0);
    }
  } else {
    clear(visitorsBody);
    forget('visitors');
    setNotice(visitorsEmpty, visitors.message);
  }

  if (activity.ok) {
    // A new calendar day moves the buckets even when no event arrived, so the
    // date belongs in what counts as a change.
    if (changed('chart', [new Date().toDateString(), nights, activity.data])) {
      renderChart({ days: nights, ...activity.data });
    }
  } else {
    clear(chartSvg);
    clear(chartLegend);
    forget('chart');
    setNotice(chartEmpty, activity.message);
  }

  tickAgo();
  clearBadge();
  if (detailFor) refreshDetail(detailFor);
}

// ── game controls ───────────────────────────────────────────────────────────
// The live values ride on the same public status call the game gate reads, so
// there is one shape for them here and nothing to guess about.
function paintAccess(access) {
  if (!access || typeof access !== 'object') return;
  ctlMaintenance.checked = access.maintenance === true;
  ctlSignups.checked = access.signupsOpen !== false;
}

function numberInput(input, min, max, fallback) {
  const value = Number(input.value);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(value, min), max);
}

async function loadControls() {
  const out = await request('/api/status');
  if (!out.ok) {
    ctlNote.textContent = out.message;
    ctlNote.classList.add('admin-error');
    return;
  }
  ctlNote.classList.remove('admin-error');
  const tuning = out.data.tuning ?? {};
  paintAccess(out.data.access);
  ctlReward.value = String(tuning.rewardMultiplier ?? 1);
  ctlTraffic.value = String(tuning.trafficScale ?? 1);
  ctlWeather.value = ['clear', 'rain', 'snow'].includes(tuning.weather) ? tuning.weather : 'clear';
  ctlNote.textContent = `Live now: reward ×${tuning.rewardMultiplier ?? 1}, traffic `
    + `×${tuning.trafficScale ?? 1}, `
    + `weather ${String(tuning.weather ?? 'clear').toUpperCase()}`
    + `${out.data.access?.maintenance === true ? ', grid CLOSED for drivers' : ''}.`;
}

async function applyControls() {
  ctlApply.disabled = true;
  ctlNote.textContent = 'Sending…';
  ctlNote.classList.remove('admin-error');
  const out = await request('/api/admin/settings', {
    access: { maintenance: ctlMaintenance.checked, signupsOpen: ctlSignups.checked },
    tuning: {
      rewardMultiplier: numberInput(ctlReward, 0, 5, 1),
      trafficScale: numberInput(ctlTraffic, 0, 2, 1),
      weather: ctlWeather.value,
    },
  });
  ctlApply.disabled = false;
  if (!out.ok) {
    ctlNote.textContent = out.message;
    ctlNote.classList.add('admin-error');
    return;
  }
  const tuning = out.data.tuning ?? {};
  paintAccess(out.data.access);
  ctlNote.textContent = 'Saved. A driver picks it up when their session loads — '
    + `reward ×${tuning.rewardMultiplier}, traffic ×${tuning.trafficScale}, `
    + `weather ${String(tuning.weather).toUpperCase()}.`;
}

// ── player actions ──────────────────────────────────────────────────────────
// This line owns the result of an action. renderPlayers writes the row count to
// #playersNote and never touches it, so a confirmation survives the next poll
// instead of being erased a frame after it appeared.
function sayAction(text, bad) {
  playersActionText.textContent = text;
  playersAction.classList.remove('hidden');
  playersAction.classList.toggle('is-bad', !!bad);
}

function setUndo(entry) {
  undoAction = entry;
  playersUndo.classList.toggle('hidden', !entry);
}

function rosterRowFor(id) {
  return roster.find((row) => row.id === id) || null;
}

// The state the action asked for, not the state the response happens to carry: a
// response without `state` used to report a suspend as "now active".
const heldAfter = (actionName) => actionName === 'suspend';

// A running game only learns its session was ended on its next keep-alive, which
// is 30s (HEARTBEAT_MS in auth.js). Without this the owner watches the car keep
// driving and reads a landed action as a dead button.
const KICK_NOTE = ' They reach the sign-in screen within 30 seconds.';

function applyLocalState(id, state) {
  const row = rosterRowFor(id);
  if (row) {
    row.state = state;
    const entry = playerNodes.get(id);
    if (entry) {
      paintRosterState(entry, row);
      paintRosterActs(entry, row);
    }
  }
  if (detailPlayer && detailPlayer.id === id) {
    detailPlayer.state = state;
    paintDetailActs(detailPlayer);
    const card = detailStats.querySelector('[data-stat="state"] b');
    if (card) put(card, state === 'suspended' ? 'ON HOLD' : 'ACTIVE');
  }
}

async function controlPlayer(id, username, actionName) {
  if (actionBusy) return;
  const row = rosterRowFor(id);
  const before = row ? row.state
    : detailPlayer && detailPlayer.id === id ? detailPlayer.state : null;
  const asksState = actionName !== 'signout';
  actionBusy = true;
  setUndo(null);
  if (asksState) applyLocalState(id, heldAfter(actionName) ? 'suspended' : 'active');
  sayAction(asksState
    ? `${username} → ${heldAfter(actionName) ? 'ON HOLD' : 'ACTIVE'}…`
    : `Ending ${username}'s live sessions…`);

  const out = await request('/api/admin/player', { playerId: id, action: actionName });
  actionBusy = false;
  if (!out.ok) {
    if (asksState && before !== null) applyLocalState(id, before);
    sayAction(out.message, true);
    return;
  }
  if (asksState) {
    const held = heldAfter(actionName);
    const ended = out.data.sessionsRevoked ?? 0;
    sayAction(`${username} is now ${held ? 'on hold' : 'active'}.`
      + (held ? ` Ended ${ended} live session(s).` : '')
      + (held && ended > 0 ? KICK_NOTE : ''));
    setUndo({ id, username, action: held ? 'reinstate' : 'suspend' });
  } else {
    const ended = out.data.revoked ?? 0;
    sayAction(`Signed ${username} out of ${ended} live session(s).`
      + (ended > 0 ? KICK_NOTE : '')
      + (out.data.capped ? ' More than the read window was found — run it again to sweep the rest.' : ''));
  }
  forget('players');
  refresh();
  refreshLive();
}

playersUndo.addEventListener('click', () => {
  const entry = undoAction;
  if (!entry) return;
  setUndo(null);
  controlPlayer(entry.id, entry.username, entry.action);
});

// ── per-driver detail ───────────────────────────────────────────────────────
function statCard(label, value) {
  const card = document.createElement('div');
  card.className = 'admin-stat';
  card.dataset.stat = label.toLowerCase().replace(/\s+/g, '-');
  const b = document.createElement('b');
  b.textContent = value;
  const s = document.createElement('span');
  s.textContent = label.toUpperCase();
  card.append(b, s);
  return card;
}

// The drawer carries the same controls as the row, in normal flow at the top of the
// record. Keyed like the roster so a poll refreshing the race list cannot rebuild
// the button the owner is pressing.
let detailActsKey = null;

function paintDetailActs(player) {
  const key = JSON.stringify([player.id, player.admin === true, player.state === 'suspended']);
  if (detailActsKey === key) return;
  detailActsKey = key;
  clear(detailActs);
  const who = document.createElement('span');
  who.className = 'admin-detail-who';
  if (player.admin === true) {
    who.textContent = 'Your own account — the owner seat cannot be held or signed out from here.';
    detailActs.append(who);
    return;
  }
  const held = player.state === 'suspended';
  who.textContent = held
    ? 'ON HOLD · cannot sign in, and every live session has ended'
    : 'ACTIVE · can sign in and race';
  detailActs.append(
    who,
    act(held ? 'REINSTATE' : 'SUSPEND', 'warn',
      () => controlPlayer(player.id, player.username, held ? 'reinstate' : 'suspend')),
    act('SIGN OUT', '', () => controlPlayer(player.id, player.username, 'signout')),
  );
}

function renderDetail(data) {
  const player = data.player ?? {};
  detailPlayer = player;
  paintDetailActs(player);
  clear(detailStats);
  const cards = [
    statCard('Visits', num(player.visits)),
    statCard('Races', num(player.races)),
    statCard('Best run', fmtLap(player.best_lap_ms)),
    statCard('State', player.state === 'suspended' ? 'ON HOLD' : 'ACTIVE'),
    statCard('Joined', fmtDate(player.created_at)),
    statCard('Last seen', fmtAgo(player.last_seen_at)),
  ];
  // Only accounts that gave one: an empty card would read as a data fault, not as
  // a driver who skipped the optional field.
  if (typeof player.real_name === 'string' && player.real_name) {
    cards.unshift(statCard('Real name', player.real_name));
  }
  detailStats.append(...cards);
  detailNote.textContent = `Device: ${player.last_device || '—'}`;

  clear(detailRacesBody);
  const races = data.races ?? [];
  if (!races.length) {
    setNotice(detailRacesEmpty, '');
  } else {
    detailRacesEmpty.classList.add('hidden');
    for (const race of races) {
      const tr = document.createElement('tr');
      tr.append(
        cell(race.race_id || 'race', 'name'),
        cell(fmtTime(race.recorded_at), 'admin-ts'),
        cell(fmtLap(race.run_ms), 'num'),
        cell(Number.isSafeInteger(race.finish_pos) && race.finish_pos > 0 ? `P${race.finish_pos}` : '—', 'num'),
      );
      detailRacesBody.append(tr);
    }
  }

  clear(detailSessionsBody);
  for (const session of data.sessions ?? []) {
    const tr = document.createElement('tr');
    tr.append(
      cell(fmtTime(session.created_at), 'admin-ts'),
      cell(fmtTime(session.expires_at), 'admin-ts'),
      cell(session.revoked_at ? `signed out ${fmtTime(session.revoked_at)}` : 'live'),
    );
    detailSessionsBody.append(tr);
  }
}

async function refreshDetail(playerId) {
  const out = await request(`/api/admin/player?playerId=${encodeURIComponent(playerId)}`);
  if (!out.ok) {
    detailNote.textContent = out.message;
    return;
  }
  renderDetail(out.data);
}

async function openDetail(playerId, username) {
  detailFor = playerId;
  detailPlayer = null;
  detailActsKey = null;
  clear(detailActs);
  detailTitle.textContent = `DRIVER · ${username}`;
  detailNote.textContent = 'Loading…';
  clear(detailRacesBody);
  clear(detailSessionsBody);
  detailEl.classList.remove('hidden');
  // The record sits below the roster, so opening it from a row near the top has to
  // bring it into view or the click reads as having done nothing.
  detailEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  refreshDetail(playerId);
}

$('detailClose').addEventListener('click', () => {
  detailFor = null;
  detailPlayer = null;
  detailActsKey = null;
  clear(detailActs);
  detailEl.classList.add('hidden');
});

// ── entry ───────────────────────────────────────────────────────────────────
function startAutoRefresh() {
  if (timer) clearInterval(timer);
  if (liveTimer) clearInterval(liveTimer);
  timer = setInterval(() => {
    if (!document.hidden && !busy) refresh();
  }, REFRESH_MS);
  liveTimer = setInterval(() => {
    if (!document.hidden && !liveBusy) refreshLive();
  }, LIVE_MS);
}

function showDashboard(user) {
  owner = user;
  resetRoster();
  clear(playersBody);
  clear(visitorsBody);
  clear(onlineBody);
  forget('stats', 'players', 'visitors', 'chart', 'online');
  detailFor = null;
  detailPlayer = null;
  detailActsKey = null;
  clear(detailActs);
  detailEl.classList.add('hidden');
  setUndo(null);
  playersAction.classList.add('hidden');
  signInEl.classList.add('hidden');
  shellEl.classList.remove('hidden');
  adminWho.textContent = `Signed in as ${user.username}`;
  clearBadge();
  startAutoRefresh();
  refresh();
  refreshLive();
  loadControls();
}

function showSignIn(message) {
  owner = null;
  if (timer) clearInterval(timer);
  if (liveTimer) clearInterval(liveTimer);
  timer = null;
  liveTimer = null;
  actionBusy = false;
  setUndo(null);
  playersAction.classList.add('hidden');
  shellEl.classList.add('hidden');
  signInEl.classList.remove('hidden');
  ownerMsg.textContent = message || '';
  ownerMsg.classList.remove('is-good');
  ownerMsg.classList.toggle('is-bad', !!message);
  $('ownerUser').focus();
}

function setBusy(state) {
  ownerSubmit.disabled = state;
  ownerSubmitLabel.textContent = state ? 'CHECKING…' : 'OPEN DASHBOARD';
}

async function authenticate(username, password) {
  const out = await request('/api/login', { username, password });
  if (!out.ok) return out;
  const user = out.data.user;
  if (!isUser(user)) return { ok: false, message: MESSAGES.server };
  // A valid password for a non-owner account is still not a key to this room.
  // The empty object makes this a POST; the portal revokes a session on POST only.
  if (user.admin !== true) {
    await request('/api/logout', {});
    return { ok: false, message: 'That account is not the site owner.' };
  }
  return { ok: true, user };
}

ownerForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  const username = $('ownerUser').value.trim();
  const password = $('ownerPass').value;
  if (!username || !password) {
    ownerMsg.textContent = 'Enter the owner name and password.';
    ownerMsg.classList.add('is-bad');
    return;
  }
  busy = true;
  setBusy(true);
  const out = await authenticate(username, password);
  busy = false;
  setBusy(false);
  if (out.ok) {
    $('ownerPass').value = '';
    showDashboard(out.user);
    return;
  }
  showSignIn(out.message);
});

// The hosted page carries a platform badge pinned to the bottom-right corner above
// every layer, and it takes the click. Anything under it is dead however it is
// styled, so its footprint is measured and kept clear — but where the clearance
// goes depends on the room available. A wide column gives up a right-hand lane.
// A narrow one cannot: the roster has already reflowed into cards there, and
// stealing 165px from a phone would squeeze the controls back out of reach, so
// only the action row keeps the lane and the rest of the card uses the width.
function clearBadge() {
  const badge = document.getElementById('qoder-sites-watermark');
  if (!badge) {
    shellEl.style.removeProperty('--badge-gutter');
    shellEl.style.removeProperty('--badge-lane');
    return;
  }
  const box = badge.getBoundingClientRect();
  const bodyWidth = document.body.clientWidth;
  const maxWidth = parseFloat(getComputedStyle(shellEl).maxWidth) || bodyWidth;
  const shellWidth = Math.min(maxWidth, bodyWidth);
  const shellRight = (bodyWidth - shellWidth) / 2 + shellWidth;
  const lane = box.width > 0 && shellRight > box.left - 8
    ? Math.ceil(box.width + (window.innerWidth - box.right) + 8)
    : 0;
  const wide = bodyWidth >= 900;
  shellEl.style.setProperty('--badge-gutter', `${wide ? lane : 0}px`);
  shellEl.style.setProperty('--badge-lane', `${wide ? 0 : lane}px`);
}

clearBadge();
window.addEventListener('resize', clearBadge);
// The badge is appended to <html> after this module runs, so waiting for it is the
// only way to measure it at all.
new MutationObserver(clearBadge).observe(document.documentElement, { childList: true });

// Theme. The inline script in admin.html already chose this visit's mode before
// the first paint, so nothing here decides it — it only mirrors the choice onto
// the button and keeps the label honest when the operating system changes its
// mind while the dashboard is open.
const THEME_KEY = 'apex.portal.theme';
const lightQuery = matchMedia('(prefers-color-scheme: light)');

function themeMode() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function storedTheme() {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch {
    return null;
  }
}

// The label names the click, not the current screen: on the dark dashboard the
// button offers LIGHT.
function paintThemeButton(mode) {
  const next = mode === 'light' ? 'dark' : 'light';
  themeBtn.textContent = next.toUpperCase();
  themeBtn.setAttribute('aria-label', `Switch to the ${next} dashboard`);
}

function applyTheme(mode, remember) {
  if (mode === 'light') document.documentElement.dataset.theme = 'light';
  else delete document.documentElement.dataset.theme;
  if (remember) {
    try {
      localStorage.setItem(THEME_KEY, mode);
    } catch {
      // Private mode: the choice stands for this visit only, which is the same
      // thing that happens if the owner never touches the button at all.
    }
  }
  paintThemeButton(mode);
}

paintThemeButton(themeMode());

themeBtn.addEventListener('click', () => {
  applyTheme(themeMode() === 'light' ? 'dark' : 'light', true);
});

// Only while nothing is stored does the page keep following the system. The
// moment the owner picks a side, that pick wins and survives a reload.
lightQuery.addEventListener('change', (event) => {
  if (storedTheme()) return;
  applyTheme(event.matches ? 'light' : 'dark', false);
});

$('adminRefresh').addEventListener('click', () => {
  refresh();
  refreshLive();
});

$('ctlApply').addEventListener('click', () => applyControls());

$('adminSignOut').addEventListener('click', () => {
  const button = $('adminSignOut');
  button.disabled = true;
  request('/api/logout', {}).finally(() => { location.reload(); });
});

for (const button of sortButtons) {
  button.addEventListener('click', () => {
    sort = button.dataset.sort === 'newest' ? 'newest' : 'last_seen';
    for (const other of sortButtons) {
      other.classList.toggle('is-on', other === button);
    }
    refresh();
  });
}

for (const button of nightButtons) {
  button.addEventListener('click', () => {
    nights = Number(button.dataset.days) || 14;
    for (const other of nightButtons) {
      other.classList.toggle('is-on', other === button);
    }
    refreshChart();
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden || shellEl.classList.contains('hidden')) return;
  if (!busy) refresh();
  if (!liveBusy) refreshLive();
});

// Every visit to this page starts at the password box. Nothing is inferred from a
// cookie left behind by an earlier session.
const status = await request('/api/status');
showSignIn(status.ok ? '' : status.message);
