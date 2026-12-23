import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import {
  formatLeaderboardTime,
  formatPlayTime,
  LeaderboardDialog,
  normalizeLeaderboard,
} from "../src/leaderboard-ui.js";
import { RACES, RACE_BY_ID } from "../src/data.js";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "three")
      return {
        url: new URL("../vendor/three.module.min.js", import.meta.url).href,
        shortCircuit: true,
      };
    if (specifier === "three/addons/utils/BufferGeometryUtils.js")
      return {
        url: new URL(
          "../vendor/addons/utils/BufferGeometryUtils.js",
          import.meta.url,
        ).href,
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
const { RaceManager } = await import("../src/game/race.js");
const { OnlineRace } = await import("../src/game/online-race.js");
const PUBLISHED_AT = "2026-11-27T12:00:00.000Z";
const playResponse = (
  entries = [{ rank: 1, username: "NightDriver", playMs: 12_336_000 }],
) => ({
  ok: true,
  data: {
    board: "play_time",
    publishedAt: PUBLISHED_AT,
    nextRefreshAt: null,
    entries,
  },
});
const raceResponse = (
  raceId = "dockside",
  entries = [{ rank: 1, raceId, username: "NightDriver", bestMs: 45_123 }],
) => ({
  ok: true,
  data: {
    board: "best_times",
    raceId,
    publishedAt: PUBLISHED_AT,
    nextRefreshAt: null,
    entries,
  },
});
const parkourResponse = (
  entries = [
    { rank: 1, course: "stunt", username: "NightDriver", bestMs: 45_123 },
    { rank: 2, course: "jump", username: "SkyDriver", bestMs: 55_456 },
  ],
) => ({
  ok: true,
  data: {
    board: "parkour",
    publishedAt: PUBLISHED_AT,
    nextRefreshAt: null,
    entries,
  },
});

test("normalizers accept selectable street records and both tower courses", () => {
  assert.equal(formatLeaderboardTime(45_123), "00:45.123");
  assert.equal(formatPlayTime(12_336_000), "03:25:36");
  assert.deepEqual(
    normalizeLeaderboard(raceResponse().data, "best_times").entries[0],
    { rank: 1, raceId: "dockside", username: "NightDriver", bestMs: 45_123 },
  );
  assert.deepEqual(
    normalizeLeaderboard(parkourResponse().data, "parkour").entries.map(
      ({ course }) => course,
    ),
    ["stunt", "jump"],
  );
  assert.throws(
    () => normalizeLeaderboard(raceResponse().data, "race_average"),
    /Invalid leaderboard/,
  );
  assert.throws(
    () =>
      normalizeLeaderboard(
        parkourResponse([
          { rank: 1, course: "unknown", username: "Driver", bestMs: 1_000 },
        ]).data,
        "parkour",
      ),
    /Invalid leaderboard/,
  );
});

class FakeClassList {
  constructor() {
    this.values = new Set();
  }
  add(...n) {
    n.forEach((x) => this.values.add(x));
  }
  remove(...n) {
    n.forEach((x) => this.values.delete(x));
  }
  contains(n) {
    return this.values.has(n);
  }
  toggle(n, f = !this.contains(n)) {
    f ? this.add(n) : this.remove(n);
    return f;
  }
}
class FakeElement {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.classList = new FakeClassList();
    this.listeners = new Map();
    this._text = "";
    this.disabled = false;
    this.inert = false;
    this.tabIndex = -1;
    this.dataset = {};
    this.attributes = new Map();
    this.isConnected = true;
  }
  set textContent(v) {
    this.replaceChildren();
    this._text = String(v);
  }
  get textContent() {
    return this._text + this.children.map((x) => x.textContent).join("");
  }
  set className(v) {
    this.classList.values = new Set(String(v).split(/\s+/).filter(Boolean));
  }
  get className() {
    return [...this.classList.values].join(" ");
  }
  set ariaLabel(v) {
    this.setAttribute("aria-label", v);
  }
  get ariaLabel() {
    return this.getAttribute("aria-label");
  }
  setAttribute(n, v) {
    this.attributes.set(n, String(v));
  }
  getAttribute(n) {
    return this.attributes.get(n) ?? null;
  }
  addEventListener(t, h) {
    if (!this.listeners.has(t)) this.listeners.set(t, new Set());
    this.listeners.get(t).add(h);
  }
  fire(t, extra = {}) {
    const e = {
      currentTarget: this,
      target: this,
      preventDefault() {},
      stopPropagation() {},
      ...extra,
    };
    for (const h of this.listeners.get(t) || []) h(e);
    return e;
  }
  click() {
    this.fire("click");
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  appendChild(c) {
    c.parentElement = this;
    c.ownerDocument = this.ownerDocument;
    this.children.push(c);
    this._text = "";
    return c;
  }
  append(...c) {
    c.forEach((x) => this.appendChild(x));
  }
  replaceChildren(...c) {
    this.children.forEach((x) => (x.parentElement = null));
    this.children = [];
    this._text = "";
    c.forEach((x) => this.appendChild(x));
  }
  querySelectorAll(selector) {
    if (selector !== "button,select" && selector !== "button") return [];
    return this.children
      .flatMap((c) => [
        selector.includes(c.tagName.toLowerCase()) ? c : [],
        ...c.querySelectorAll(selector),
      ])
      .flat();
  }
  getClientRects() {
    let n = this;
    while (n) {
      if (n.disabled || n.classList.contains("hidden")) return [];
      n = n.parentElement;
    }
    return [{}];
  }
  closest() {
    return null;
  }
}
function dialogFixture(handler, pollIntervalMs) {
  const elements = new Map();
  const make = (id, tag = "div", cls = "") => {
    const e = new FakeElement(tag);
    e.className = cls;
    elements.set(id, e);
    return e;
  };
  const doc = {
    activeElement: null,
    listeners: new Map(),
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => {
      const e = new FakeElement(tag);
      e.ownerDocument = doc;
      return e;
    },
    addEventListener(t, h) {
      if (!this.listeners.has(t)) this.listeners.set(t, new Set());
      this.listeners.get(t).add(h);
    },
  };
  const root = make("leaderboardScreen", "div", "screen hidden"),
    auth = make("authGate", "div", "screen"),
    menu = make("menuScreen", "div", "screen hidden");
  const authButton = make("btnGateLeaderboard", "button"),
    menuButton = make("btnMenuLeaderboard", "button"),
    close = make("leaderboardClose", "button");
  authButton.parentElement = auth;
  menuButton.parentElement = menu;
  const tabPlay = make("leaderboardTabPlay", "button"),
    tabRace = make("leaderboardTabRace", "button"),
    tabParkour = make("leaderboardTabParkour", "button");
  tabPlay.dataset.board = "play_time";
  tabRace.dataset.board = "best_times";
  tabParkour.dataset.board = "parkour";
  const tabs = make("leaderboardTabs");
  tabs.append(tabPlay, tabRace, tabParkour);
  const panel = make("leaderboardPanel"),
    picker = make("leaderboardRacePicker", "div", "hidden"),
    select = make("leaderboardRaceSelect", "select");
  picker.append(select);
  const columns = make("leaderboardColumns"),
    rows = make("leaderboardRows", "ol", "hidden"),
    loading = make("leaderboardLoading", "div"),
    empty = make("leaderboardEmpty", "div", "hidden"),
    error = make("leaderboardError", "div", "hidden"),
    errorText = make("leaderboardErrorText"),
    retry = make("leaderboardRetry", "button");
  panel.append(columns, rows, loading, empty, error);
  error.append(errorText, retry);
  const ids = [
    "leaderboardBoardNote",
    "leaderboardUpdated",
    "leaderboardSchedule",
    "leaderboardStatus",
  ];
  ids.forEach((id) => make(id));
  const refresh = make("leaderboardRefresh", "button");
  root.append(close, tabs, panel, refresh);
  for (const e of elements.values()) e.ownerDocument = doc;
  const calls = [];
  const dialog = new LeaderboardDialog({
    document: doc,
    pollIntervalMs,
    request: async (path) => {
      calls.push(path);
      return handler(path, calls.length);
    },
  });
  return {
    dialog,
    doc,
    elements,
    calls,
    auth,
    menu,
    authButton,
    menuButton,
    close,
    refresh,
    tabPlay,
    tabRace,
    tabParkour,
    rows,
    select,
  };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("selecting a street race requests that race and reloads without closing", async () => {
  const f = dialogFixture((path) =>
    path.includes("raceId=sunset")
      ? raceResponse("sunset")
      : path.includes("best_times")
        ? raceResponse()
        : playResponse(),
  );
  await f.dialog.open(f.authButton);
  f.tabRace.click();
  await flush();
  assert.equal(
    f.calls.at(-1),
    "/api/leaderboard?board=best_times&limit=10&raceId=dockside",
  );
  f.select.value = "sunset";
  f.select.fire("change");
  await flush();
  assert.equal(
    f.calls.at(-1),
    "/api/leaderboard?board=best_times&limit=10&raceId=sunset",
  );
  assert.equal(
    f.elements.get("leaderboardScreen").classList.contains("hidden"),
    false,
  );
});

test("the sign-in gate and in-game menu both fetch the newest board on open", async () => {
  let version = 0;
  const f = dialogFixture(() => {
    version += 1;
    return playResponse([
      { rank: 1, username: `Driver${version}`, playMs: version * 1000 },
    ]);
  });

  await f.dialog.open(f.authButton);
  assert.equal(f.rows.children[0].children[1].textContent, "Driver1");

  f.dialog.close();
  await f.dialog.open(f.menuButton);
  assert.equal(f.rows.children[0].children[1].textContent, "Driver2");
  assert.equal(f.calls.length, 2);

  f.dialog.close();
});

test("an open leaderboard reloads after the scheduled board changes", async () => {
  let version = 0;
  const f = dialogFixture(
    () => {
      version += 1;
      return playResponse([
        { rank: 1, username: `Driver${version}`, playMs: version * 1000 },
      ]);
    },
    5,
  );
  await f.dialog.open(f.authButton);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(version >= 2);
  assert.equal(
    f.rows.children[0].children[1].textContent,
    `Driver${version}`,
  );

  f.dialog.close();
  const callsAtClose = f.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(f.calls.length, callsAtClose);
});

test("parkour board selects each tower separately and supports keyboard tab navigation", async () => {
  const f = dialogFixture((path) =>
    path.includes("parkour")
      ? parkourResponse([
          {
            rank: 1,
            course: path.includes("course=jump") ? "jump" : "stunt",
            username: "NightDriver",
            bestMs: 45_123,
          },
        ])
      : playResponse(),
  );
  await f.dialog.open(f.authButton);
  f.tabParkour.click();
  await flush();
  assert.equal(
    f.calls.at(-1),
    "/api/leaderboard?board=parkour&limit=10&course=stunt",
  );
  assert.match(
    f.rows.children[0].children[1].textContent,
    /APEX PARKOUR TOWER/,
  );
  f.select.value = "jump";
  f.select.fire("change");
  await flush();
  assert.equal(
    f.calls.at(-1),
    "/api/leaderboard?board=parkour&limit=10&course=jump",
  );
  assert.match(
    f.rows.children[0].children[1].textContent,
    /SKYLINE TOWER JUMP/,
  );
  f.tabParkour.fire("keydown", { code: "Home" });
  await flush();
  assert.equal(f.tabPlay.getAttribute("aria-selected"), "true");
  f.tabPlay.fire("keydown", { code: "End" });
  await flush();
  assert.equal(f.tabParkour.getAttribute("aria-selected"), "true");
});

function raceFixture() {
  const calls = [];
  const player = {
    pos: { x: 0, y: 0, z: 0 },
    yaw: 0,
    vLong: 0,
    vLat: 0,
    yawRate: 0,
    setPose(x, z, yaw) {
      this.pos.x = x;
      this.pos.z = z;
      this.yaw = yaw;
    },
    _syncTransform() {},
    dispose() {},
  };
  const game = {
    player,
    state: "menu",
    cameraMode: "chase",
    nav: null,
    world: null,
    camera: { setMode() {}, snap() {}, updateCinematic() {} },
    audio: { ui() {}, deny() {}, countdown() {}, finish() {}, cash() {} },
    hud: {
      hidePrompt() {},
      hideResults() {},
      setNav() {},
      setObjective() {},
      setRaceVisible() {},
      setLetterbox() {},
      hideIntro() {},
      hideCountdown() {},
      showIntro() {},
      showCountdown() {},
      showGo() {},
      updateRace() {},
      toast() {},
      setMoney() {},
      showResults() {},
    },
    effects: null,
    multi: { showSplitResults() {} },
    save: { money: 0, best: {}, completed: [], races: 0, wins: 0 },
    portalRace(...args) {
      calls.push(args);
    },
    scaledReward(amount) {
      return amount;
    },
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

test("non-winning career finishes do not report public race records", () => {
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
      assert.deepEqual(f.calls, [], race.id);
      assert.equal(f.game.save.races, 1, race.id);
    }
  } finally {
    if (previous === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previous;
  }
});

test("finishing first ranks the player first and unlocks the next career race", () => {
  const previous = globalThis.localStorage;
  globalThis.localStorage = { setItem() {} };
  try {
    const f = raceFixture();
    f.manager._updateStandings = RaceManager.prototype._updateStandings;
    let results;
    f.game.hud.showResults = (data) => {
      results = data;
    };
    f.manager.race = RACE_BY_ID.dockside;
    f.manager.phase = "racing";
    f.manager.lap = 2;
    f.manager.nextIdx = 0;
    f.manager.time = 45;
    f.manager._finish();
    assert.equal(f.manager.position, 1);
    assert.deepEqual(f.game.save.completed, ["dockside"]);
    assert.equal(f.game.save.raceWins.dockside, true);
    assert.equal(f.game.save.wins, 1);
    assert.equal(results.position, 1);
    assert.equal(results.unlockName, "SUNSET STRIP");
  } finally {
    if (previous === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previous;
  }
});

test("split-screen and online finishes never enter the public race records", () => {
  const split = raceFixture();
  split.manager.race = RACE_BY_ID.dockside;
  split.manager.time = 45;
  split.manager.splitPlayers = [
    { name: "P1", score: 10, finished: true, finishTime: 42, lap: 2 },
  ];
  split.manager._finishSplit();
  assert.deepEqual(split.calls, []);
  const online = raceFixture();
  const session = new OnlineRace(online.manager);
  online.manager.onlineSession = session;
  online.manager.race = RACE_BY_ID.dockside;
  online.manager.phase = "racing";
  online.manager.time = 45;
  online.manager.position = 1;
  session.localId = "player-one";
  session.room = { laps: 1 };
  session.transport = {
    serverNow() {
      return 0;
    },
    finish() {},
  };
  session._clearGhosts = () => {};
  assert.equal(session.finish(), true);
  assert.deepEqual(online.calls, []);
});

test("aborting a race has no obsolete leaderboard attempt work to cancel", () => {
  const f = raceFixture();
  f.manager.race = RACE_BY_ID.dockside;
  f.manager.phase = "racing";
  f.manager.abort();
  assert.equal(f.manager.phase, "idle");
  assert.equal(f.manager.race, null);
  assert.deepEqual(f.calls, []);
});
