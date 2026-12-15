import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { OnlineLobby } from "../src/online-lobby.js";
import { OnlineRoam } from "../src/game/online-roam.js";
import { createParkourEvent } from "../src/game/parkour.js";

const threeUrl = new URL("../vendor/three.module.min.js", import.meta.url).href;
const geometryUtilsUrl = new URL(
  "../vendor/addons/utils/BufferGeometryUtils.js",
  import.meta.url,
).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "three") return { url: threeUrl, shortCircuit: true };
    if (specifier === "three/addons/utils/BufferGeometryUtils.js") {
      return { url: geometryUtilsUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { Game } = await import("../src/game/game.js");

const PLAYER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const player = (id, number, ready = false, extra = {}) => ({
  id,
  username: id === PLAYER_ID ? "Driver" : "Rival",
  number,
  slot: number - 1,
  carId: "sp320",
  ready,
  result: null,
  lastState: null,
  roamPose: null,
  connected: true,
  ...extra,
});
const room = (players = [player(PLAYER_ID, 1)], extra = {}) => ({
  code: "ABC234",
  hostId: PLAYER_ID,
  status: "lobby",
  raceId: null,
  laps: null,
  players,
  sequence: 1,
  createdAt: 1000,
  updatedAt: 2000,
  startedAt: null,
  startAt: null,
  seed: null,
  expiresAt: 2000000,
  ...extra,
});

class FakeTransport {
  static instances = [];
  static createHandler = null;
  static joinHandler = null;
  constructor() {
    this.listeners = new Set();
    this.calls = [];
    this.disposed = false;
    this.code = null;
    this.room = null;
    this.playerId = null;
    this.status = "idle";
    FakeTransport.instances.push(this);
  }
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  async create() {
    this.calls.push(["create"]);
    if (FakeTransport.createHandler) return FakeTransport.createHandler(this);
    this.code = "ABC234";
    return { ok: true, code: this.code };
  }
  async join(code) {
    this.calls.push(["join", code]);
    this.code = code;
    if (FakeTransport.joinHandler) return FakeTransport.joinHandler(this);
    return { ok: true, code };
  }
  setReady(ready) {
    this.calls.push(["ready", ready]);
    return true;
  }
  setCar(carId) {
    this.calls.push(["car", carId]);
    return true;
  }
  begin() {
    this.calls.push(["begin"]);
    return true;
  }
  race(raceId) {
    this.calls.push(["race", raceId]);
    return true;
  }
  parkour(courseId) {
    this.calls.push(["parkour", courseId]);
    return true;
  }
  parkourReturnToRoam() {
    this.calls.push(["parkourReturn"]);
    return true;
  }
  returnToRoam() {
    this.calls.push(["return"]);
    return true;
  }
  leave() {
    this.calls.push(["leave"]);
    return true;
  }
  dispose() {
    this.calls.push(["dispose"]);
    this.disposed = true;
    this.listeners.clear();
    this.status = "disposed";
  }
  receive(packet) {
    if (packet.room) this.room = packet.room;
    if (packet.playerId) this.playerId = packet.playerId;
    for (const fn of [...this.listeners]) fn(packet);
  }
}

function fakeElement(initial = []) {
  const values = new Set(initial);
  const listeners = new Map();
  return {
    listeners,
    classList: {
      contains: (name) => values.has(name),
      add: (name) => values.add(name),
      remove: (name) => values.delete(name),
      toggle: (name, force) => {
        const show = force === undefined ? !values.has(name) : !!force;
        if (show) values.add(name);
        else values.delete(name);
        return show;
      },
    },
    focusCalls: 0,
    focus() {
      this.focusCalls++;
    },
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
    },
    dispatch(event) {
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
    },
    querySelectorAll() {
      return [];
    },
    contains() {
      return false;
    },
    closest() {
      return null;
    },
    getAttribute() {
      return null;
    },
  };
}

class FakeVoice {
  static instances = [];
  constructor() {
    this.joinCalls = 0;
    this.leaveCalls = 0;
    this.joined = false;
    this.status = "idle";
    FakeVoice.instances.push(this);
  }
  async join() {
    this.joinCalls += 1;
    this.joined = true;
    this.status = "joined";
  }
  async leave() {
    this.leaveCalls += 1;
    this.joined = false;
    this.status = "idle";
  }
}

function clickable(initial = []) {
  const listeners = new Map();
  return {
    ...fakeElement(initial),
    disabled: false,
    textContent: "",
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
    },
    click() {
      for (const fn of [...(listeners.get("click") || [])]) fn({});
    },
  };
}

function fixture(elements = {}, options = {}) {
  FakeTransport.instances = [];
  FakeVoice.instances = [];
  FakeTransport.createHandler = null;
  FakeTransport.joinHandler = null;
  const oldDocument = globalThis.document;
  globalThis.document = { getElementById: (id) => elements[id] || null };
  const calls = [];
  const game = {
    driver: { id: PLAYER_ID, username: "Driver" },
    save: {
      active: "sp320",
      owned: { sp320: {}, s13: {} },
      completed: ["midtown"],
    },
    state: "menu",
    audio: { ui() {}, deny() {} },
    hud: {
      hideResults() {
        calls.push(["hideResults"]);
      },
    },
    async flushOnlineSave() {
      calls.push(["flush"]);
      return true;
    },
    startOnlineRoam() {
      calls.push(["startOnlineRoam"]);
    },
    startOnlineParkour(event, options) {
      calls.push(["startOnlineParkour", event, options]);
      return true;
    },
    endOnlineParkour(options) {
      calls.push(["endOnlineParkour", options]);
    },
    startOnlineRace() {
      calls.push(["startOnlineRace"]);
    },
    showOnlineResults(rows) {
      calls.push(["showOnlineResults", rows]);
    },
    cancelOnlineLobby() {
      calls.push(["cancelOnlineLobby"]);
    },
    lockTowerEntry() {
      calls.push(["lockTowerEntry"]);
    },
  };
  const lobby = new OnlineLobby(game, {
    TransportClass: FakeTransport,
    VoiceClass: FakeVoice,
    ...options,
  });
  return {
    lobby,
    game,
    calls,
    elements,
    transport: () => FakeTransport.instances[0],
    cleanup() {
      globalThis.document = oldDocument;
      lobby.close();
    },
  };
}

test("tower gate opens without transport and ready secures the door before room controls appear", () => {
  const screen = fakeElement(["hidden"]);
  const gate = fakeElement(["hidden"]);
  const entry = fakeElement();
  const roomPanel = fakeElement(["hidden"]);
  const f = fixture({
    onlineScreen: screen,
    onlineGate: gate,
    onlineEntry: entry,
    onlineRoom: roomPanel,
  });

  assert.equal(f.lobby.openGate(), true);
  assert.equal(f.lobby._opened, true);
  assert.equal(f.lobby.active, false);
  assert.equal(FakeTransport.instances.length, 0);
  assert.equal(screen.classList.contains("hidden"), false);
  assert.equal(gate.classList.contains("hidden"), false);
  assert.equal(entry.classList.contains("hidden"), true);
  assert.equal(roomPanel.classList.contains("hidden"), true);

  assert.equal(f.lobby.readyForOnline(), true);
  assert.deepEqual(f.calls, [["lockTowerEntry"]]);
  assert.equal(gate.classList.contains("hidden"), true);
  assert.equal(entry.classList.contains("hidden"), false);
  assert.equal(FakeTransport.instances.length, 0);
  assert.equal(f.lobby.readyForOnline(), false);
  assert.deepEqual(f.calls, [["lockTowerEntry"]]);
  f.cleanup();
});

test("online dialog moves focus on open and ready, then restores it on close", () => {
  const trigger = fakeElement();
  const gateReady = clickable();
  const create = clickable();
  const f = fixture({
    onlineScreen: fakeElement(["hidden"]),
    onlineGate: fakeElement(["hidden"]),
    onlineEntry: fakeElement(),
    onlineGateReady: gateReady,
    onlineCreate: create,
  });
  globalThis.document.activeElement = trigger;

  assert.equal(f.lobby.openGate(), true);
  assert.equal(gateReady.focusCalls, 1);
  assert.equal(f.lobby.readyForOnline(), true);
  assert.equal(
    create.focusCalls,
    1,
    JSON.stringify({
      gateOpen: f.lobby._gateOpen,
      opened: f.lobby._opened,
      room: f.lobby.room,
      same: document.getElementById("onlineCreate") === create,
    }),
  );
  f.lobby.close();
  assert.equal(trigger.focusCalls, 1);
  f.cleanup();
});

test("online dialog wraps keyboard focus at both ends", () => {
  const first = clickable();
  const last = clickable();
  const screen = fakeElement(["hidden"]);
  screen.querySelectorAll = () => [first, last];
  screen.contains = (element) => element === first || element === last;
  const f = fixture({ onlineScreen: screen });
  const event = (shiftKey) => ({
    type: "keydown",
    key: "Tab",
    shiftKey,
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  });

  globalThis.document.activeElement = last;
  const forward = event(false);
  screen.dispatch(forward);
  assert.equal(forward.prevented, true);
  assert.equal(first.focusCalls, 1);

  globalThis.document.activeElement = first;
  const backward = event(true);
  screen.dispatch(backward);
  assert.equal(backward.prevented, true);
  assert.equal(last.focusCalls, 1);
  f.cleanup();
});

test("terminal transport failures end the session and restore tower control", async () => {
  const f = fixture({ onlineScreen: fakeElement(["hidden"]) });
  await f.lobby.create();
  const transport = f.transport();

  transport.receive({
    type: "status",
    status: "error",
    terminal: true,
    error: "protocol_error",
  });

  assert.equal(f.lobby.active, false);
  assert.equal(transport.disposed, true);
  assert.equal(
    f.calls.some(([name]) => name === "cancelOnlineLobby"),
    true,
  );
  f.cleanup();
});

test("room creation and joining are rejected until the local tower gate is readied", async () => {
  const f = fixture({
    onlineScreen: fakeElement(["hidden"]),
    onlineGate: fakeElement(["hidden"]),
    onlineEntry: fakeElement(),
    onlineRoom: fakeElement(["hidden"]),
  });
  f.lobby.openGate();
  assert.deepEqual(await f.lobby.create(), { ok: false, error: "not_ready" });
  assert.deepEqual(await f.lobby.join("ABC234"), {
    ok: false,
    error: "not_ready",
  });
  assert.equal(FakeTransport.instances.length, 0);
  assert.deepEqual(f.calls, []);
  f.cleanup();
});

test("leaving the tower gate restores career mode without creating a transport", () => {
  const f = fixture({
    onlineScreen: fakeElement(["hidden"]),
    onlineGate: fakeElement(["hidden"]),
    onlineEntry: fakeElement(),
    onlineRoom: fakeElement(["hidden"]),
  });
  f.lobby.openGate();
  f.lobby.leave();
  assert.equal(f.lobby._opened, false);
  assert.equal(f.lobby.active, false);
  assert.equal(FakeTransport.instances.length, 0);
  assert.deepEqual(f.calls, [["cancelOnlineLobby"]]);
  f.cleanup();
});

test("create and begin flush career progress before their network requests", async () => {
  const f = fixture();
  assert.deepEqual(await f.lobby.create(), { ok: true, code: "ABC234" });
  assert.deepEqual(f.calls, [["flush"]]);
  const t = f.transport();
  assert.deepEqual(t.calls, [["create"]]);
  t.receive({ type: "welcome", playerId: PLAYER_ID, room: room() });
  assert.equal(f.lobby.canStart, false);
  assert.equal(f.lobby.setReady(true), true);
  assert.equal(f.lobby.setCar("s13"), true);
  t.receive({
    type: "room",
    room: room([player(PLAYER_ID, 1, true, { carId: "s13" })], { sequence: 2 }),
  });
  assert.equal(f.lobby.canStart, true, "Player 1 may begin a ready solo room");
  assert.equal(await f.lobby.begin(), true);
  assert.deepEqual(t.calls.slice(-3), [
    ["ready", true],
    ["car", "s13"],
    ["begin"],
  ]);
  assert.deepEqual(f.calls.slice(-2), [["flush"], ["flush"]]);
  f.cleanup();
});

test("join normalizes and flushes before connecting while invalid codes create no transport", async () => {
  const f = fixture();
  assert.deepEqual(await f.lobby.join(" abc234 "), {
    ok: true,
    code: "ABC234",
  });
  assert.deepEqual(f.calls, [["flush"]]);
  assert.deepEqual(f.transport().calls, [["join", "ABC234"]]);
  f.lobby.close();
  assert.deepEqual(await f.lobby.join("ABC!23"), {
    ok: false,
    error: "invalid_room",
  });
  assert.equal(FakeTransport.instances.length, 1);
  assert.equal(f.calls.length, 1);
  f.cleanup();
});

test("readiness and roster use player numbers instead of array positions or slots", async () => {
  const roster = { innerHTML: "" };
  const f = fixture({ onlineRoster: roster });
  await f.lobby.create();
  const t = f.transport();
  const players = [player(OTHER_ID, 3, true), player(PLAYER_ID, 1, true)];
  t.receive({ type: "welcome", playerId: PLAYER_ID, room: room(players) });
  assert.equal(f.lobby.canStart, true);
  assert.match(roster.innerHTML, /Driver/);
  assert.match(roster.innerHTML, /Rival/);
  assert.match(roster.innerHTML, /PLAYER 2 · OPEN/);
  assert.ok(
    roster.innerHTML.indexOf("Driver") < roster.innerHTML.indexOf("Rival"),
  );
  f.cleanup();
});

test("begin enters roam once and duplicate or reconnect snapshots resume without respawning", async () => {
  const f = fixture();
  await f.lobby.create();
  const t = f.transport();
  const roam = room([player(PLAYER_ID, 1, true)], {
    status: "roam",
    sequence: 2,
  });
  t.receive({ type: "welcome", seq: 2, playerId: PLAYER_ID, room: roam });
  t.receive({ type: "room", seq: 2, room: roam });
  assert.equal(
    f.calls.filter(([name]) => name === "startOnlineRoam").length,
    1,
  );
  assert.equal(f.lobby._opened, false);
  assert.equal(f.lobby.active, true);
  t.receive({
    type: "welcome",
    seq: 3,
    playerId: PLAYER_ID,
    room: { ...roam, sequence: 3 },
  });
  assert.equal(
    f.calls.filter(([name]) => name === "startOnlineRoam").length,
    2,
  );
  f.cleanup();
});

test("cold roam handshake restores the server-held pose before the duplicate welcome", async () => {
  const f = fixture();
  const localPlayer = {
    pos: { x: 0, y: 0, z: 0 },
    y: 0,
    yaw: 0,
    vLong: 0,
    vLat: 0,
    setPose(x, z, yaw) {
      this.pos.x = x;
      this.pos.z = z;
      this.yaw = yaw;
    },
    _syncTransform() {},
  };
  Object.assign(f.game, {
    player: localPlayer,
    world: { groundHeightAt: () => 0 },
    camera: { snap() {} },
    hud: {
      hideResults() {
        f.calls.push(["hideResults"]);
      },
      show() {},
      hidePrompt() {},
      setRaceVisible() {},
      setLetterbox() {},
      setObjective() {},
    },
    equipOnlineCar() {
      return true;
    },
  });
  f.game.raceManager = {
    game: f.game,
    phase: "idle",
    online: false,
    onlineRoam: null,
    onlineSession: null,
    race: null,
    rivals: [],
    remotes: [],
  };
  f.game.startOnlineRoam = (options) => {
    f.calls.push(["startOnlineRoam", options]);
    const roam = new OnlineRoam(f.game.raceManager);
    const started = roam.start(f.lobby.room, f.transport(), options);
    if (started) f.game.onlineRoam = roam;
    return started;
  };

  await f.lobby.join("ABC234");
  const t = f.transport();
  const savedPose = { at: 3000, x: 11, y: 0, z: 22, yaw: 0.25, speed: 0 };
  const roam = room([player(PLAYER_ID, 1, true, { roamPose: savedPose })], {
    status: "roam",
    sequence: 2,
  });
  t.receive({ type: "room", seq: 2, room: roam });
  t.receive({ type: "welcome", seq: 2, playerId: PLAYER_ID, room: roam });

  assert.deepEqual(
    { x: f.game.player.pos.x, z: f.game.player.pos.z, yaw: f.game.player.yaw },
    { x: 11, z: 22, yaw: 0.25 },
  );
  assert.equal(
    f.calls.filter(([name]) => name === "startOnlineRoam").length,
    1,
  );
  f.cleanup();
});

test("a racing reconnect welcome resumes the existing session instead of skipping it", async () => {
  const f = fixture();
  const starts = [];
  f.game.startOnlineRace = (options) => {
    starts.push(options);
    return true;
  };
  await f.lobby.create();
  const t = f.transport();
  t.receive({ type: "welcome", playerId: PLAYER_ID, room: room() });
  const racing = room([player(PLAYER_ID, 1, true)], {
    status: "racing",
    raceId: "midtown",
    laps: 3,
    sequence: 2,
    startedAt: 2000,
    startAt: 5000,
    seed: 42,
  });
  t.receive({
    type: "start",
    seq: 2,
    room: racing,
    startAt: 5000,
    serverNow: 2000,
  });
  t.receive({
    type: "welcome",
    seq: 3,
    playerId: PLAYER_ID,
    serverNow: 7000,
    room: { ...racing, sequence: 3 },
  });
  assert.deepEqual(starts, [undefined, { resume: true }]);
  f.cleanup();
});

test("ordinary roam room updates sync ghosts without restarting or moving the local car", async () => {
  const f = fixture();
  const synced = [];
  f.game.onlineRoam = {
    syncRoom(room) {
      synced.push(room);
    },
  };
  await f.lobby.create();
  const t = f.transport();
  const roam = room([player(PLAYER_ID, 1, true), player(OTHER_ID, 2, true)], {
    status: "roam",
    sequence: 2,
  });
  t.receive({ type: "welcome", seq: 2, playerId: PLAYER_ID, room: roam });
  const updated = {
    ...roam,
    sequence: 3,
    players: [player(PLAYER_ID, 1, true)],
  };
  t.receive({
    type: "playerLeft",
    seq: 3,
    playerId: OTHER_ID,
    hostId: PLAYER_ID,
    room: updated,
  });
  assert.equal(
    f.calls.filter(([name]) => name === "startOnlineRoam").length,
    1,
  );
  assert.deepEqual(synced, [updated]);
  f.cleanup();
});

test("a results snapshot received on reconnect restores the official results screen", async () => {
  const f = fixture();
  await f.lobby.create();
  const t = f.transport();
  t.receive({ type: "welcome", playerId: PLAYER_ID, room: room() });
  const result = { timeMs: 195000, position: 1, bestLapMs: 62000 };
  const racing = room([player(PLAYER_ID, 1, true, { result })], {
    status: "racing",
    raceId: "midtown",
    laps: 3,
    sequence: 2,
    startedAt: 2000,
    startAt: 5000,
    seed: 42,
  });
  t.receive({
    type: "start",
    seq: 2,
    room: racing,
    startAt: 5000,
    serverNow: 2000,
  });
  const resultsRoom = { ...racing, status: "results", sequence: 3 };
  t.receive({
    type: "welcome",
    seq: 3,
    playerId: PLAYER_ID,
    room: resultsRoom,
  });
  assert.deepEqual(f.calls.at(-1), ["showOnlineResults", resultsRoom.players]);
  f.cleanup();
});

test("cold results welcome renders the official field without a race session or career rewards", async () => {
  const f = fixture();
  const shown = [];
  f.game.raceManager = { onlineSession: null };
  f.game.hud = {
    hideResults() {
      f.calls.push(["hideResults"]);
    },
    setRaceVisible() {},
    setLetterbox() {},
    hideCountdown() {},
    showResults(data) {
      shown.push(data);
    },
  };
  f.game.showOnlineResults = (rows) =>
    Game.prototype.showOnlineResults.call(f.game, rows);
  f.game.onlineLobby = f.lobby;
  const before = structuredClone(f.game.save);

  await f.lobby.join("ABC234");
  const t = f.transport();
  const own = { timeMs: 195000, position: 2, bestLapMs: 62000 };
  const rival = { timeMs: 190000, position: 1, bestLapMs: 63000 };
  const resultsRoom = room(
    [
      player(PLAYER_ID, 1, true, { result: own }),
      player(OTHER_ID, 2, true, { result: rival }),
    ],
    {
      status: "results",
      raceId: "midtown",
      laps: 3,
      sequence: 2,
      startedAt: 2000,
      startAt: 5000,
      seed: 42,
    },
  );
  t.receive({
    type: "welcome",
    seq: 2,
    playerId: PLAYER_ID,
    room: resultsRoom,
  });

  assert.equal(shown.length, 1);
  assert.equal(shown[0].name, "MIDTOWN MAYHEM");
  assert.equal(shown[0].position, 2);
  assert.equal(shown[0].time, 195);
  assert.equal(shown[0].best, 62);
  assert.equal(shown[0].payout, 0);
  assert.equal(shown[0].canRetry, false);
  assert.deepEqual(
    shown[0].fieldResults.map((row) => row.id),
    [OTHER_ID, PLAYER_ID],
  );
  assert.equal(f.game.raceManager.onlineSession, null);
  assert.equal(f.game.state, "results");
  assert.deepEqual(
    f.game._onlineResults.map((row) => row.id),
    [OTHER_ID, PLAYER_ID],
  );
  assert.deepEqual(f.game.save, before);
  assert.equal(
    f.calls.some(([name]) => name === "startOnlineRace"),
    false,
  );
  f.cleanup();
});

test("disconnected unready drivers do not block the host from starting", async () => {
  const f = fixture();
  await f.lobby.create();
  const t = f.transport();
  t.receive({
    type: "welcome",
    playerId: PLAYER_ID,
    room: room([
      player(PLAYER_ID, 1, true),
      player(OTHER_ID, 2, false, { connected: false }),
    ]),
  });
  assert.equal(f.lobby.canStart, true);
  f.cleanup();
});

test("a failed roam or race start leaves the session instead of hiding the lobby", async () => {
  for (const phase of ["roam", "racing"]) {
    const f = fixture();
    f.game[phase === "roam" ? "startOnlineRoam" : "startOnlineRace"] = () =>
      false;
    await f.lobby.create();
    const t = f.transport();
    if (phase === "roam") {
      t.receive({
        type: "welcome",
        playerId: PLAYER_ID,
        room: room([player(PLAYER_ID, 1, true)], { status: "roam" }),
      });
    } else {
      t.receive({ type: "welcome", playerId: PLAYER_ID, room: room() });
      t.receive({
        type: "start",
        seq: 2,
        startAt: 5000,
        serverNow: 2000,
        room: room([player(PLAYER_ID, 1, true)], {
          status: "racing",
          raceId: "midtown",
          laps: 3,
          sequence: 2,
          startedAt: 2000,
          startAt: 5000,
          seed: 42,
        }),
      });
    }
    assert.equal(f.lobby.active, false);
    assert.equal(f.lobby._opened, false);
    assert.deepEqual(t.calls.slice(-2), [["leave"], ["dispose"]]);
    assert.deepEqual(f.calls.at(-1), ["cancelOnlineLobby"]);
    f.cleanup();
  }
});

test("selected race start, official results and host return all stay in the same room", async () => {
  const f = fixture();
  await f.lobby.create();
  const t = f.transport();
  t.receive({ type: "welcome", playerId: PLAYER_ID, room: room() });
  const racing = room([player(PLAYER_ID, 1, true)], {
    status: "racing",
    raceId: "midtown",
    laps: 3,
    sequence: 2,
    startedAt: 2000,
    startAt: 5000,
    seed: 42,
  });
  t.receive({
    type: "start",
    seq: 2,
    room: racing,
    startAt: 5000,
    serverNow: 2000,
  });
  assert.deepEqual(f.calls.at(-1), ["startOnlineRace"]);
  assert.equal(f.lobby._opened, false);
  const result = { timeMs: 195000, position: 1, bestLapMs: 62000 };
  const row = {
    ...player(PLAYER_ID, 1, true, { result }),
    connected: undefined,
  };
  delete row.connected;
  const rows = [row];
  const resultsRoom = {
    ...racing,
    status: "results",
    sequence: 3,
    players: [player(PLAYER_ID, 1, true, { result })],
  };
  t.receive({ type: "results", seq: 3, rows, room: resultsRoom });
  assert.deepEqual(f.calls.at(-1), ["showOnlineResults", rows]);
  f.game.state = "results";
  assert.equal(f.lobby.canReturn, true);
  assert.equal(await f.lobby.returnToRoam(), true);
  assert.deepEqual(t.calls.at(-1), ["return"]);
  const returned = room(
    [
      player(PLAYER_ID, 1, true, {
        roamPose: { at: 3000, x: 10, y: 0, z: 20, yaw: 1, speed: 0 },
      }),
    ],
    {
      status: "roam",
      sequence: 4,
    },
  );
  t.receive({ type: "room", seq: 4, room: returned });
  assert.deepEqual(f.calls.slice(-3), [
    ["flush"],
    ["hideResults"],
    ["startOnlineRoam"],
  ]);
  assert.equal(f.game.state, "play");
  assert.equal(f.lobby.active, true);
  assert.equal(FakeTransport.instances.length, 1);
  f.cleanup();
});

test("starter and prerequisite-cleared races are available locally and online", async () => {
  assert.equal(
    Game.prototype.splitRaceUnlocked.call(
      { save: { completed: [] } },
      "dockside",
    ),
    true,
  );
  assert.equal(
    Game.prototype.splitRaceUnlocked.call(
      { save: { completed: [] } },
      "sunset",
    ),
    false,
  );
  assert.equal(
    Game.prototype.splitRaceUnlocked.call(
      { save: { completed: ["dockside"] } },
      "sunset",
    ),
    true,
  );

  const f = fixture();
  await f.lobby.create();
  const t = f.transport();
  t.receive({
    type: "welcome",
    playerId: PLAYER_ID,
    room: room([player(PLAYER_ID, 1, true)], { status: "roam" }),
  });
  assert.equal(await f.lobby.requestRace("dockside"), true);
  assert.deepEqual(t.calls.at(-1), ["race", "dockside"]);
  assert.equal(await f.lobby.requestRace("sunset"), false);
  const flushCount = f.calls.filter(([name]) => name === "flush").length;
  assert.equal(await f.lobby.requestRace("ring"), true);
  assert.deepEqual(t.calls.at(-1), ["race", "ring"]);
  assert.equal(
    f.calls.filter(([name]) => name === "flush").length,
    flushCount + 1,
  );

  const other = fixture();
  await other.lobby.create();
  const otherTransport = other.transport();
  otherTransport.receive({
    type: "welcome",
    playerId: OTHER_ID,
    room: room([player(PLAYER_ID, 1, true), player(OTHER_ID, 2, true)], {
      status: "roam",
    }),
  });
  assert.equal(await other.lobby.requestRace("ring"), false);
  assert.equal(
    otherTransport.calls.some(([name]) => name === "race"),
    false,
  );
  other.cleanup();
  f.cleanup();
});

test("an unconfirmed career write never sends an online race request", async () => {
  const f = fixture();
  await f.lobby.create();
  const t = f.transport();
  t.receive({
    type: "welcome",
    playerId: PLAYER_ID,
    room: room([player(PLAYER_ID, 1, true)], { status: "roam" }),
  });
  f.game.flushOnlineSave = async () => false;
  assert.equal(await f.lobby.requestRace("ring"), false);
  assert.equal(
    t.calls.some(([name]) => name === "race"),
    false,
  );
  assert.equal(f.lobby.active, false);
  f.cleanup();
});

test("explicit leave sends before disposal and restores career mode exactly once", async () => {
  const f = fixture();
  await f.lobby.create();
  f.lobby.leave();
  assert.deepEqual(f.transport().calls.slice(-2), [["leave"], ["dispose"]]);
  assert.equal(f.lobby.active, false);
  assert.deepEqual(f.calls, [["flush"], ["cancelOnlineLobby"]]);
  f.lobby.leave();
  assert.equal(
    f.calls.filter(([name]) => name === "cancelOnlineLobby").length,
    1,
  );
  f.cleanup();
});

test("a failed create or join restores career mode instead of leaving a hidden entry screen", async () => {
  for (const operation of ["create", "join"]) {
    const f = fixture();
    FakeTransport[`${operation}Handler`] = async () => ({
      ok: false,
      error: "network",
    });
    const result =
      operation === "create"
        ? await f.lobby.create()
        : await f.lobby.join("ABC234");
    assert.deepEqual(result, { ok: false, error: "network" });
    assert.equal(f.lobby.active, false);
    assert.equal(f.lobby._opened, false);
    assert.equal(f.transport().disposed, true);
    assert.equal(
      f.transport().calls.some(([name]) => name === "leave"),
      false,
    );
    assert.deepEqual(f.calls, [["flush"], ["cancelOnlineLobby"]]);
    f.cleanup();
  }
});

test("host room closure ends the local session without echoing a leave command", async () => {
  const f = fixture();
  await f.lobby.create();
  const t = f.transport();
  t.receive({ type: "welcome", playerId: PLAYER_ID, room: room() });
  t.receive({
    type: "room",
    room: room([], { status: "closed", hostId: null, sequence: 2 }),
  });
  assert.equal(t.disposed, true);
  assert.equal(
    t.calls.some(([name]) => name === "leave"),
    false,
  );
  assert.deepEqual(f.calls.at(-1), ["cancelOnlineLobby"]);
  f.cleanup();
});

test("leaving the entry screen before joining closes without creating a transport", () => {
  const f = fixture();
  f.lobby.show();
  assert.equal(f.lobby._opened, true);
  f.lobby.leave();
  assert.equal(f.lobby._opened, false);
  assert.equal(FakeTransport.instances.length, 0);
  assert.deepEqual(f.calls, [["cancelOnlineLobby"]]);
  f.cleanup();
});

for (const operation of ["create", "join"]) {
  test(`a late ${operation} completion after leave cannot reopen the UI`, async () => {
    const f = fixture();
    let release;
    let markStarted;
    const started = new Promise((resolve) => {
      markStarted = resolve;
    });
    FakeTransport[`${operation}Handler`] = (transport) =>
      new Promise((resolve) => {
        markStarted();
        release = () => {
          transport.code = "ABC234";
          resolve({ ok: true, code: transport.code });
        };
      });
    const pending =
      operation === "create" ? f.lobby.create() : f.lobby.join("ABC234");
    await started;
    f.lobby.leave();
    release();
    assert.deepEqual(await pending, { ok: false, error: "disposed" });
    assert.equal(f.lobby.active, false);
    assert.equal(f.lobby._opened, false);
    assert.equal(f.transport().disposed, true);
    f.cleanup();
  });
}

test("leaving during the asynchronous save flush prevents a late create or race command", async () => {
  const f = fixture();
  let release;
  f.game.flushOnlineSave = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const pending = f.lobby.create();
  f.lobby.leave();
  release();
  assert.deepEqual(await pending, { ok: false, error: "disposed" });
  assert.equal(
    f.transport().calls.some(([name]) => name === "create"),
    false,
  );
  assert.equal(f.lobby._opened, false);
  f.cleanup();
});

test("any online player can request parkour without a career flush or host gate", async () => {
  const f = fixture();
  await f.lobby.create();
  const t = f.transport();
  const roam = room([player(PLAYER_ID, 1, true), player(OTHER_ID, 2, true)], {
    status: "roam",
    sequence: 2,
  });
  t.receive({ type: "welcome", playerId: OTHER_ID, room: roam });
  const flushes = f.calls.filter(([name]) => name === "flush").length;
  assert.equal(f.lobby.requestParkour("jump"), true);
  assert.deepEqual(t.calls.at(-1), ["parkour", "jump"]);
  assert.equal(f.calls.filter(([name]) => name === "flush").length, flushes);
  assert.equal(f.lobby.requestParkour("bogus"), false);
  f.cleanup();
});

test("parkour packets own the active event, reconnect with a forced resync, and restore roam on clear", async () => {
  const f = fixture();
  await f.lobby.create();
  const t = f.transport();
  const roam = room([player(PLAYER_ID, 1, true), player(OTHER_ID, 2, true)], {
    status: "roam",
    sequence: 2,
  });
  t.receive({ type: "welcome", playerId: PLAYER_ID, room: roam });
  const value = createParkourEvent(
    "stunt",
    [
      { id: PLAYER_ID, number: 1 },
      { id: OTHER_ID, number: 2 },
    ],
    3000,
  );
  const active = {
    active: true,
    apply(event) {
      callsPush(["apply", event]);
    },
    resync(event) {
      callsPush(["resync", event]);
    },
    syncRoom(room) {
      callsPush(["syncRoom", room]);
    },
  };
  const callsPush = ([name, value]) => f.calls.push([name, value]);
  f.game.onlineParkour = active;
  f.game.startOnlineParkour = (event, options) => {
    f.calls.push(["startParkour", event, options]);
    return true;
  };

  t.receive({ type: "parkour", seq: 3, event: value });
  assert.deepEqual(f.calls.at(-1), [
    "startParkour",
    value,
    { transport: t, room: roam, resume: false, ranking: null },
  ]);
  assert.equal(f.lobby.parkourEvent, value);
  assert.equal(f.lobby.parkourRanking, null);
  const roamStarts = f.calls.filter(
    ([name]) => name === "startOnlineRoam",
  ).length;
  const updated = { ...roam, sequence: 4 };
  t.receive({ type: "room", seq: 4, room: updated });
  assert.equal(
    f.calls.filter(([name]) => name === "startOnlineRoam").length,
    roamStarts,
  );
  assert.deepEqual(f.calls.at(-1), ["syncRoom", updated]);

  t.receive({
    type: "welcome",
    seq: 5,
    playerId: PLAYER_ID,
    room: { ...roam, sequence: 5 },
  });
  t.receive({ type: "parkour", seq: 6, event: value });
  assert.deepEqual(f.calls.at(-1), [
    "startParkour",
    value,
    {
      transport: t,
      room: { ...roam, sequence: 5 },
      resume: true,
      ranking: null,
    },
  ]);

  value.phase = "results";
  value.activeIndex = value.attempts.length;
  value.nextTurnAt = null;
  const ranking = [OTHER_ID, PLAYER_ID];
  t.receive({ type: "parkour", seq: 7, event: value, ranking });
  assert.equal(f.lobby.parkourRanking, ranking);
  assert.deepEqual(f.calls.at(-1), [
    "startParkour",
    value,
    {
      transport: t,
      room: { ...roam, sequence: 5 },
      resume: false,
      ranking,
    },
  ]);
  assert.equal(f.lobby.canReturn, true);
  assert.equal(await f.lobby.returnToRoam(), true);
  assert.deepEqual(t.calls.at(-1), ["parkourReturn"]);
  t.receive({ type: "parkour", seq: 8, event: null });
  assert.equal(f.lobby.parkourEvent, null);
  assert.equal(f.lobby.parkourRanking, null);
  assert.deepEqual(f.calls.at(-1), ["endOnlineParkour", { restoreRoam: true }]);
  f.cleanup();
});

test("room voice is opt-in and leaves on disconnect or lobby close", async () => {
  const join = clickable();
  const f = fixture({ onlineVoiceJoin: join });
  assert.equal(FakeVoice.instances.length, 1);
  const voice = FakeVoice.instances[0];
  assert.equal(voice.joinCalls, 0);
  await f.lobby.create();
  f.transport().receive({ type: "welcome", playerId: PLAYER_ID, room: room() });
  assert.equal(voice.joinCalls, 0);
  join.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(voice.joinCalls, 1);

  f.transport().receive({ type: "status", status: "reconnecting", attempt: 1 });
  assert.equal(voice.leaveCalls, 1);
  assert.equal(voice.joined, false);
  join.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(voice.joinCalls, 2);
  f.lobby.close();
  assert.equal(voice.leaveCalls, 2);
  assert.equal(voice.joined, false);
  f.cleanup();
});

test("online lobby only sends career-owned car selections", async () => {
  const f = fixture();
  await f.lobby.create();
  const transport = f.transport();
  transport.receive({ type: "welcome", playerId: PLAYER_ID, room: room() });
  assert.equal(f.lobby.setCar("gt63"), false);
  assert.deepEqual(transport.calls, [["create"]]);
  f.cleanup();
});
