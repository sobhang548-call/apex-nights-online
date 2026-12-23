// Owner dashboard controller. Reads and writes the same app Function as the game
// portal and renders it as plain text — every server string goes through
// textContent, so a driver who names themselves "<img src=x onerror=…>" is a
// label, not markup.
//
// No automatic entry either: this page always asks for the owner password, the
// same way the game gate always asks for the driver's.

import { isUser, MESSAGES, request } from "./portal-api.js";

const $ = (id) => document.getElementById(id);

const shellEl = $("adminShell");
const signInEl = $("adminSignIn");
const statsEl = $("adminStats");
const playersBody = $("playersBody");
const visitorsBody = $("visitorsBody");
const playersEmpty = $("playersEmpty");
const visitorsEmpty = $("visitorsEmpty");
const playersNote = $("playersNote");
const playersAction = $("playersAction");
const playersActionText = $("playersActionText");
const playersUndo = $("playersUndo");
const visitorsNote = $("visitorsNote");
const adminWho = $("adminWho");
const ownerMsg = $("ownerMsg");
const ownerForm = $("ownerForm");
const ownerSubmit = $("ownerSubmit");
const ownerSubmitLabel = $("ownerSubmitLabel");
const detailEl = $("playerDetail");
const detailTitle = $("detailTitle");
const detailNote = $("detailNote");
const detailActs = $("detailActs");
const detailStats = $("detailStats");
const detailRacesBody = $("detailRacesBody");
const detailRacesEmpty = $("detailRacesEmpty");
const detailSessionsBody = $("detailSessionsBody");
const chartSvg = $("chartSvg");
const chartLegend = $("chartLegend");
const chartEmpty = $("chartEmpty");
const chartNote = $("chartNote");
const chartSummary = $("chartSummary");
const chartTip = $("chartTip");
const chartDay = $("chartDay");
const chartHint = $("chartHint");
const chartStage = document.querySelector(".chart-stage");
const chartTools = {
  stacked: $("chartStack"),
  labels: $("chartLabels"),
  weekends: $("chartWeekends"),
  average: $("chartAverage"),
};
const nightButtons = [$("chart7"), $("chart14"), $("chart30")];
const ctlMaintenance = $("ctlMaintenance");
const ctlSignups = $("ctlSignups");
const ctlReward = $("ctlReward");
const ctlTraffic = $("ctlTraffic");
const ctlWeather = $("ctlWeather");
const ctlNote = $("ctlNote");
const ctlApply = $("ctlApply");
const themeBtn = $("adminTheme");
const leaderboardScheduleEl = $("leaderboardSchedule");
const leaderboardPublishedAt = $("leaderboardPublishedAt");
const leaderboardNextRefreshAt = $("leaderboardNextRefreshAt");
const leaderboardRefreshAt = $("leaderboardRefreshAt");
const leaderboardTimezoneNote = $("leaderboardTimezoneNote");
const leaderboardScheduleStatus = $("leaderboardScheduleStatus");
const leaderboardSave = $("leaderboardSave");
const leaderboardCancel = $("leaderboardCancel");
const leaderboardPeriodsEl = $("leaderboardPeriods");
const leaderboardEmpty = $("leaderboardEmpty");
const leaderboardRaceSelect = $("leaderboardRaceSelect");
const leaderboardRaceRecordsEl = $("leaderboardRaceRecords");
const leaderboardRaceEmpty = $("leaderboardRaceEmpty");
const leaderboardCards = [
  ...document.querySelectorAll(".leaderboard-schedule-card[data-board]"),
];
let leaderboardState = null;
let leaderboardWriteBusy = false;
let leaderboardInputDirty = false;

const sortButtons = [$("sortSeen"), $("sortNew")];
const PAGE = 200;
const REFRESH_MS = 60_000;

let sort = "last_seen";
let nights = 14;
// Display preferences outlive the session; the pinned day does not, because a
// stale pin on tomorrow's data would point at a different date.
const CHART_PREFS_KEY = "apex.portal.chart";
const chartPrefs = {
  stacked: false,
  labels: false,
  weekends: true,
  average: true,
};
try {
  const saved = JSON.parse(localStorage.getItem(CHART_PREFS_KEY) || "{}");
  for (const key of Object.keys(chartPrefs)) {
    if (typeof saved[key] === "boolean") chartPrefs[key] = saved[key];
  }
} catch {
  // Unreadable or corrupt storage just means the defaults stand.
}
let chartCols = [];
let chartTotals = null;
let pinnedAt = null;
let hoveredIndex = -1;
let owner = null;
let timer = null;
let busy = false;
let authAttempt = 0;
let detailFor = null;
let detailPlayer = null;
// The last roster payload. An action reads the row from here and writes its result
// back before the server answers, so the change is on screen the moment it is asked
// for rather than one poll later.
let roster = [];
let rosterSort = null;
let actionBusy = false;
let undoAction = null;
let leaderboardTicket = 0;

// The empty-state lines in the markup are the copy; a failed read borrows the slot
// to show why there is nothing to list, and giving it back restores them.
for (const node of [
  playersEmpty,
  visitorsEmpty,
  detailRacesEmpty,
  chartEmpty,
]) {
  node.dataset.empty = node.textContent.trim();
}

const pad = (n) => String(n).padStart(2, "0");

function fmtLap(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) return "—";
  const cs = Math.round(ms / 10);
  return `${Math.floor(cs / 6000)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
}

// Roster play time is hours-scale, so centiseconds (fmtLap) would be noise here.
function fmtDuration(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) return "--";
  const secs = Math.round(ms / 1000);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (h > 0) return `${h}h ${pad(m)}m`;
  if (m > 0) return `${m}m ${pad(secs % 60)}s`;
  return `${secs}s`;
}

function fmtDate(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtTime(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return `${fmtDate(value)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtAgo(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  const secs = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (secs < 45) return "just now";
  if (secs < 5400) return `${Math.round(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.round(secs / 3600)}h ago`;
  if (secs < 604800) return `${Math.round(secs / 86400)}d ago`;
  return fmtDate(value);
}

function cell(text, className) {
  const td = document.createElement("td");
  if (className) td.className = className;
  td.textContent = text;
  return td;
}

// The login is the key; the real name is the person behind it, so it rides as a
// second line under the same cell instead of a new column the table has no room for.
function nameCell(row) {
  const td = cell(row.username, "name");
  if (typeof row.real_name === "string" && row.real_name) {
    const real = document.createElement("span");
    real.className = "name-real";
    real.textContent = row.real_name;
    real.title = "Real name given at sign-up";
    td.append(real);
  }
  return td;
}

function badge(text) {
  const span = document.createElement("span");
  span.className = "admin-badge";
  span.textContent = text;
  return span;
}

function act(label, kind, handler) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `admin-act ${kind}`.trim();
  button.textContent = label;
  button.addEventListener("click", handler);
  return button;
}

function num(value) {
  return Number.isSafeInteger(value) && value > 0 ? String(value) : "0";
}

// Quiet minutes used to cost the same as busy ones: every poll tore the tables
// down and rebuilt all of it, and the "12m ago" cells were the excuse — a row
// that is not redrawn cannot move its own clock. So a section keeps the payload
// it last drew, and its time cells are ticked in place instead.
const drawn = new Map();
const agoNodes = { players: [], visitors: [] };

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
  node.classList.remove("hidden");
  node.classList.toggle("admin-error", !!message);
  node.textContent = message || node.dataset.empty || "";
}

function renderStats(o) {
  clear(statsEl);
  const cards = [
    ["Drivers registered", o.playersTotal, "is-accent"],
    ["Seen in 24h", o.playersLast24h, ""],
    ["Seen in 7d", o.playersLast7d, ""],
  ];
  for (const [label, value, kind] of cards) {
    const card = document.createElement("div");
    card.className = `admin-stat ${kind}`.trim();
    const b = document.createElement("b");
    b.textContent = Number.isSafeInteger(value) ? String(value) : "—";
    const s = document.createElement("span");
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
    tr: document.createElement("tr"),
    name: cell("", "name"),
    phone: cell("", "phone"),
    state: cell("", "state"),
    seen: cell("", "admin-ts"),
    visits: cell("", "num"),
    races: cell("", "num"),
    play: cell("", "num"),
    acts: cell("", "acts"),
    nameKey: null,
    actsKey: null,
  };
  entry.tr.dataset.id = row.id;
  // The card layout the roster falls back to on a narrow window reads its labels
  // from here, so thead can stay the single source of truth for the wide table.
  entry.seen.dataset.label = "LAST SEEN";
  entry.phone.dataset.label = "PHONE";
  entry.visits.dataset.label = "VISITS";
  entry.races.dataset.label = "RACES";
  entry.play.dataset.label = "PLAY TIME";
  entry.tr.append(
    entry.name,
    entry.phone,
    entry.state,
    entry.seen,
    entry.visits,
    entry.races,
    entry.play,
    entry.acts,
  );
  // Anywhere on the row opens the driver, so a click still lands even when the
  // far-right button is the one sitting under something.
  entry.tr.addEventListener("click", (event) => {
    if (event.target.closest("button")) return;
    openDetail(row.id, row.username);
  });
  playerNodes.set(row.id, entry);
  return entry;
}

function paintRosterName(entry, row) {
  const key = JSON.stringify([
    row.username,
    row.real_name,
    row.phone,
    row.admin === true,
  ]);
  if (entry.nameKey === key) return;
  entry.nameKey = key;
  entry.name.replaceChildren();
  const open = document.createElement("button");
  open.type = "button";
  open.className = "driver-open";
  open.textContent = row.username;
  open.title = `Open ${row.username}'s record`;
  open.addEventListener("click", () => openDetail(row.id, row.username));
  entry.name.append(open);
  if (typeof row.real_name === "string" && row.real_name) {
    const real = document.createElement("span");
    real.className = "name-real";
    real.textContent = row.real_name;
    real.title = "Real name given at sign-up";
    entry.name.append(real);
  }
  if (row.admin === true) entry.name.append(badge("OWNER"));
}

function paintRosterState(entry, row) {
  if (row.admin === true) {
    put(entry.state, "—");
    entry.state.title = "Your own account cannot be suspended from here.";
    entry.state.classList.remove("is-bad");
    return;
  }
  const held = row.state === "suspended";
  put(entry.state, held ? "ON HOLD" : "ACTIVE");
  entry.state.title = held
    ? "Reinstate within 7 days: an account left on hold that long is deleted."
    : "";
  entry.state.classList.toggle("is-bad", held);
}

function paintRosterActs(entry, row) {
  const held = row.state === "suspended";
  const key = JSON.stringify([row.admin === true, held]);
  if (entry.actsKey === key) return;
  entry.actsKey = key;
  entry.acts.replaceChildren();
  if (row.admin !== true) {
    entry.acts.append(
      act(held ? "REINSTATE" : "SUSPEND", "warn", () =>
        controlPlayer(row.id, row.username, held ? "reinstate" : "suspend"),
      ),
      act("SIGN OUT", "", () => controlPlayer(row.id, row.username, "signout")),
    );
  }
  entry.acts.append(
    act("STATS", "cyan", () => openDetail(row.id, row.username)),
  );
}

function renderPlayers(items, total) {
  roster = items;
  agoNodes.players = [];
  if (!items.length) {
    resetRoster();
    setNotice(playersEmpty, "");
    playersNote.textContent = "Showing 0 of 0";
    return;
  }
  playersEmpty.classList.add("hidden");
  const live = new Set();
  const order = [];
  for (const row of items) {
    const entry = rosterRow(row);
    live.add(row.id);
    paintRosterName(entry, row);
    put(
      entry.phone,
      typeof row.phone === "string" && row.phone ? row.phone : "—",
    );
    paintRosterState(entry, row);
    paintRosterActs(entry, row);
    put(entry.visits, num(row.visits));
    put(entry.races, num(row.races));
    put(entry.play, fmtDuration(row.play_ms));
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
    const kept = [...playersBody.children].filter((tr) =>
      live.has(tr.dataset.id),
    );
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

function renderVisitors(items, total) {
  clear(visitorsBody);
  agoNodes.visitors = [];
  if (!items.length) {
    setNotice(visitorsEmpty, "");
    visitorsNote.textContent = "Showing 0 of 0";
    return;
  }
  visitorsEmpty.classList.add("hidden");
  for (const row of items) {
    const key = cell(
      `browser ${String(row.visitor_key || "").slice(0, 8)}`,
      "name",
    );
    if (row.player_id) key.append(badge("SIGNED IN"));
    const tr = document.createElement("tr");
    tr.append(
      key,
      cell(fmtDate(row.first_seen_at), "admin-ts"),
      agoCell(agoNodes.visitors, cell("", "admin-ts"), row.last_seen_at),
      cell(num(row.visits), "num"),
      cell(row.last_device || "—"),
    );
    visitorsBody.append(tr);
  }
  visitorsNote.textContent = `Showing ${items.length} of ${total}`;
}

// ── daily player chart ──────────────────────────────────────────────────────
const SVG_NS = "http://www.w3.org/2000/svg";
const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const CHART = { w: 720, h: 236, left: 34, right: 12, top: 22, bottom: 46 };
const SERIES_CAP = 200;
const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

function mark(name, attrs, text) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs))
    node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}

function midnight(value) {
  const d = new Date(value);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// One column per calendar day in this browser's timezone. Rounding rather than
// a flat 24-hour divisor keeps a two-hour DST shift from pushing an event into the
// neighbouring day. Each column also carries its own 24-hour distribution, which
// is what the pinned-day breakdown reads — no second request is needed to drill in.
function nightBuckets(data, count) {
  const first = midnight(Date.now()) - (count - 1) * 86_400_000;
  const cols = [];
  for (let i = 0; i < count; i += 1) {
    const date = new Date(first + i * 86_400_000);
    date.setHours(0, 0, 0, 0);
    cols.push({
      at: date.getTime(),
      date,
      drivers: 0,
      lastSeen: 0,
      arrivals: 0,
      activeIds: new Set(),
      hours: new Array(24).fill(0),
      newHours: new Array(24).fill(0),
    });
  }
  const slotOf = (value) => {
    const at = Date.parse(value);
    if (Number.isNaN(at)) return null;
    const index = Math.round((midnight(at) - cols[0].at) / 86_400_000);
    return index >= 0 && index < count ? index : null;
  };
  const hourOf = (value) => new Date(Date.parse(value)).getHours();
  for (const stamp of data.drivers ?? []) {
    const index = slotOf(stamp);
    if (index === null) continue;
    cols[index].drivers += 1;
    cols[index].newHours[hourOf(stamp)] += 1;
  }
  for (const row of data.lastSeen ?? []) {
    const index = slotOf(row?.at);
    if (index === null || typeof row?.id !== "string" || !row.id) continue;
    cols[index].lastSeen += 1;
    cols[index].activeIds.add(row.id);
  }
  for (const row of data.arrivals ?? []) {
    const index = slotOf(row?.at);
    if (index === null || typeof row?.id !== "string" || !row.id) continue;
    cols[index].arrivals += 1;
    cols[index].hours[hourOf(row.at)] += 1;
    cols[index].activeIds.add(row.id);
  }
  for (const col of cols) {
    col.players = col.activeIds.size;
    col.returning = Math.max(0, col.players - col.drivers);
    col.peakHour = col.hours.reduce(
      (best, n, h) => (n > col.hours[best] ? h : best),
      0,
    );
    col.peakHourCount = col.hours[col.peakHour];
    col.quietHours = col.hours.filter((n) => n === 0).length;
    col.weekend = col.date.getDay() === 0 || col.date.getDay() === 6;
  }
  return cols;
}

function hourLabel(hour) {
  return `${String(hour).padStart(2, "0")}:00`;
}

function dayTitle(date) {
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

function signedPercent(value) {
  const rounded = Math.round(value);
  return `${rounded > 0 ? "+" : ""}${rounded}%`;
}

// Everything the summary strip states is derived from the same columns the chart
// draws, so a number in the strip can always be found on the plot.
function chartAnalytics(cols) {
  const count = cols.length;
  const totals = cols.reduce(
    (acc, col) => ({
      drivers: acc.drivers + col.drivers,
      returning: acc.returning + col.returning,
      players: acc.players + col.players,
      lastSeen: acc.lastSeen + col.lastSeen,
      arrivals: acc.arrivals + col.arrivals,
    }),
    { drivers: 0, returning: 0, players: 0, lastSeen: 0, arrivals: 0 },
  );
  const hours = new Array(24).fill(0);
  for (const col of cols) {
    for (let h = 0; h < 24; h += 1) hours[h] += col.hours[h];
  }
  const busiestHour = hours.reduce(
    (best, n, h) => (n > hours[best] ? h : best),
    0,
  );
  const peak = cols.reduce(
    (best, col) => (col.players > best.players ? col : best),
    cols[0],
  );
  const half = Math.floor(count / 2);
  const early = cols.slice(0, half).reduce((sum, col) => sum + col.players, 0);
  const late = cols
    .slice(count - half)
    .reduce((sum, col) => sum + col.players, 0);
  return {
    totals,
    hours,
    busiestHour,
    busiestHourCount: hours[busiestHour],
    peak,
    average: totals.players / count,
    activeDays: cols.filter((col) => col.players > 0).length,
    // Equal halves, so an odd window's middle day is left out rather than counted
    // twice and biasing the comparison toward whichever side it landed on.
    trend: early > 0 ? ((late - early) / early) * 100 : null,
    early,
    late,
  };
}

function niceMax(value) {
  if (value <= 4) return 4;
  if (value <= 10) return 10;
  if (value <= 25) return 25;
  if (value <= 50) return 50;
  return Math.ceil(value / 50) * 50;
}

function chartKey(label, kind) {
  const wrap = document.createElement("span");
  wrap.className = "chart-key";
  const swatch = document.createElement("i");
  swatch.className = `chart-swatch ${kind}`;
  const text = document.createElement("span");
  text.textContent = label;
  wrap.append(swatch, text);
  return wrap;
}

function renderChart(data) {
  const count = nights;
  const cols = nightBuckets(data, count);
  const analytics = chartAnalytics(cols);
  chartCols = cols;
  chartTotals = analytics;

  const peak = cols.reduce(
    (acc, col) => Math.max(acc, col.drivers, col.returning, col.players),
    0,
  );
  const empty = peak === 0;
  if (empty) setNotice(chartEmpty, "");
  else chartEmpty.classList.add("hidden");
  for (const el of [chartSvg, chartLegend, chartSummary, chartHint]) {
    el.classList.toggle("hidden", empty);
  }

  const capped = [];
  if ((data.drivers ?? []).length >= SERIES_CAP) capped.push("new drivers");
  if ((data.arrivals ?? []).length >= SERIES_CAP)
    capped.push("signed arrivals");
  if ((data.lastSeen ?? []).length >= SERIES_CAP)
    capped.push("latest driver records");
  const totals = analytics.totals;
  chartNote.textContent = empty
    ? `No driver activity in the last ${count} days yet.`
    : `${totals.drivers} new drivers · ${totals.returning} returning drivers · ${totals.players} daily players · ` +
      `${totals.arrivals} signed arrivals · ${totals.lastSeen} latest-driver marks` +
      (capped.length
        ? ` (only the ${SERIES_CAP} most recent ${capped.join(", ")} are counted)`
        : "");
  chartSvg.setAttribute(
    "aria-label",
    `Daily driver chart for the last ${count} days: ${totals.drivers} new drivers, ` +
      `${totals.returning} returning drivers, ${totals.players} total daily players, ` +
      `${totals.arrivals} signed arrivals, ${totals.lastSeen} drivers shown on their latest day. ` +
      `Busiest hour ${hourLabel(analytics.busiestHour)}. Use arrow keys to inspect a day.`,
  );

  // A pin survives a poll only while its date is still inside the window.
  if (pinnedAt !== null && !cols.some((col) => col.at === pinnedAt))
    pinnedAt = null;

  renderSummary(analytics);
  drawChart();
  renderDayPanel();
}

function summaryChip(label, value, kind) {
  const wrap = document.createElement("div");
  wrap.className = `chart-chip${kind ? ` ${kind}` : ""}`;
  const top = document.createElement("b");
  top.textContent = value;
  const under = document.createElement("span");
  under.textContent = label;
  wrap.append(top, under);
  return wrap;
}

function renderSummary(a) {
  clear(chartSummary);
  const split =
    a.totals.players > 0
      ? `${Math.round((a.totals.drivers / a.totals.players) * 100)} / ${Math.round((a.totals.returning / a.totals.players) * 100)}`
      : "0 / 0";
  const trendKind = a.trend === null ? "" : a.trend >= 0 ? "is-up" : "is-down";
  const trendValue = a.trend === null ? "—" : signedPercent(a.trend);
  chartSummary.append(
    summaryChip("PLAYERS / DAY", a.average.toFixed(1)),
    summaryChip("PEAK DAY", `${a.peak.players}`, "is-peak"),
    summaryChip("ACTIVE DAYS", `${a.activeDays} / ${chartCols.length}`),
    summaryChip("NEW / RETURNING %", split),
    summaryChip("BUSIEST HOUR", hourLabel(a.busiestHour), "is-hour"),
    summaryChip("LATE vs EARLY HALF", trendValue, trendKind),
  );
  const peakChip = chartSummary.children[1];
  peakChip.title = dayTitle(a.peak.date);
  const trendChip = chartSummary.children[5];
  trendChip.title =
    a.trend === null
      ? "No players in the earlier half, so there is nothing to compare against."
      : `${a.late} players in the latest ${Math.floor(chartCols.length / 2)} days vs ${a.early} in the earliest ${Math.floor(chartCols.length / 2)}.`;
}

function drawChart() {
  const cols = chartCols;
  const count = cols.length;
  clear(chartSvg);
  clear(chartLegend);
  hideTip();
  if (!count || !chartTotals) return;
  const peak = cols.reduce(
    (acc, col) => Math.max(acc, col.drivers, col.returning, col.players),
    0,
  );
  if (peak === 0) return;

  chartSvg.append(mark("title", {}, `Drivers per day, last ${count} days`));
  const scale = niceMax(peak);
  const plotH = CHART.h - CHART.top - CHART.bottom;
  const plotW = CHART.w - CHART.left - CHART.right;
  const base = CHART.top + plotH;
  const step = plotW / count;
  const barW = Math.min(11, Math.max(3, step * 0.2));
  const pinnedIndex =
    pinnedAt === null ? -1 : cols.findIndex((col) => col.at === pinnedAt);

  // Weekend bands go down first so every mark stays on top of them.
  if (chartPrefs.weekends) {
    for (let i = 0; i < count; i += 1) {
      if (!cols[i].weekend) continue;
      chartSvg.append(
        mark("rect", {
          x: CHART.left + step * i,
          y: CHART.top - 6,
          width: step,
          height: plotH + 6,
          class: "chart-weekend",
        }),
      );
    }
  }
  if (pinnedIndex >= 0) {
    chartSvg.append(
      mark("rect", {
        x: CHART.left + step * pinnedIndex,
        y: CHART.top - 6,
        width: step,
        height: plotH + 20,
        class: "chart-pin",
      }),
    );
  }

  for (let line = 0; line <= 4; line += 1) {
    const value = Math.round((scale * line) / 4);
    const y = base - (value / scale) * plotH;
    chartSvg.append(
      mark("line", {
        x1: CHART.left,
        x2: CHART.w - CHART.right,
        y1: y,
        y2: y,
        class: line === 0 ? "chart-axis" : "chart-grid",
      }),
    );
    chartSvg.append(
      mark(
        "text",
        { x: CHART.left - 8, y: y + 3.5, class: "chart-num" },
        String(value),
      ),
    );
  }

  if (chartPrefs.average && chartTotals.average > 0) {
    const y = base - (chartTotals.average / scale) * plotH;
    chartSvg.append(
      mark("line", {
        x1: CHART.left,
        x2: CHART.w - CHART.right,
        y1: y,
        y2: y,
        class: "chart-avg",
      }),
    );
  }

  const playerLine = [];
  for (let i = 0; i < count; i += 1) {
    const col = cols[i];
    const centre = CHART.left + step * i + step / 2;
    if (chartPrefs.stacked) {
      // Returning sits on top of new, so the bar's full height is the day's players
      // and the split is read as a proportion rather than two competing heights.
      let stacked = 0;
      for (const [key, kind] of [
        ["drivers", "is-drivers"],
        ["returning", "is-returning"],
      ]) {
        if (col[key] === 0) continue;
        const h = (col[key] / scale) * plotH;
        stacked += h;
        chartSvg.append(
          mark("rect", {
            x: centre - barW,
            y: base - stacked,
            width: barW * 2,
            height: h,
            class: `chart-bar ${kind}`,
          }),
        );
      }
    } else {
      for (const [key, kind, offset] of [
        ["drivers", "is-drivers", -barW - 1],
        ["returning", "is-returning", 1],
      ]) {
        if (col[key] === 0) continue;
        const h = (col[key] / scale) * plotH;
        chartSvg.append(
          mark("rect", {
            x: centre + offset,
            y: base - h,
            width: barW,
            height: h,
            rx: 1.5,
            class: `chart-bar ${kind}`,
          }),
        );
      }
    }

    // Daily counts are steps: a diagonal would imply players arrived gradually
    // between two midnights. Two points at the same height make the column flat;
    // the jump to the next day happens on the shared boundary. Zero stays on the axis.
    const y = base - (col.players / scale) * plotH;
    playerLine.push(`${(centre - step / 2).toFixed(1)},${y.toFixed(1)}`);
    playerLine.push(`${(centre + step / 2).toFixed(1)},${y.toFixed(1)}`);
    chartSvg.append(
      mark("circle", {
        cx: centre,
        cy: y,
        r: i === pinnedIndex ? 3.4 : 2,
        class: "chart-player-dot",
      }),
    );
    if (chartPrefs.labels && col.players > 0) {
      chartSvg.append(
        mark(
          "text",
          { x: centre, y: y - 7, class: "chart-value" },
          String(col.players),
        ),
      );
    }
    if (col.lastSeen > 0) {
      // A lane of its own: on the value axis these low counts landed on top of the
      // new-driver bars, and "which day" is not a magnitude anyway.
      const lastY = base + 9;
      chartSvg.append(
        mark("path", {
          d: `M ${centre} ${lastY - 3.5} L ${centre + 3.5} ${lastY} L ${centre} ${lastY + 3.5} L ${centre - 3.5} ${lastY} Z`,
          class: "chart-last-dot",
        }),
      );
    }

    const labelEvery = count > 16 ? 5 : count > 8 ? 2 : 1;
    const monthStart =
      i > 0 && cols[i - 1].date.getMonth() !== col.date.getMonth();
    if (monthStart) {
      chartSvg.append(
        mark("line", {
          x1: CHART.left + step * i,
          x2: CHART.left + step * i,
          y1: CHART.top - 6,
          y2: base + 14,
          class: "chart-month",
        }),
      );
    }
    if (i % labelEvery === 0 || i === count - 1 || i === pinnedIndex) {
      const d = col.date;
      const text =
        d.getDate() === 1 || monthStart
          ? `${MONTHS[d.getMonth()]} ${d.getDate()}`
          : String(d.getDate());
      // The tint is part of the weekend marking, so the toggle has to take the tick
      // with the band — otherwise a violet date survives with no key to explain it.
      const weekend = chartPrefs.weekends && col.weekend;
      chartSvg.append(
        mark(
          "text",
          {
            x: centre,
            y: base + 26,
            class: `chart-tick${i === pinnedIndex ? " is-pinned" : ""}${weekend ? " is-weekend" : ""}`,
          },
          text,
        ),
      );
    }
    // A full-height invisible column carries the hit area, so the bars do not have
    // to be hit precisely. The native <title> stays as the no-JS-hover fallback;
    // the rich readout is the HTML card wired through delegation below.
    const band = mark("rect", {
      x: CHART.left + step * i,
      y: CHART.top - 6,
      width: step,
      height: plotH + 20,
      class: "chart-hover",
      "data-day": i,
    });
    band.append(
      mark(
        "title",
        {},
        `${dayTitle(col.date)} — ${col.players} players: ` +
          `${col.drivers} new, ${col.returning} returning; ${col.arrivals} signed arrivals; ` +
          `${col.lastSeen} latest-driver marks`,
      ),
    );
    chartSvg.append(band);
  }
  if (playerLine.length > 1) {
    chartSvg.append(
      mark("polyline", {
        points: playerLine.join(" "),
        class: "chart-player-line",
      }),
    );
  }
  if (chartPrefs.average && chartTotals.average > 0) {
    const y = base - (chartTotals.average / scale) * plotH;
    chartSvg.append(
      mark(
        "text",
        {
          x: CHART.w - CHART.right,
          y: y - 5,
          class: "chart-avg-num",
        },
        `avg ${chartTotals.average.toFixed(1)}`,
      ),
    );
  }
  chartLegend.append(
    chartKey("NEW DRIVERS", "is-drivers"),
    chartKey("RETURNING DRIVERS", "is-returning"),
    chartKey("PLAYERS PER DAY", "is-players"),
    chartKey("LAST SEEN · LATEST DAY", "is-last"),
  );
  if (chartPrefs.average)
    chartLegend.append(chartKey("WINDOW AVERAGE", "is-avg"));
  if (chartPrefs.weekends)
    chartLegend.append(chartKey("WEEKEND", "is-weekend"));
}

function tipRow(label, value, kind) {
  const row = document.createElement("div");
  row.className = "chart-tip-row";
  const name = document.createElement("span");
  name.textContent = label;
  const num = document.createElement("b");
  num.textContent = value;
  if (kind) num.className = kind;
  row.append(name, num);
  return row;
}

// The 24-cell strip is the same distribution the pinned panel draws in full, so a
// hover already answers "when during the day" without a click.
function hourStrip(hours, newHours, className) {
  const strip = document.createElement("div");
  strip.className = className;
  const max = Math.max(1, ...hours);
  for (let h = 0; h < 24; h += 1) {
    const cell = document.createElement("i");
    cell.className = "chart-hour";
    cell.style.setProperty("--h", `${Math.round((hours[h] / max) * 100)}%`);
    if (newHours[h] > 0) cell.classList.add("has-new");
    cell.title =
      `${hourLabel(h)} — ${hours[h]} arrival${hours[h] === 1 ? "" : "s"}` +
      (newHours[h]
        ? `, ${newHours[h]} new driver${newHours[h] === 1 ? "" : "s"}`
        : "");
    strip.append(cell);
  }
  return strip;
}

function showTip(index, clientX, clientY) {
  const col = chartCols[index];
  if (!col) return;
  if (hoveredIndex !== index) {
    clear(chartTip);
    const head = document.createElement("div");
    head.className = "chart-tip-head";
    const date = document.createElement("b");
    date.textContent = dayTitle(col.date);
    const sub = document.createElement("span");
    sub.textContent = col.weekend ? "Weekend" : WEEKDAYS[col.date.getDay()];
    head.append(date, sub);
    const share =
      chartTotals.totals.players > 0
        ? `${Math.round((col.players / chartTotals.totals.players) * 100)}%`
        : "0%";
    chartTip.append(
      head,
      tipRow("Players", String(col.players), "is-players"),
      tipRow("New drivers", String(col.drivers), "is-drivers"),
      tipRow("Returning", String(col.returning), "is-returning"),
      tipRow("Signed arrivals", String(col.arrivals)),
      tipRow("Latest-day marks", String(col.lastSeen), "is-last"),
      tipRow("Share of window", share),
      tipRow(
        "Busiest hour",
        col.peakHourCount
          ? `${hourLabel(col.peakHour)} · ${col.peakHourCount}`
          : "—",
      ),
      hourStrip(col.hours, col.newHours, "chart-tip-hours"),
    );
    const foot = document.createElement("div");
    foot.className = "chart-tip-foot";
    foot.textContent =
      pinnedAt === col.at ? "Pinned — click to unpin" : "Click to pin this day";
    chartTip.append(foot);
    hoveredIndex = index;
  }

  chartTip.classList.remove("hidden");
  const stage = chartStage.getBoundingClientRect();
  const width = chartTip.offsetWidth;
  const height = chartTip.offsetHeight;
  let x = clientX - stage.left + 14;
  if (x + width > stage.width) x = clientX - stage.left - width - 14;
  x = Math.max(4, Math.min(x, stage.width - width - 4));
  let y = clientY - stage.top - height - 12;
  if (y < 4) y = clientY - stage.top + 18;
  y = Math.max(4, Math.min(y, Math.max(4, stage.height - height - 4)));
  chartTip.style.left = `${Math.round(x)}px`;
  chartTip.style.top = `${Math.round(y)}px`;
}

function hideTip() {
  hoveredIndex = -1;
  chartTip.classList.add("hidden");
}

function pinDay(index) {
  const col = chartCols[index];
  if (!col) return;
  pinnedAt = pinnedAt === col.at ? null : col.at;
  drawChart();
  renderDayPanel();
}

function clearPin() {
  if (pinnedAt === null) return;
  pinnedAt = null;
  drawChart();
  renderDayPanel();
}

function renderDayPanel() {
  clear(chartDay);
  const index =
    pinnedAt === null ? -1 : chartCols.findIndex((col) => col.at === pinnedAt);
  if (index < 0) {
    chartDay.classList.add("hidden");
    return;
  }
  const col = chartCols[index];
  chartDay.classList.remove("hidden");

  const head = document.createElement("div");
  head.className = "chart-day-head";
  const title = document.createElement("div");
  const strong = document.createElement("b");
  strong.textContent = dayTitle(col.date);
  const sub = document.createElement("span");
  const delta = col.players - chartTotals.average;
  sub.textContent =
    `Day ${index + 1} of ${chartCols.length} · ` +
    `${Math.abs(delta).toFixed(1)} ${delta >= 0 ? "above" : "below"} the window average`;
  title.append(strong, sub);
  const actions = document.createElement("div");
  actions.className = "chart-day-nav";
  const prev = document.createElement("button");
  prev.type = "button";
  prev.className = "chart-tool";
  prev.textContent = "← PREV";
  prev.disabled = index === 0;
  prev.addEventListener("click", () => pinDay(index - 1));
  const next = document.createElement("button");
  next.type = "button";
  next.className = "chart-tool";
  next.textContent = "NEXT →";
  next.disabled = index === chartCols.length - 1;
  next.addEventListener("click", () => pinDay(index + 1));
  const close = document.createElement("button");
  close.type = "button";
  close.className = "chart-tool chart-tool-act";
  close.textContent = "CLEAR";
  close.addEventListener("click", clearPin);
  actions.append(prev, next, close);
  head.append(title, actions);

  const stats = document.createElement("div");
  stats.className = "chart-day-stats";
  stats.append(
    summaryChip("PLAYERS", String(col.players), "is-peak"),
    summaryChip("NEW", String(col.drivers)),
    summaryChip("RETURNING", String(col.returning)),
    summaryChip("ARRIVALS", String(col.arrivals)),
    summaryChip("LATEST-DAY MARKS", String(col.lastSeen)),
    summaryChip("QUIET HOURS", `${col.quietHours} / 24`),
  );

  const hoursHead = document.createElement("div");
  hoursHead.className = "chart-day-hours-head";
  const hoursTitle = document.createElement("span");
  hoursTitle.textContent = "ARRIVALS BY HOUR";
  const hoursNote = document.createElement("span");
  hoursNote.textContent =
    col.arrivals === 0
      ? "No signed arrivals recorded on this day."
      : `Peak ${hourLabel(col.peakHour)} with ${col.peakHourCount} · amber cap marks a new sign-up`;
  hoursHead.append(hoursTitle, hoursNote);

  const hours = hourStrip(col.hours, col.newHours, "chart-day-hours");
  const axis = document.createElement("div");
  axis.className = "chart-day-axis";
  for (const h of [0, 3, 6, 9, 12, 15, 18, 21]) {
    const tick = document.createElement("span");
    tick.textContent = hourLabel(h);
    axis.append(tick);
  }

  chartDay.append(head, stats, hoursHead, hours, axis);
}

function exportChartCsv() {
  const head = [
    "date",
    "weekday",
    "players",
    "new_drivers",
    "returning_drivers",
    "signed_arrivals",
    "latest_day_marks",
    "busiest_hour",
    ...Array.from(
      { length: 24 },
      (_, h) => `arrivals_${String(h).padStart(2, "0")}`,
    ),
  ];
  const lines = [head.join(",")];
  for (const col of chartCols) {
    const d = col.date;
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    lines.push(
      [
        iso,
        WEEKDAYS[d.getDay()],
        col.players,
        col.drivers,
        col.returning,
        col.arrivals,
        col.lastSeen,
        col.peakHourCount ? hourLabel(col.peakHour) : "",
        ...col.hours,
      ].join(","),
    );
  }
  const first = chartCols[0].date;
  const last = chartCols[chartCols.length - 1].date;
  const stamp = (d) =>
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const url = URL.createObjectURL(
    new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `apex-nights-drivers-${stamp(first)}-${stamp(last)}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

// ── owner leaderboard schedules, periods, and race records ──────────────────
// The public boards are durable snapshots. This panel deliberately reads the
// owner-only live API instead: it compares recent activity and selected race
// records without changing what the public sees between publications.
const LEADERBOARD_DAY_MS = 86_400_000;
const LEADERBOARD_MAX_SCHEDULE_MS = 366 * LEADERBOARD_DAY_MS;
// Registration allows mixed-case letters (anything [A-Za-z0-9]{3,24}), so the
// owner view must accept them too — the old lowercase-only filter silently
// dropped half the legitimate drivers from the owner leaderboard.
const LEADERBOARD_USERNAME = /^[A-Za-z0-9][A-Za-z0-9_-]{2,23}$/;
const LEADERBOARD_PERIODS = Object.freeze([
  { key: "yesterday", label: "Yesterday" },
  { key: "last_week", label: "Last week" },
  { key: "last_month", label: "Last month" },
  { key: "last_year", label: "Last year" },
]);
const OWNER_RACES = Object.freeze([
  ["dockside", "DOCKSIDE SPRINT"],
  ["sunset", "SUNSET STRIP"],
  ["downtown", "DOWNTOWN DASH"],
  ["neon", "NEON MILE"],
  ["harbor", "HARBOR GP"],
  ["industrial", "INDUSTRIAL LOOP"],
  ["coast", "COAST RUN"],
  ["zenith", "ZENITH RUN"],
  ["midtown", "MIDTOWN MAYHEM"],
  ["ring", "RING OF FIRE"],
  ["king", "KING OF THE CITY"],
  ["legend", "CITY LEGEND"],
]);
const leaderboardNumber = new Intl.NumberFormat("en-US");

// Keep the selector's labels in one place. The server validates the IDs against
// its own race catalog; these labels are only presentation text for the owner.
for (const [value, label] of OWNER_RACES) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = label;
  leaderboardRaceSelect.append(option);
}

function isoInstant(value) {
  if (typeof value !== "string" || !value) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

function fmtUtc(value) {
  const iso = isoInstant(value);
  return iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : "—";
}

function localInputValue(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

// datetime-local is intentionally interpreted in the browser's timezone here,
// component by component, and only then converted to the UTC ISO string the API
// accepts. A nonexistent DST wall time is rejected instead of silently moved.
function localInputToUtc(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(
    value,
  );
  if (!match) return null;
  const [, year, month, day, hour, minute, second = "0"] = match;
  const local = new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
    0,
  );
  if (
    local.getFullYear() !== Number(year) ||
    local.getMonth() !== Number(month) - 1 ||
    local.getDate() !== Number(day) ||
    local.getHours() !== Number(hour) ||
    local.getMinutes() !== Number(minute) ||
    local.getSeconds() !== Number(second)
  )
    return null;
  return local.toISOString();
}

function browserTimezone() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (zone) return zone;
  const minutes = -new Date().getTimezoneOffset();
  const sign = minutes >= 0 ? "+" : "-";
  const absolute = Math.abs(minutes);
  return `UTC${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

function updateLeaderboardInputLimits() {
  const now = Date.now();
  const min = new Date(now + 60_000);
  min.setSeconds(0, 0, 0);
  leaderboardRefreshAt.min = localInputValue(min);
  // Leave a minute for network/server processing at the upper boundary.
  leaderboardRefreshAt.max = localInputValue(
    new Date(now + LEADERBOARD_MAX_SCHEDULE_MS - 60_000),
  );
}

function leaderboardRows(raw, board) {
  if (!Array.isArray(raw)) return [];
  const rows = [];
  for (const row of raw.slice(0, 20)) {
    if (
      !row ||
      typeof row.username !== "string" ||
      !LEADERBOARD_USERNAME.test(row.username)
    )
      continue;
    if (board === "playTime") {
      if (!Number.isSafeInteger(row.playMs) || row.playMs <= 0) continue;
      rows.push({ username: row.username, playMs: row.playMs });
    } else if (Number.isSafeInteger(row.bestMs) && row.bestMs > 0) {
      // Race records are already sorted by the server. The client still
      // validates every field because this page renders authenticated data.
      rows.push({
        username: row.username,
        bestMs: row.bestMs,
        raceId: row.raceId,
      });
    }
  }
  return rows;
}

function normalizeLeaderboard(data, fallbackPeriods) {
  if (!data || data.ok !== true) return null;
  const source = Array.isArray(data.periods) ? data.periods : fallbackPeriods;
  const periods = LEADERBOARD_PERIODS.map((period) => {
    const found = Array.isArray(source)
      ? source.find((item) => item && item.key === period.key)
      : null;
    return {
      key: period.key,
      label: period.label,
      playTime: leaderboardRows(found?.playTime, "playTime"),
    };
  });
  const schedules = {};
  for (const card of leaderboardCards) {
    const key = card.dataset.board;
    schedules[key] =
      data.schedules?.[key] === null ? null : isoInstant(data.schedules?.[key]);
  }
  // One response refreshes both panels. Keeping them in one normalized object
  // prevents the schedule poll from displaying records from a different race.
  return {
    publishedAt: isoInstant(data.publishedAt),
    // The header shows the earliest pending schedule across every board, not
    // only Play Time's.
    nextRefreshAt: Object.values(schedules).filter(Boolean).sort()[0] || null,
    schedules,
    periods,
    raceId: typeof data.raceId === "string" ? data.raceId : "dockside",
    raceName:
      typeof data.raceName === "string" ? data.raceName : "DOCKSIDE SPRINT",
    raceRecords: leaderboardRows(data.raceRecords, "race"),
  };
}

function paintLeaderboardTime(node, value) {
  put(node, fmtUtc(value));
  if (value) node.setAttribute("datetime", value);
  else node.removeAttribute("datetime");
}

function paintLeaderboardBusy() {
  for (const card of leaderboardCards) {
    card
      .querySelector("[data-save]")
      ?.toggleAttribute("disabled", leaderboardWriteBusy);
    card
      .querySelector("[data-publish-now]")
      ?.toggleAttribute("disabled", leaderboardWriteBusy);
    const cancel = card.querySelector("[data-cancel]");
    if (cancel)
      cancel.disabled =
        leaderboardWriteBusy ||
        !leaderboardState?.schedules?.[card.dataset.board];
    card
      .querySelector("[data-refresh]")
      ?.toggleAttribute("disabled", leaderboardWriteBusy);
  }
  leaderboardRaceSelect.disabled = leaderboardWriteBusy;
  leaderboardScheduleEl.setAttribute("aria-busy", String(leaderboardWriteBusy));
}

function paintLeaderboardMetadata() {
  paintLeaderboardTime(leaderboardPublishedAt, leaderboardState?.publishedAt);
  paintLeaderboardTime(
    leaderboardNextRefreshAt,
    leaderboardState?.nextRefreshAt,
  );
  for (const card of leaderboardCards) {
    const key = card.dataset.board;
    const next = leaderboardState?.schedules?.[key] || null;
    paintLeaderboardTime(card.querySelector("[data-next]"), next);
    const input = card.querySelector("[data-refresh]");
    if (input && !leaderboardWriteBusy && !leaderboardInputDirty)
      input.value = next ? localInputValue(next) : "";
  }
  if (
    leaderboardState?.raceId &&
    leaderboardRaceSelect.value !== leaderboardState.raceId
  )
    leaderboardRaceSelect.value = leaderboardState.raceId;
  paintLeaderboardBusy();
}

function setLeaderboardStatus(message, bad = false, state = "notice") {
  leaderboardScheduleStatus.textContent = message;
  leaderboardScheduleStatus.classList.toggle("admin-error", bad);
  leaderboardScheduleStatus.dataset.state = state;
}

function leaderboardEmptyMessage() {
  const scheduled = Object.entries(leaderboardState?.schedules || {}).filter(
    ([, value]) => value,
  );
  return scheduled.length
    ? `${scheduled.length} public leaderboard schedule${scheduled.length === 1 ? "" : "s"} active.`
    : "No refresh is scheduled. Each public board remains frozen until its owner schedules a refresh.";
}

function leaderboardRow(entry, board, rank, maxValue) {
  const row = document.createElement("li");
  row.className = `leaderboard-dashboard-row is-${board === "playTime" ? "play" : "race"}`;
  row.tabIndex = 0;
  // Play time is larger-is-better; race times are smaller-is-better. Invert
  // the race ratio so the fastest record receives the longest bar.
  const share =
    board === "playTime"
      ? maxValue > 0
        ? (entry.playMs / maxValue) * 100
        : 0
      : entry.bestMs > 0 && maxValue > 0
        ? (maxValue / entry.bestMs) * 100
        : 0;
  row.style.setProperty(
    "--leaderboard-bar",
    `${Math.max(2, Math.min(100, Math.round(share)))}%`,
  );
  const rankNode = document.createElement("span");
  rankNode.className = "leaderboard-dashboard-rank";
  rankNode.textContent = String(rank);
  const name = document.createElement("span");
  name.className = "leaderboard-dashboard-name";
  name.textContent = entry.username;
  const value = document.createElement("span");
  value.className = "leaderboard-dashboard-value";
  const main = document.createElement("b");
  const detail = document.createElement("small");
  if (board === "playTime") {
    main.textContent = fmtDuration(entry.playMs);
    detail.textContent = `${leaderboardNumber.format(entry.playMs)} ms`;
  } else {
    main.textContent = fmtLap(entry.bestMs);
    detail.textContent = `${leaderboardNumber.format(entry.bestMs)} ms`;
  }
  value.append(main, detail);
  const bar = document.createElement("i");
  bar.className = "leaderboard-dashboard-bar";
  bar.setAttribute("aria-hidden", "true");
  row.append(rankNode, name, value, bar);
  return row;
}

function leaderboardBoard(period, board, maxPlayMs) {
  const section = document.createElement("section");
  const id = `leaderboard-${period.key}-play-time`;
  section.className = "leaderboard-dashboard-board is-play";
  section.setAttribute("aria-labelledby", id);
  const heading = document.createElement("h5");
  heading.id = id;
  heading.textContent = "PLAY TIME";
  section.append(heading);
  const entries = period.playTime;
  if (!entries.length) {
    const empty = document.createElement("p");
    empty.className = "leaderboard-dashboard-no-data";
    empty.textContent = "No qualifying drivers.";
    section.append(empty);
    return section;
  }
  const list = document.createElement("ol");
  for (const [index, entry] of entries.entries())
    list.append(leaderboardRow(entry, board, index + 1, maxPlayMs));
  section.append(list);
  return section;
}

function renderLeaderboardPeriods(periods) {
  clear(leaderboardPeriodsEl);
  const playValues = periods.flatMap((period) =>
    period.playTime.map((entry) => entry.playMs),
  );
  const maxPlayMs = playValues.length ? Math.max(...playValues) : 0;
  const empty = !playValues.length;
  leaderboardPeriodsEl.classList.toggle("hidden", empty);
  leaderboardEmpty.classList.toggle("hidden", !empty);
  if (empty) return;
  for (const period of periods) {
    const card = document.createElement("article");
    card.className = "leaderboard-dashboard-period";
    card.setAttribute("role", "listitem");
    const heading = document.createElement("h4");
    heading.textContent = period.label;
    card.append(heading, leaderboardBoard(period, "playTime", maxPlayMs));
    leaderboardPeriodsEl.append(card);
  }
}

function renderLeaderboardRace(records) {
  // The API returns best times in ascending order, so the first record is the
  // reference value for the visual comparison bars.
  clear(leaderboardRaceRecordsEl);
  const fastest = records.length ? records[0].bestMs : 0;
  leaderboardRaceRecordsEl.classList.toggle("hidden", !records.length);
  leaderboardRaceEmpty.classList.toggle("hidden", !!records.length);
  for (const [index, entry] of records.entries())
    leaderboardRaceRecordsEl.append(
      leaderboardRow(entry, "race", index + 1, fastest),
    );
}

function resetLeaderboardDashboard() {
  leaderboardTicket += 1;
  leaderboardState = null;
  leaderboardWriteBusy = false;
  leaderboardInputDirty = false;
  clear(leaderboardPeriodsEl);
  clear(leaderboardRaceRecordsEl);
  leaderboardPeriodsEl.classList.add("hidden");
  // Do not claim "no records yet" while the first request is still loading;
  // the render functions reveal the empty states once a response says so.
  leaderboardEmpty.classList.add("hidden");
  leaderboardRaceRecordsEl.classList.add("hidden");
  leaderboardRaceEmpty.classList.add("hidden");
  updateLeaderboardInputLimits();
  leaderboardTimezoneNote.textContent = `Inputs use ${browserTimezone()} browser-local time and are converted to UTC ISO instants. Published and scheduled timestamps use UTC. A time after midnight also needs the next day's date — or use the +1H / +5H / +1D buttons.`;
  paintLeaderboardMetadata();
  setLeaderboardStatus("Loading the publication schedules…", false, "loading");
}

async function refreshLeaderboards() {
  if (!owner || leaderboardWriteBusy) return;
  const ticket = ++leaderboardTicket;
  const raceId = leaderboardRaceSelect.value || "dockside";
  const out = await request(
    `/api/admin/leaderboard?raceId=${encodeURIComponent(raceId)}`,
  );
  if (ticket !== leaderboardTicket || !owner) return;
  if (!out.ok) {
    if (out.code === "login_required") {
      showSignIn("Your session ended — sign in again.");
      return;
    }
    setLeaderboardStatus(out.message, true, "error");
    return;
  }
  const next = normalizeLeaderboard(out.data);
  if (!next) {
    setLeaderboardStatus(MESSAGES.server, true, "error");
    return;
  }
  leaderboardState = next;
  paintLeaderboardMetadata();
  renderLeaderboardPeriods(next.periods);
  renderLeaderboardRace(next.raceRecords);
  if (["loading", "error"].includes(leaderboardScheduleStatus.dataset.state)) {
    setLeaderboardStatus(leaderboardEmptyMessage());
  }
}

async function publishLeaderboardNow(board) {
  if (!owner || leaderboardWriteBusy) return;
  const ticket = ++leaderboardTicket;
  const card = leaderboardCards.find((item) => item.dataset.board === board);
  const name = card?.querySelector("b")?.textContent || "This";
  leaderboardWriteBusy = true;
  paintLeaderboardBusy();
  setLeaderboardStatus(
    `Publishing ${name} to the public leaderboard…`,
    false,
    "loading",
  );
  try {
    const out = await request(
      `/api/admin/leaderboard?raceId=${encodeURIComponent(leaderboardRaceSelect.value || "dockside")}`,
      { action: "publish", board },
    );
    if (ticket !== leaderboardTicket || !owner) return;
    if (!out.ok) {
      setLeaderboardStatus(out.message, true, "error");
      return;
    }
    const next = normalizeLeaderboard(out.data, leaderboardState?.periods);
    if (!next) {
      setLeaderboardStatus(MESSAGES.server, true, "error");
      return;
    }
    leaderboardState = next;
    paintLeaderboardMetadata();
    setLeaderboardStatus(
      `${name} is published to the public leaderboard. Owner live records were not changed.`,
    );
  } finally {
    leaderboardWriteBusy = false;
    paintLeaderboardBusy();
  }
}

async function writeLeaderboardSchedule(board, refreshAt, successMessage) {
  if (!owner || leaderboardWriteBusy) return;
  const ticket = ++leaderboardTicket;
  leaderboardWriteBusy = true;
  paintLeaderboardBusy();
  setLeaderboardStatus(
    refreshAt
      ? `Saving the ${board} refresh time…`
      : `Cancelling the ${board} schedule…`,
    false,
    "loading",
  );
  try {
    const out = await request(
      `/api/admin/leaderboard?raceId=${encodeURIComponent(leaderboardRaceSelect.value || "dockside")}`,
      { board, refreshAt },
    );
    if (ticket !== leaderboardTicket || !owner) return;
    if (!out.ok) {
      setLeaderboardStatus(
        out.code === "invalid_input"
          ? "The server rejected that time. Choose a future instant within 366 days and try again."
          : out.message,
        true,
        "error",
      );
      return;
    }
    const next = normalizeLeaderboard(out.data, leaderboardState?.periods);
    if (!next) {
      setLeaderboardStatus(MESSAGES.server, true, "error");
      return;
    }
    leaderboardState = next;
    leaderboardInputDirty = false;
    paintLeaderboardMetadata();
    setLeaderboardStatus(successMessage);
  } finally {
    leaderboardWriteBusy = false;
    paintLeaderboardBusy();
  }
}

function saveLeaderboardCard(card) {
  updateLeaderboardInputLimits();
  const input = card.querySelector("[data-refresh]");
  const refreshAt = localInputToUtc(input?.value);
  if (!refreshAt) {
    setLeaderboardStatus(
      "Choose a valid future date and time in your browser-local timezone.",
      true,
      "error",
    );
    input?.focus();
    return;
  }
  const at = Date.parse(refreshAt);
  const current = Date.now();
  if (at <= current) {
    // The common case: the datetime-local picker leaves the DATE on today while
    // the user sets a time after midnight (e.g. 21:00 + 5h = 02:00), so the
    // chosen instant is actually in the past. Say exactly that and point at
    // the quick-set buttons instead of a generic bounds message.
    setLeaderboardStatus(
      `That time has already passed — the browser clock is ${localInputValue(
        new Date(current),
      ).replace("T", " ")}. If you crossed midnight, also set the date to tomorrow (or use +1H / +5H / +1D below).`,
      true,
      "error",
    );
    input?.focus();
    return;
  }
  if (at > current + LEADERBOARD_MAX_SCHEDULE_MS) {
    setLeaderboardStatus(
      "Choose a time within the next 366 days.",
      true,
      "error",
    );
    input?.focus();
    return;
  }
  void writeLeaderboardSchedule(
    card.dataset.board,
    refreshAt,
    `${card.querySelector("b")?.textContent || "This"} will refresh once at ${fmtUtc(refreshAt)}.`,
  );
}

for (const card of leaderboardCards) {
  card
    .querySelector("[data-publish-now]")
    ?.addEventListener("click", () => {
      void publishLeaderboardNow(card.dataset.board);
    });
  card.querySelector("[data-refresh]")?.addEventListener("input", () => {
    leaderboardInputDirty = true;
    if (leaderboardScheduleStatus.dataset.state !== "loading")
      setLeaderboardStatus(
        "Unsaved time. Choose SAVE on the board you changed.",
      );
  });
  card
    .querySelector("[data-refresh]")
    ?.addEventListener("change", updateLeaderboardInputLimits);
  card
    .querySelector("[data-save]")
    ?.addEventListener("click", () => saveLeaderboardCard(card));
  // Quick-set buttons remove the midnight trap: they always compute a local
  // datetime that is genuinely in the future, so "5 hours later" is one click.
  const quick = document.createElement("div");
  quick.className = "leaderboard-quick";
  quick.setAttribute("role", "group");
  quick.setAttribute("aria-label", "Quick schedule");
  for (const [label, ms] of [
    ["+1H", 3600000],
    ["+5H", 5 * 3600000],
    ["+1D", 86400000],
  ]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "admin-refresh leaderboard-quick-btn";
    btn.textContent = label;
    btn.title = `Set a ${label.slice(1)} schedule from now`;
    btn.addEventListener("click", () => {
      const input = card.querySelector("[data-refresh]");
      if (!input) return;
      input.value = localInputValue(new Date(Date.now() + ms));
      leaderboardInputDirty = true;
      setLeaderboardStatus(
        `Set to ${input.value.replace("T", " ")} (${browserTimezone()}) — choose SAVE on this board.`,
      );
    });
    quick.append(btn);
  }
  card.querySelector("label.ctl")?.after(quick);
  card.querySelector("[data-cancel]")?.addEventListener("click", () => {
    if (!leaderboardState?.schedules?.[card.dataset.board]) return;
    const name = card.querySelector("b")?.textContent || "this board";
    // This is a destructive action (it removes the saved publication time),
    // not "discard my unsaved edit". Make that explicit.
    if (!window.confirm(`Remove the scheduled refresh for ${name}?`)) return;
    void writeLeaderboardSchedule(
      card.dataset.board,
      null,
      `${name} schedule removed.`,
    );
  });
}
leaderboardRaceSelect.addEventListener("change", () => {
  if (!leaderboardWriteBusy) void refreshLeaderboards();
});

async function refreshChart() {
  const out = await request(`/api/admin/activity?days=${nights}`);
  if (out.ok) {
    // Record what is on screen (the click asked for this draw, so it happens
    // either way) or the next poll would rebuild the identical chart.
    changed("chart", [new Date().toDateString(), nights, out.data]);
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
    request("/api/admin/overview"),
    request(`/api/admin/players?sort=${sort}&limit=${PAGE}`),
    request(`/api/admin/visitors?limit=${PAGE}`),
    request(`/api/admin/activity?days=${nights}`),
  ]);
  busy = false;

  // An expired/revoked owner session should return to the sign-in gate rather
  // than leave the dashboard stuck on "Your session ended" notices.
  if ([over, players, visitors, activity].some((out) => out.code === "login_required")) {
    showSignIn("Your session ended — sign in again.");
    return;
  }

  if (!over.ok) {
    statsEl.classList.add("hidden");
    setNotice(playersEmpty, over.message);
    setNotice(visitorsEmpty, over.message);
    clear(chartSvg);
    setNotice(chartEmpty, over.message);
    forget("stats", "players", "visitors", "chart");
    return;
  }
  statsEl.classList.remove("hidden");
  if (changed("stats", over.data)) renderStats(over.data);
  // The server sweeps at most once a quarter-hour and only answers with this field
  // on the poll that removed something, so this line is a one-time report.
  const purged = over.data.suspendedPurged;
  if (purged && Number.isSafeInteger(purged.deleted) && purged.deleted > 0) {
    sayAction(
      `${purged.deleted} account${purged.deleted === 1 ? "" : "s"} deleted: on hold for over 7 days.`,
    );
  }

  if (players.ok) {
    const items = players.data.items ?? [];
    // A read that started before a suspend landed must not undo the state the owner
    // just asked for; the action re-reads once it settles.
    if (
      !actionBusy &&
      changed("players", [items, players.data.total ?? 0, sort])
    ) {
      renderPlayers(items, players.data.total ?? 0);
    }
  } else {
    resetRoster();
    clear(playersBody);
    forget("players");
    setNotice(playersEmpty, players.message);
  }

  if (visitors.ok) {
    const items = visitors.data.items ?? [];
    if (changed("visitors", [items, visitors.data.total ?? 0])) {
      renderVisitors(items, visitors.data.total ?? 0);
    }
  } else {
    clear(visitorsBody);
    forget("visitors");
    setNotice(visitorsEmpty, visitors.message);
  }

  if (activity.ok) {
    // A new calendar day moves the buckets even when no event arrived, so the
    // date belongs in what counts as a change.
    if (changed("chart", [new Date().toDateString(), nights, activity.data])) {
      renderChart({ days: nights, ...activity.data });
    }
  } else {
    clear(chartSvg);
    clear(chartLegend);
    forget("chart");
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
  if (!access || typeof access !== "object") return;
  ctlMaintenance.checked = access.maintenance === true;
  ctlSignups.checked = access.signupsOpen !== false;
}

function numberInput(input, min, max, fallback) {
  const value = Number(input.value);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(value, min), max);
}

async function loadControls() {
  const out = await request("/api/status");
  if (!out.ok) {
    ctlNote.textContent = out.message;
    ctlNote.classList.add("admin-error");
    return;
  }
  ctlNote.classList.remove("admin-error");
  const tuning = out.data.tuning ?? {};
  paintAccess(out.data.access);
  ctlReward.value = String(tuning.rewardMultiplier ?? 1);
  ctlTraffic.value = String(tuning.trafficScale ?? 1);
  ctlWeather.value = ["clear", "rain", "snow"].includes(tuning.weather)
    ? tuning.weather
    : "clear";
  ctlNote.textContent =
    `Live now: reward ×${tuning.rewardMultiplier ?? 1}, traffic ` +
    `×${tuning.trafficScale ?? 1}, ` +
    `weather ${String(tuning.weather ?? "clear").toUpperCase()}` +
    `${out.data.access?.maintenance === true ? ", grid CLOSED for drivers" : ""}.`;
}

async function applyControls() {
  ctlApply.disabled = true;
  ctlNote.textContent = "Sending…";
  ctlNote.classList.remove("admin-error");
  const out = await request("/api/admin/settings", {
    access: {
      maintenance: ctlMaintenance.checked,
      signupsOpen: ctlSignups.checked,
    },
    tuning: {
      rewardMultiplier: numberInput(ctlReward, 0, 5, 1),
      trafficScale: numberInput(ctlTraffic, 0, 2, 1),
      weather: ctlWeather.value,
    },
  });
  ctlApply.disabled = false;
  if (!out.ok) {
    ctlNote.textContent = out.message;
    ctlNote.classList.add("admin-error");
    return;
  }
  const tuning = out.data.tuning ?? {};
  paintAccess(out.data.access);
  ctlNote.textContent =
    "Saved. A driver picks it up when their session loads — " +
    `reward ×${tuning.rewardMultiplier}, traffic ×${tuning.trafficScale}, ` +
    `weather ${String(tuning.weather).toUpperCase()}.`;
}

// ── player actions ──────────────────────────────────────────────────────────
// This line owns the result of an action. renderPlayers writes the row count to
// #playersNote and never touches it, so a confirmation survives the next poll
// instead of being erased a frame after it appeared.
function sayAction(text, bad) {
  playersActionText.textContent = text;
  playersAction.classList.remove("hidden");
  playersAction.classList.toggle("is-bad", !!bad);
}

function setUndo(entry) {
  undoAction = entry;
  playersUndo.classList.toggle("hidden", !entry);
}

function rosterRowFor(id) {
  return roster.find((row) => row.id === id) || null;
}

// The state the action asked for, not the state the response happens to carry: a
// response without `state` used to report a suspend as "now active".
const heldAfter = (actionName) => actionName === "suspend";

// A running game only learns its session was ended on its next keep-alive, which
// is 10s (HEARTBEAT_MS in auth-open.js). Without this the owner watches the car keep
// driving and reads a landed action as a dead button.
const KICK_NOTE = " They reach the sign-in screen within 10 seconds.";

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
    if (card) put(card, state === "suspended" ? "ON HOLD" : "ACTIVE");
  }
}

async function controlPlayer(id, username, actionName) {
  if (actionBusy) return;
  const row = rosterRowFor(id);
  const before = row
    ? row.state
    : detailPlayer && detailPlayer.id === id
      ? detailPlayer.state
      : null;
  const asksState = actionName !== "signout";
  actionBusy = true;
  setUndo(null);
  if (asksState)
    applyLocalState(id, heldAfter(actionName) ? "suspended" : "active");
  sayAction(
    asksState
      ? `${username} → ${heldAfter(actionName) ? "ON HOLD" : "ACTIVE"}…`
      : `Ending ${username}'s live sessions…`,
  );

  const out = await request("/api/admin/player", {
    playerId: id,
    action: actionName,
  });
  actionBusy = false;
  if (!out.ok) {
    if (asksState && before !== null) applyLocalState(id, before);
    sayAction(out.message, true);
    return;
  }
  if (asksState) {
    const held = heldAfter(actionName);
    const ended = out.data.sessionsRevoked ?? 0;
    sayAction(
      `${username} is now ${held ? "on hold" : "active"}.` +
        (held
          ? ` Ended ${ended} live session(s). Reinstating within 7 days keeps the account; ` +
            "an account left on hold that long is deleted."
          : "") +
        (held && ended > 0 ? KICK_NOTE : ""),
    );
    setUndo({ id, username, action: held ? "reinstate" : "suspend" });
  } else {
    const ended = out.data.revoked ?? 0;
    sayAction(
      `Signed ${username} out of ${ended} live session(s).` +
        (ended > 0 ? KICK_NOTE : "") +
        (out.data.capped
          ? " More than the read window was found — run it again to sweep the rest."
          : ""),
    );
  }
  forget("players");
  refresh();
}

playersUndo.addEventListener("click", () => {
  const entry = undoAction;
  if (!entry) return;
  setUndo(null);
  controlPlayer(entry.id, entry.username, entry.action);
});

// ── per-driver detail ───────────────────────────────────────────────────────
function statCard(label, value) {
  const card = document.createElement("div");
  card.className = "admin-stat";
  card.dataset.stat = label.toLowerCase().replace(/\s+/g, "-");
  const b = document.createElement("b");
  b.textContent = value;
  const s = document.createElement("span");
  s.textContent = label.toUpperCase();
  card.append(b, s);
  return card;
}

// The drawer carries the same controls as the row, in normal flow at the top of the
// record. Keyed like the roster so a poll refreshing the race list cannot rebuild
// the button the owner is pressing.
let detailActsKey = null;

function paintDetailActs(player) {
  const key = JSON.stringify([
    player.id,
    player.admin === true,
    player.state === "suspended",
  ]);
  if (detailActsKey === key) return;
  detailActsKey = key;
  clear(detailActs);
  const who = document.createElement("span");
  who.className = "admin-detail-who";
  if (player.admin === true) {
    who.textContent =
      "Your own account — the owner seat cannot be held or signed out from here.";
    detailActs.append(who);
    return;
  }
  const held = player.state === "suspended";
  who.textContent = held
    ? "ON HOLD · cannot sign in, and every live session has ended"
    : "ACTIVE · can sign in and race";
  detailActs.append(
    who,
    act(held ? "REINSTATE" : "SUSPEND", "warn", () =>
      controlPlayer(player.id, player.username, held ? "reinstate" : "suspend"),
    ),
    act("SIGN OUT", "", () =>
      controlPlayer(player.id, player.username, "signout"),
    ),
  );
}

function renderDetail(data) {
  const player = data.player ?? {};
  detailPlayer = player;
  paintDetailActs(player);
  clear(detailStats);
  const cards = [
    statCard("Visits", num(player.visits)),
    statCard("Races", num(player.races)),
    statCard("Total play time", fmtDuration(player.play_ms)),
    statCard("State", player.state === "suspended" ? "ON HOLD" : "ACTIVE"),
    statCard("Joined", fmtDate(player.created_at)),
    statCard("Last seen", fmtAgo(player.last_seen_at)),
  ];
  // Only accounts that gave one: a name has been required since this field shipped,
  // so an empty card means the driver joined before that and is not a data fault.
  if (typeof player.real_name === "string" && player.real_name) {
    cards.unshift(statCard("Real name", player.real_name));
  }
  if (typeof player.phone === "string" && player.phone) {
    cards.unshift(statCard("Phone", player.phone));
  }
  detailStats.append(...cards);
  detailNote.textContent = `Device: ${player.last_device || "—"}`;

  clear(detailRacesBody);
  const races = data.races ?? [];
  if (!races.length) {
    setNotice(detailRacesEmpty, "");
  } else {
    detailRacesEmpty.classList.add("hidden");
    for (const race of races) {
      const tr = document.createElement("tr");
      tr.append(
        cell(race.race_id || "race", "name"),
        cell(fmtTime(race.recorded_at), "admin-ts"),
        cell(fmtLap(race.run_ms), "num"),
        cell(
          Number.isSafeInteger(race.finish_pos) && race.finish_pos > 0
            ? `P${race.finish_pos}`
            : "—",
          "num",
        ),
      );
      detailRacesBody.append(tr);
    }
  }

  clear(detailSessionsBody);
  for (const session of data.sessions ?? []) {
    const tr = document.createElement("tr");
    tr.append(
      cell(fmtTime(session.created_at), "admin-ts"),
      cell(fmtTime(session.expires_at), "admin-ts"),
      cell(
        session.revoked_at
          ? `signed out ${fmtTime(session.revoked_at)}`
          : "live",
      ),
    );
    detailSessionsBody.append(tr);
  }
}

async function refreshDetail(playerId) {
  const out = await request(
    `/api/admin/player?playerId=${encodeURIComponent(playerId)}`,
  );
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
  detailNote.textContent = "Loading…";
  clear(detailRacesBody);
  clear(detailSessionsBody);
  detailEl.classList.remove("hidden");
  // The record sits below the roster, so opening it from a row near the top has to
  // bring it into view or the click reads as having done nothing.
  detailEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
  refreshDetail(playerId);
}

$("detailClose").addEventListener("click", () => {
  detailFor = null;
  detailPlayer = null;
  detailActsKey = null;
  clear(detailActs);
  detailEl.classList.add("hidden");
});

// ── entry ───────────────────────────────────────────────────────────────────
function startAutoRefresh() {
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    if (!document.hidden && !busy) refresh();
  }, REFRESH_MS);
}

function showDashboard(user) {
  owner = user;
  resetRoster();
  clear(playersBody);
  clear(visitorsBody);
  forget("stats", "players", "visitors", "chart");
  detailFor = null;
  detailPlayer = null;
  detailActsKey = null;
  clear(detailActs);
  detailEl.classList.add("hidden");
  setUndo(null);
  playersAction.classList.add("hidden");
  resetLeaderboardDashboard();
  signInEl.classList.add("hidden");
  shellEl.classList.remove("hidden");
  adminWho.textContent = `Signed in as ${user.username}`;
  clearBadge();
  startAutoRefresh();
  void refreshLeaderboards();
  refresh();
  loadControls();
}

function showSignIn(message) {
  owner = null;
  leaderboardTicket += 1;
  leaderboardState = null;
  leaderboardWriteBusy = false;
  leaderboardInputDirty = false;
  if (timer) clearInterval(timer);
  timer = null;
  actionBusy = false;
  setUndo(null);
  playersAction.classList.add("hidden");
  shellEl.classList.add("hidden");
  signInEl.classList.remove("hidden");
  const notice = message || "Enter the owner name and password to continue.";
  ownerMsg.textContent = notice;
  ownerMsg.classList.remove("is-good");
  ownerMsg.classList.toggle("is-bad", !!message);
  $("ownerUser").focus();
}

function setBusy(state) {
  ownerSubmit.disabled = state;
  ownerSubmitLabel.textContent = state ? "CHECKING…" : "OPEN DASHBOARD";
}

async function authenticate(username, password) {
  const out = await request("/api/login", { username, password });
  if (!out?.ok)
    return out || { ok: false, code: "server", message: MESSAGES.server };
  // Accept both the normalized portal shape and the direct Railway login shape.
  const user = out.data?.user || out.user;
  if (!isUser(user)) return { ok: false, message: MESSAGES.server };
  // A valid password for a non-owner account is still not a key to this room.
  // The empty object makes this a POST; the portal revokes a session on POST only.
  if (user.admin !== true) {
    await request("/api/logout", {});
    return { ok: false, message: "That account is not the site owner." };
  }
  return { ok: true, user };
}

ownerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  authAttempt += 1;
  const username = $("ownerUser").value.trim();
  const password = $("ownerPass").value;
  if (!username || !password) {
    ownerMsg.textContent = "Enter the owner name and password.";
    ownerMsg.classList.add("is-bad");
    return;
  }
  busy = true;
  setBusy(true);
  let out;
  try {
    out = await authenticate(username, password);
  } catch {
    out = { ok: false, code: "network", message: MESSAGES.network };
  } finally {
    busy = false;
    setBusy(false);
  }
  if (out?.ok) {
    // Reveal the authenticated shell before its secondary panels begin loading.
    // A panel-specific initialization problem must not make a valid owner login
    // look like a rejected password.
    $("ownerPass").value = "";
    owner = out.user;
    signInEl.classList.add("hidden");
    shellEl.classList.remove("hidden");
    try {
      showDashboard(out.user);
    } catch (error) {
      console.error("Owner dashboard initialization failed", error);
      adminWho.textContent = `Signed in as ${out.user.username}`;
      startAutoRefresh();
      void refresh();
    }
    return;
  }
  // Keep the failure visible even if an older gateway response omits its
  // friendly message. The owner should never be left with a button that only
  // appears to do nothing after the request has completed.
  showSignIn(out.message || MESSAGES[out.code] || MESSAGES.server);
});

// The hosted page carries a platform badge pinned to the bottom-right corner above
// every layer, and it takes the click. Anything under it is dead however it is
// styled, so its footprint is measured and kept clear — but where the clearance
// goes depends on the room available. A wide column gives up a right-hand lane.
// A narrow one cannot: the roster has already reflowed into cards there, and
// stealing 165px from a phone would squeeze the controls back out of reach, so
// only the action row keeps the lane and the rest of the card uses the width.
function clearBadge() {
  const badge = document.getElementById("qoder-sites-watermark");
  if (!badge) {
    shellEl.style.removeProperty("--badge-gutter");
    shellEl.style.removeProperty("--badge-lane");
    return;
  }
  const box = badge.getBoundingClientRect();
  const bodyWidth = document.body.clientWidth;
  const maxWidth = parseFloat(getComputedStyle(shellEl).maxWidth) || bodyWidth;
  const shellWidth = Math.min(maxWidth, bodyWidth);
  const shellRight = (bodyWidth - shellWidth) / 2 + shellWidth;
  const lane =
    box.width > 0 && shellRight > box.left - 8
      ? Math.ceil(box.width + (window.innerWidth - box.right) + 8)
      : 0;
  const wide = bodyWidth >= 900;
  shellEl.style.setProperty("--badge-gutter", `${wide ? lane : 0}px`);
  shellEl.style.setProperty("--badge-lane", `${wide ? 0 : lane}px`);
}

clearBadge();
window.addEventListener("resize", clearBadge);
// The badge is appended to <html> after this module runs, so waiting for it is the
// only way to measure it at all.
new MutationObserver(clearBadge).observe(document.documentElement, {
  childList: true,
});

// Theme. The inline script in admin.html already chose this visit's mode before
// the first paint, so nothing here decides it — it only mirrors the choice onto
// the button and keeps the label honest when the operating system changes its
// mind while the dashboard is open.
const THEME_KEY = "apex.portal.theme";
const lightQuery = matchMedia("(prefers-color-scheme: light)");

function themeMode() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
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
  const next = mode === "light" ? "dark" : "light";
  themeBtn.textContent = next.toUpperCase();
  themeBtn.setAttribute("aria-label", `Switch to the ${next} dashboard`);
}

function applyTheme(mode, remember) {
  if (mode === "light") document.documentElement.dataset.theme = "light";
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

themeBtn.addEventListener("click", () => {
  applyTheme(themeMode() === "light" ? "dark" : "light", true);
});

// Only while nothing is stored does the page keep following the system. The
// moment the owner picks a side, that pick wins and survives a reload.
lightQuery.addEventListener("change", (event) => {
  if (storedTheme()) return;
  applyTheme(event.matches ? "light" : "dark", false);
});

$("adminRefresh").addEventListener("click", () => {
  refresh();
});

$("ctlApply").addEventListener("click", () => applyControls());

$("adminSignOut").addEventListener("click", () => {
  const button = $("adminSignOut");
  button.disabled = true;
  request("/api/logout", {}).finally(() => {
    location.reload();
  });
});

for (const button of sortButtons) {
  button.addEventListener("click", () => {
    sort = button.dataset.sort === "newest" ? "newest" : "last_seen";
    for (const other of sortButtons) {
      other.classList.toggle("is-on", other === button);
      other.setAttribute("aria-pressed", String(other === button));
    }
    refresh();
  });
}

for (const button of nightButtons) {
  button.addEventListener("click", () => {
    nights = Number(button.dataset.days) || 14;
    // The pin belongs to a window; a different window is a different question.
    pinnedAt = null;
    for (const other of nightButtons) {
      other.classList.toggle("is-on", other === button);
      other.setAttribute("aria-pressed", String(other === button));
    }
    refreshChart();
  });
}

// One delegated set of listeners on the SVG itself: the columns are rebuilt on
// every draw, so per-column handlers would either leak or need tearing down.
function dayIndexAt(target) {
  const band = target instanceof Element ? target.closest("[data-day]") : null;
  return band ? Number(band.getAttribute("data-day")) : -1;
}

chartSvg.addEventListener("pointermove", (event) => {
  const index = dayIndexAt(event.target);
  if (index < 0) hideTip();
  else showTip(index, event.clientX, event.clientY);
});
chartSvg.addEventListener("pointerleave", hideTip);
chartSvg.addEventListener("click", (event) => {
  const index = dayIndexAt(event.target);
  if (index >= 0) pinDay(index);
});
chartSvg.addEventListener("keydown", (event) => {
  const count = chartCols.length;
  if (!count) return;
  const current =
    pinnedAt === null ? -1 : chartCols.findIndex((col) => col.at === pinnedAt);
  let next = null;
  if (event.key === "ArrowRight")
    next = current < 0 ? count - 1 : Math.min(count - 1, current + 1);
  else if (event.key === "ArrowLeft")
    next = current < 0 ? count - 1 : Math.max(0, current - 1);
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = count - 1;
  else if (event.key === "Escape") {
    clearPin();
    event.preventDefault();
    return;
  } else if (event.key === "Enter" || event.key === " ")
    next = current < 0 ? count - 1 : current;
  if (next === null) return;
  event.preventDefault();
  // pinDay toggles, so stepping onto the already-pinned day must not unpin it.
  if (chartCols[next].at !== pinnedAt) pinDay(next);
});
chartSvg.addEventListener("blur", hideTip);

for (const [key, button] of Object.entries(chartTools)) {
  button.classList.toggle("is-on", chartPrefs[key]);
  button.setAttribute("aria-pressed", String(chartPrefs[key]));
  button.addEventListener("click", () => {
    chartPrefs[key] = !chartPrefs[key];
    button.classList.toggle("is-on", chartPrefs[key]);
    button.setAttribute("aria-pressed", String(chartPrefs[key]));
    try {
      localStorage.setItem(CHART_PREFS_KEY, JSON.stringify(chartPrefs));
    } catch {
      // A full or blocked store only costs the preference surviving a reload.
    }
    drawChart();
  });
}

$("chartExport").addEventListener("click", () => {
  if (chartCols.length) exportChartCsv();
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden || shellEl.classList.contains("hidden")) return;
  if (!busy) refresh();
});

// Every visit to this page starts at the password box. Nothing is inferred from a
// cookie left behind by an earlier session.
const statusAttempt = authAttempt;
const status = await request("/api/status");
// The status request can finish after the owner has already submitted. Never let
// that late startup response erase a login error or hide a newly opened dashboard.
if (statusAttempt === authAttempt && !owner && !busy) {
  if (!status.ok)
    showSignIn(status.message || MESSAGES[status.code] || MESSAGES.server);
}
