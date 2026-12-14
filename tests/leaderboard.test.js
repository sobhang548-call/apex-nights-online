import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import {
  formatLeaderboardTime, formatPlayTime, LeaderboardDialog,
  normalizeLeaderboard, normalizeLeaderboardRaces,
} from '../src/leaderboard-ui.js';
import { RACES, RACE_BY_ID } from '../src/data.js';
import {
  validateLeaderboardBoard, validateLeaderboardLimit,
  validateLeaderboardOffset, validateLeaderboardUsername,
} from '../functions/leaderboard.mjs';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'three') return { url: new URL('../vendor/three.module.min.js', import.meta.url).href, shortCircuit: true };
    if (specifier === 'three/addons/utils/BufferGeometryUtils.js') {
      return { url: new URL('../vendor/addons/utils/BufferGeometryUtils.js', import.meta.url).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { RaceManager } = await import('../src/game/race.js');
const { OnlineRace } = await import('../src/game/online-race.js');

const PUBLISHED_AT = '2026-11-27T12:00:00.000Z';
const playResponse = (entries = [{ rank: 1, username: 'NightDriver', playMs: 12_336_000 }], extra = {}) => ({
  ok: true,
  data: { ok: true, board: 'play_time', publishedAt: PUBLISHED_AT, nextRefreshAt: null, entries, ...extra },
});
const raceResponse = (entries = [{ rank: 1, username: 'NightDriver', averageMs: 45_123, raceCount: 25 }], extra = {}) => ({
  ok: true,
  data: { ok: true, board: 'race_average', publishedAt: PUBLISHED_AT, nextRefreshAt: null, entries, ...extra },
});
const raceHistory = (offset = 0) => {
  const races = Array.from({ length: Math.min(20, 25 - offset) }, (_, index) => ({
    raceId: RACES[(offset + index) % RACES.length].id,
    runMs: 40_000 + (offset + index) * 1_000,
    finishPos: (offset + index) % 4 + 1,
    recordedAt: new Date(Date.parse(PUBLISHED_AT) - (offset + index) * 60_000).toISOString(),
  }));
  return {
    ok: true,
    data: {
      ok: true, username: 'NightDriver', averageMs: 45_123, raceCount: 25,
      total: 25, offset, limit: 20, publishedAt: PUBLISHED_AT, races,
    },
  };
};

test('leaderboard APIs accept only the two boards and bounded pagination', () => {
  assert.equal(validateLeaderboardBoard(undefined), 'play_time');
  assert.equal(validateLeaderboardBoard('race_average'), 'race_average');
  assert.throws(() => validateLeaderboardBoard('dockside'), { code: 'invalid_input' });
  assert.equal(validateLeaderboardLimit(undefined), 20);
  assert.equal(validateLeaderboardLimit('20'), 20);
  assert.throws(() => validateLeaderboardLimit('21'), { code: 'invalid_input' });
  assert.throws(() => validateLeaderboardLimit('1.5'), { code: 'invalid_input' });
  assert.equal(validateLeaderboardOffset(undefined), 0);
  assert.equal(validateLeaderboardOffset('1000000'), 1000000);
  assert.throws(() => validateLeaderboardOffset('1000001'), { code: 'invalid_input' });
  assert.equal(validateLeaderboardUsername('night_driver'), 'night_driver');
  assert.throws(() => validateLeaderboardUsername('<img>'), { code: 'invalid_input' });
});

test('board and history normalizers preserve the published snapshot and reject malformed data', () => {
  assert.equal(formatLeaderboardTime(45_123), '00:45.123');
  assert.equal(formatLeaderboardTime(3_600_000), '60:00.000');
  assert.equal(formatLeaderboardTime(Number.NaN), '--:--.---');
  assert.equal(formatPlayTime(12_336_000), '03:25:36');
  assert.equal(formatPlayTime(90_000_000), '25:00:00');
  assert.equal(formatPlayTime(-1), '--:--:--');
  assert.deepEqual(normalizeLeaderboard(playResponse().data, 'play_time'), {
    publishedAt: PUBLISHED_AT,
    nextRefreshAt: null,
    entries: [{ rank: 1, username: 'NightDriver', playMs: 12_336_000 }],
  });
  assert.deepEqual(normalizeLeaderboard(raceResponse().data, 'race_average').entries, [
    { rank: 1, username: 'NightDriver', averageMs: 45_123, raceCount: 25 },
  ]);
  assert.equal(normalizeLeaderboardRaces(raceHistory().data, 'NightDriver').races.length, 20);
  assert.throws(() => normalizeLeaderboard(playResponse().data, 'race_average'), /Invalid leaderboard/);
  assert.throws(() => normalizeLeaderboard(playResponse([{ rank: 0, username: 'Driver', playMs: 1 }]).data, 'play_time'), /Invalid leaderboard/);
  assert.throws(() => normalizeLeaderboard(playResponse([{ rank: 1, username: '<img>', playMs: 1 }]).data, 'play_time'), /Invalid leaderboard/);
  assert.throws(() => normalizeLeaderboard(raceResponse([{ rank: 1, username: 'Driver', averageMs: 45_123, raceCount: 2 }]).data, 'race_average'), /Invalid leaderboard/);
  const badHistory = raceHistory().data;
  badHistory.races[0].raceId = 'unknown-event';
  assert.throws(() => normalizeLeaderboardRaces(badHistory, 'NightDriver'), /Invalid race history/);
  assert.throws(() => normalizeLeaderboardRaces(raceHistory().data, 'OtherDriver'), /Invalid race history/);
});

class FakeClassList {
  constructor() { this.values = new Set(); }
  add(...names) { names.forEach((name) => this.values.add(name)); }
  remove(...names) { names.forEach((name) => this.values.delete(name)); }
  contains(name) { return this.values.has(name); }
  toggle(name, force = !this.contains(name)) {
    if (force) this.add(name);
    else this.remove(name);
    return force;
  }
}

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.classList = new FakeClassList();
    this.listeners = new Map();
    this._text = '';
    this.disabled = false;
    this.isConnected = true;
    this.inert = false;
    this.tabIndex = -1;
    this.dataset = {};
    this.attributes = new Map();
  }
  set textContent(value) { this.replaceChildren(); this._text = String(value); }
  get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
  set className(value) { this.classList.values = new Set(String(value).split(/\s+/).filter(Boolean)); }
  get className() { return [...this.classList.values].join(' '); }
  set ariaLabel(value) { this.setAttribute('aria-label', value); }
  get ariaLabel() { return this.getAttribute('aria-label'); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
  }
  fire(type, extra = {}) {
    const event = {
      currentTarget: this, target: this, shiftKey: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      ...extra,
    };
    for (const handler of this.listeners.get(type) || []) handler(event);
    return event;
  }
  click() { this.fire('click'); }
  focus() { this.ownerDocument.activeElement = this; }
  appendChild(child) {
    child.parentElement = this;
    child.ownerDocument = this.ownerDocument;
    child.isConnected = true;
    this.children.push(child);
    this._text = '';
    return child;
  }
  append(...children) { children.forEach((child) => this.appendChild(child)); }
  replaceChildren(...children) {
    this.children.forEach((child) => { child.parentElement = null; child.isConnected = false; });
    this.children = [];
    this._text = '';
    children.forEach((child) => this.appendChild(child));
  }
  querySelectorAll(selector) {
    if (selector !== 'button') return [];
    return this.children.flatMap((child) => [
      ...(child.tagName === 'BUTTON' ? [child] : []), ...child.querySelectorAll(selector),
    ]);
  }
  getClientRects() {
    let node = this;
    while (node) {
      if (node.disabled || node.classList.contains('hidden')) return [];
      node = node.parentElement;
    }
    return [{}];
  }
  closest(selector) {
    if (selector === '.screen' && this.classList.contains('screen')) return this;
    return this.parentElement?.closest(selector) || null;
  }
  set innerHTML(value) { throw new Error(`Unsafe HTML write: ${value}`); }
}

function dialogFixture(handler) {
  const elements = new Map();
  const make = (id, tag = 'div', classes = '') => {
    const element = new FakeElement(tag);
    if (classes) element.className = classes;
    elements.set(id, element);
    return element;
  };
  const doc = {
    activeElement: null,
    listeners: new Map(),
    getElementById: (id) => elements.get(id) || null,
    createElement(tag) {
      const element = new FakeElement(tag);
      element.ownerDocument = doc;
      return element;
    },
    addEventListener(type, handler) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(handler);
    },
    fire(type, extra = {}) {
      const event = { shiftKey: false, preventDefault() {}, stopPropagation() {}, ...extra };
      for (const handler of this.listeners.get(type) || []) handler(event);
      return event;
    },
  };
  for (const element of elements.values()) element.ownerDocument = doc;
  const root = make('leaderboardScreen', 'div', 'screen hidden');
  const auth = make('authGate', 'div', 'screen');
  const menu = make('menuScreen', 'div', 'screen hidden');
  const authButton = make('btnGateLeaderboard', 'button');
  const menuButton = make('btnMenuLeaderboard', 'button');
  const close = make('leaderboardClose', 'button');
  const tabPlay = make('leaderboardTabPlay', 'button');
  const tabRace = make('leaderboardTabRace', 'button');
  const tablist = make('leaderboardTabs', 'div');
  tabPlay.dataset.board = 'play_time';
  tabRace.dataset.board = 'race_average';
  tablist.append(tabPlay, tabRace);
  const panel = make('leaderboardPanel', 'div');
  const columns = make('leaderboardColumns', 'div');
  const rows = make('leaderboardRows', 'ol', 'hidden');
  const loading = make('leaderboardLoading', 'div', 'leaderboard-state');
  const empty = make('leaderboardEmpty', 'div', 'leaderboard-state hidden');
  const error = make('leaderboardError', 'div', 'leaderboard-state hidden');
  const errorText = make('leaderboardErrorText', 'span');
  const retry = make('leaderboardRetry', 'button');
  error.append(errorText, retry);
  panel.append(columns, rows, loading, empty, error);
  const history = make('leaderboardHistory', 'section', 'leaderboard-history hidden');
  const historyClose = make('leaderboardHistoryClose', 'button');
  const historyRows = make('leaderboardHistoryRows', 'ol', 'hidden');
  const historyLoading = make('leaderboardHistoryLoading', 'div', 'leaderboard-state');
  const historyEmpty = make('leaderboardHistoryEmpty', 'div', 'leaderboard-state hidden');
  const historyError = make('leaderboardHistoryError', 'div', 'leaderboard-state hidden');
  const historyErrorText = make('leaderboardHistoryErrorText', 'span');
  const historyRetry = make('leaderboardHistoryRetry', 'button');
  const historyPrev = make('leaderboardHistoryPrev', 'button');
  const historyNext = make('leaderboardHistoryNext', 'button');
  historyError.append(historyErrorText, historyRetry);
  history.append(historyClose, historyRows, historyLoading, historyEmpty, historyError, historyPrev, historyNext);
  const foot = make('leaderboardFoot', 'div');
  const refresh = make('leaderboardRefresh', 'button');
  foot.append(refresh);
  root.append(close, tablist, panel, history, foot);
  for (const id of [
    'leaderboardBoardNote', 'leaderboardUpdated', 'leaderboardSchedule', 'leaderboardStatus',
    'leaderboardHistoryTitle', 'leaderboardHistorySummary', 'leaderboardHistoryStatus',
  ]) make(id);
  for (const element of elements.values()) element.ownerDocument = doc;
  authButton.parentElement = auth;
  menuButton.parentElement = menu;
  const calls = [];
  const dialog = new LeaderboardDialog({
    document: doc,
    request: async (path) => {
      calls.push(path);
      return handler(path, calls.length);
    },
  });
  return {
    dialog, doc, elements, calls, auth, menu, authButton, menuButton, close, refresh,
    tabPlay, tabRace, rows, history, historyClose, historyRows, historyPrev, historyNext,
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
const hidden = (element) => element.classList.contains('hidden');

test('both public entry points open Play Time without fetching before a click', async () => {
  const f = dialogFixture(() => playResponse());
  assert.deepEqual(f.calls, []);
  f.authButton.focus();
  f.authButton.click();
  await flush();
  assert.deepEqual(f.calls, ['/api/leaderboard?board=play_time&limit=20']);
  assert.equal(hidden(f.elements.get('leaderboardScreen')), false);
  assert.equal(f.auth.inert, true);
  assert.equal(f.doc.activeElement, f.close);
  assert.equal(f.tabPlay.getAttribute('aria-selected'), 'true');
  assert.equal(f.tabPlay.tabIndex, 0);
  assert.equal(f.tabRace.tabIndex, -1);
  const row = f.rows.children[0];
  assert.deepEqual(row.children.map((node) => node.textContent), ['01', 'NightDriver', '03:25:36']);
  assert.deepEqual(row.children.map((node) => node.ariaLabel), ['Rank 1', 'Driver NightDriver', 'Play time 03:25:36']);
  assert.match(f.elements.get('leaderboardUpdated').textContent, /^PUBLISHED /);
  f.close.click();
  assert.equal(f.doc.activeElement, f.authButton);
  assert.equal(f.auth.inert, false);
  await f.dialog.open(f.menuButton);
  assert.equal(f.menu.inert, true);
  f.dialog.close();
  assert.equal(f.menu.inert, false);
});

test('Race Average shows lower-is-better values, counts, and player-reported history controls', async () => {
  const f = dialogFixture((path) => path.includes('race_average') ? raceResponse() : playResponse());
  await f.dialog.open(f.authButton);
  f.tabRace.click();
  await flush();
  assert.deepEqual(f.calls[1], '/api/leaderboard?board=race_average&limit=20');
  assert.equal(f.tabRace.getAttribute('aria-selected'), 'true');
  assert.equal(f.tabPlay.getAttribute('aria-selected'), 'false');
  assert.equal(f.elements.get('leaderboardPanel').getAttribute('aria-labelledby'), 'leaderboardTabRace');
  assert.equal(f.rows.ariaLabel, 'Race Average leaders');
  assert.match(f.elements.get('leaderboardBoardNote').textContent, /LOWER IS BETTER/);
  assert.match(f.elements.get('leaderboardBoardNote').textContent, /PLAYER-REPORTED/);
  const row = f.rows.children[0];
  assert.equal(row.classList.contains('race-board'), true);
  assert.equal(row.children.length, 4);
  assert.equal(row.children[2].textContent, '00:45.123');
  assert.equal(row.children[3].tagName, 'BUTTON');
  assert.equal(row.children[3].textContent, '25 RUNS');
  assert.equal(row.children[3].ariaLabel, 'View all 25 recorded career races for NightDriver');
  f.dialog.close();
});

test('leaderboard tabs support arrow, Home, and End keyboard selection', async () => {
  const f = dialogFixture((path) => path.includes('race_average') ? raceResponse() : playResponse());
  await f.dialog.open(f.authButton);
  f.tabPlay.fire('keydown', { code: 'ArrowRight' });
  await flush();
  assert.equal(f.tabRace.getAttribute('aria-selected'), 'true');
  assert.equal(f.doc.activeElement, f.tabRace);
  f.tabRace.fire('keydown', { code: 'Home' });
  await flush();
  assert.equal(f.tabPlay.getAttribute('aria-selected'), 'true');
  assert.equal(f.doc.activeElement, f.tabPlay);
  f.tabPlay.fire('keydown', { code: 'End' });
  await flush();
  assert.equal(f.tabRace.getAttribute('aria-selected'), 'true');
  assert.equal(f.doc.activeElement, f.tabRace);
  assert.equal(f.calls.filter((path) => path.includes('board=race_average')).length, 2);
  f.dialog.close();
});

test('race history exposes every result through bounded pages of twenty', async () => {
  const f = dialogFixture((path) => {
    if (path.startsWith('/api/leaderboard/races')) return raceHistory(Number(new URL(path, 'https://site.test').searchParams.get('offset') || 0));
    return path.includes('race_average') ? raceResponse() : playResponse();
  });
  await f.dialog.open(f.authButton);
  f.tabRace.click();
  await flush();
  f.rows.children[0].children[3].click();
  await flush();
  assert.equal(hidden(f.history), false);
  assert.match(f.elements.get('leaderboardHistoryTitle').textContent, /NIGHTDRIVER/);
  assert.match(f.elements.get('leaderboardHistorySummary').textContent, /00:45\.123 AVERAGE/);
  assert.match(f.elements.get('leaderboardHistorySummary').textContent, /25 RECORDED RACES/);
  assert.match(f.elements.get('leaderboardHistorySummary').textContent, /PLAYER-REPORTED/);
  const historyButton = f.rows.children[0].children[3];
  assert.equal(f.historyRows.children.length, 20);
  assert.equal(f.historyRows.children[0].children[0].textContent, RACES[0].name);
  assert.equal(f.historyRows.children[0].children[1].textContent, '00:40.000');
  assert.equal(f.elements.get('leaderboardHistoryStatus').textContent, 'RACES 1–20 OF 25');
  assert.equal(f.historyPrev.disabled, true);
  assert.equal(f.historyNext.disabled, false);
  f.historyNext.click();
  await flush();
  assert.equal(f.historyRows.children.length, 5);
  assert.equal(f.elements.get('leaderboardHistoryStatus').textContent, 'RACES 21–25 OF 25');
  assert.equal(f.historyPrev.disabled, false);
  assert.equal(f.historyNext.disabled, true);
  assert.match(f.calls[2], /username=NightDriver&offset=0&limit=20/);
  assert.match(f.calls[3], /username=NightDriver&offset=20&limit=20/);
  f.historyPrev.click();
  await flush();
  assert.equal(f.historyRows.children.length, 20);
  f.historyClose.click();
  assert.equal(hidden(f.history), true);
  assert.equal(f.doc.activeElement, historyButton);
  f.dialog.close();
});

test('history retry repeats the failed page and rejects a mismatched page offset', async () => {
  let pageTwoAttempts = 0;
  const f = dialogFixture((path) => {
    if (path.startsWith('/api/leaderboard/races')) {
      const offset = Number(new URL(path, 'https://site.test').searchParams.get('offset') || 0);
      if (offset === 20) {
        pageTwoAttempts += 1;
        if (pageTwoAttempts === 1) return { ok: false, code: 'network', message: 'History page failed.' };
        if (pageTwoAttempts === 2) return raceHistory(0);
      }
      return raceHistory(offset);
    }
    return path.includes('race_average') ? raceResponse() : playResponse();
  });
  await f.dialog.open(f.authButton);
  f.tabRace.click();
  await flush();
  f.rows.children[0].children[3].click();
  await flush();
  f.historyNext.click();
  await flush();
  assert.equal(hidden(f.elements.get('leaderboardHistoryError')), false);
  assert.equal(f.elements.get('leaderboardHistoryErrorText').textContent, 'History page failed.');

  f.elements.get('leaderboardHistoryRetry').click();
  await flush();
  assert.match(f.calls.at(-1), /offset=20&limit=20/);
  assert.equal(f.elements.get('leaderboardHistoryErrorText').textContent,
    'The leaderboard returned an unexpected result. Try again.');

  f.elements.get('leaderboardHistoryRetry').click();
  await flush();
  assert.equal(pageTwoAttempts, 3);
  assert.match(f.calls.at(-1), /offset=20&limit=20/);
  assert.equal(hidden(f.elements.get('leaderboardHistoryError')), true);
  assert.equal(f.historyRows.children.length, 5);
  assert.equal(f.elements.get('leaderboardHistoryStatus').textContent, 'RACES 21–25 OF 25');
  f.dialog.close();
});

test('board and history failures expose retry without hiding useful service messages', async () => {
  let boardAttempts = 0;
  let historyAttempts = 0;
  const f = dialogFixture((path) => {
    if (path.startsWith('/api/leaderboard/races')) {
      historyAttempts += 1;
      return historyAttempts === 1 ? { ok: false, code: 'network', message: 'Cannot reach the account service.' } : raceHistory();
    }
    if (path.includes('race_average')) return raceResponse();
    boardAttempts += 1;
    return boardAttempts === 1 ? { ok: false, code: 'network', message: 'Cannot reach the account service.' } : playResponse([]);
  });
  await f.dialog.open(f.authButton);
  assert.equal(hidden(f.elements.get('leaderboardError')), false);
  assert.equal(f.elements.get('leaderboardErrorText').textContent, 'Cannot reach the account service.');
  f.elements.get('leaderboardRetry').click();
  await flush();
  assert.equal(hidden(f.elements.get('leaderboardError')), true);
  assert.equal(hidden(f.elements.get('leaderboardEmpty')), false);
  f.tabRace.click();
  await flush();
  f.rows.children[0].children[3].click();
  await flush();
  assert.equal(hidden(f.elements.get('leaderboardHistoryError')), false);
  assert.equal(f.elements.get('leaderboardHistoryErrorText').textContent, 'Cannot reach the account service.');
  f.elements.get('leaderboardHistoryRetry').click();
  await flush();
  assert.equal(hidden(f.elements.get('leaderboardHistoryError')), true);
  assert.equal(f.historyRows.children.length, 20);
  f.dialog.close();
});

test('a slow older board response cannot replace a refreshed snapshot', async () => {
  let releaseFirst;
  let releaseSecond;
  const first = new Promise((resolve) => { releaseFirst = resolve; });
  const second = new Promise((resolve) => { releaseSecond = resolve; });
  const f = dialogFixture((_path, call) => call === 1 ? first : second);
  const opening = f.dialog.open(f.authButton);
  f.refresh.click();
  releaseSecond(playResponse([{ rank: 1, username: 'Newest', playMs: 20_000 }]));
  await flush();
  releaseFirst(playResponse([{ rank: 1, username: 'Stale', playMs: 10_000 }]));
  await opening;
  assert.equal(f.rows.children[0].children[1].textContent, 'Newest');
  f.dialog.close();
});

test('a slow history page cannot overwrite a newer page or survive a board switch', async () => {
  let releaseNext;
  const nextPage = new Promise((resolve) => { releaseNext = resolve; });
  const f = dialogFixture((path) => {
    if (path.startsWith('/api/leaderboard/races')) {
      const offset = Number(new URL(path, 'https://site.test').searchParams.get('offset') || 0);
      return offset === 20 ? nextPage : raceHistory(offset);
    }
    return path.includes('race_average') ? raceResponse() : playResponse();
  });
  await f.dialog.open(f.authButton);
  f.tabRace.click();
  await flush();
  f.rows.children[0].children[3].click();
  await flush();
  f.historyNext.click();
  f.historyPrev.click();
  await flush();
  releaseNext(raceHistory(20));
  await flush();
  assert.equal(f.elements.get('leaderboardHistoryStatus').textContent, 'RACES 1–20 OF 25');
  assert.equal(f.historyRows.children[0].children[1].textContent, '00:40.000');
  f.historyNext.click();
  f.tabPlay.click();
  await flush();
  releaseNext(raceHistory(20));
  await flush();
  assert.equal(hidden(f.history), true);
  assert.equal(f.rows.children[0].children[1].textContent, 'NightDriver');
  f.dialog.close();
});

test('the dialog traps Tab, wraps Shift+Tab, closes on Escape, and restores focus', async () => {
  const f = dialogFixture(() => playResponse());
  await f.dialog.open(f.authButton);
  const focusable = f.elements.get('leaderboardScreen').querySelectorAll('button')
    .filter((node) => !node.disabled && node.getClientRects().length);
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  last.focus();
  f.doc.fire('keydown', { code: 'Tab' });
  assert.equal(f.doc.activeElement, first);
  first.focus();
  f.doc.fire('keydown', { code: 'Tab', shiftKey: true });
  assert.equal(f.doc.activeElement, last);
  f.doc.fire('keydown', { code: 'Escape' });
  assert.equal(hidden(f.elements.get('leaderboardScreen')), true);
  assert.equal(f.doc.activeElement, f.authButton);
  assert.equal(f.auth.inert, false);
  await f.dialog.open(f.menuButton);
  f.doc.fire('keydown', { code: 'Escape' });
  assert.equal(f.doc.activeElement, f.menuButton);
  assert.equal(f.menu.inert, false);
});

function raceFixture() {
  const calls = [];
  const player = {
    pos: { x: 0, y: 0, z: 0 }, yaw: 0, vLong: 0, vLat: 0, yawRate: 0,
    setPose(x, z, yaw) { this.pos.x = x; this.pos.z = z; this.yaw = yaw; },
    _syncTransform() {}, dispose() {},
  };
  const game = {
    player, state: 'menu', cameraMode: 'chase', nav: null, world: null,
    camera: { setMode() {}, snap() {}, updateCinematic() {} },
    audio: { ui() {}, deny() {}, countdown() {}, finish() {}, cash() {} },
    hud: {
      hidePrompt() {}, hideResults() {}, setNav() {}, setObjective() {}, setRaceVisible() {},
      setLetterbox() {}, hideIntro() {}, hideCountdown() {}, showIntro() {}, showCountdown() {},
      showGo() {}, updateRace() {}, toast() {}, setMoney() {}, showResults() {},
    },
    effects: null,
    multi: { showSplitResults() {} },
    save: { money: 0, best: {}, completed: [], races: 0, wins: 0 },
    portalRace(...args) { calls.push(args); },
    scaledReward(amount) { return amount; },
  };
  const manager = new RaceManager(game);
  manager._buildCourseVisuals = () => {};
  manager._spawnRivals = () => {};
  manager._updateRivals = () => {};
  manager._separate = () => {};
  manager._updateStandings = () => {};
  manager._disposeRivals = () => {};
  manager._disposeCourse = () => {};
  return { manager, game, calls, player };
}

test('every official career event reports its player race time exactly once at finish', () => {
  const previous = globalThis.localStorage;
  globalThis.localStorage = { setItem() {} };
  try {
    assert.equal(RACES.length, 12);
    for (const race of RACES) {
      const f = raceFixture();
      f.manager.race = race;
      f.manager.time = 45.1234;
      f.manager.position = 2;
      f.manager._finish();
      assert.deepEqual(f.calls, [[45_123, race.id, 2]], race.id);
      assert.equal(f.game.save.races, 1, race.id);
    }
  } finally {
    if (previous === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previous;
  }
});

test('finishing first ranks the player first and unlocks the next career race', () => {
  const previous = globalThis.localStorage;
  globalThis.localStorage = { setItem() {} };
  try {
    const f = raceFixture();
    f.manager._updateStandings = RaceManager.prototype._updateStandings;
    let results;
    f.game.hud.showResults = (data) => { results = data; };
    f.manager.race = RACE_BY_ID.dockside;
    f.manager.phase = 'racing';
    f.manager.lap = 2;
    f.manager.nextIdx = 0;
    f.manager.time = 45;
    f.manager._finish();
    assert.equal(f.manager.position, 1);
    assert.deepEqual(f.game.save.completed, ['dockside']);
    assert.equal(f.game.save.wins, 1);
    assert.equal(results.position, 1);
    assert.equal(results.unlockName, 'SUNSET STRIP');
  } finally {
    if (previous === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previous;
  }
});

test('split-screen and online finishes never enter the career race average', () => {
  const split = raceFixture();
  split.manager.race = RACE_BY_ID.dockside;
  split.manager.time = 45;
  split.manager.splitPlayers = [{ name: 'P1', score: 10, finished: true, finishTime: 42, lap: 2 }];
  split.manager._finishSplit();
  assert.deepEqual(split.calls, []);

  const online = raceFixture();
  const session = new OnlineRace(online.manager);
  online.manager.onlineSession = session;
  online.manager.race = RACE_BY_ID.dockside;
  online.manager.phase = 'racing';
  online.manager.time = 45;
  online.manager.position = 1;
  session.localId = 'player-one';
  session.room = { laps: 1 };
  session.transport = { serverNow() { return 0; }, finish() {} };
  session._clearGhosts = () => {};
  assert.equal(session.finish(), true);
  assert.deepEqual(online.calls, []);
});

test('aborting a race has no obsolete leaderboard attempt work to cancel', () => {
  const f = raceFixture();
  f.manager.race = RACE_BY_ID.dockside;
  f.manager.phase = 'racing';
  f.manager.abort();
  assert.equal(f.manager.phase, 'idle');
  assert.equal(f.manager.race, null);
  assert.deepEqual(f.calls, []);
});
