import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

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
const { LocalMulti } = await import("../src/game/localMulti.js");
const { SplitParkourCoordinator } = await import("../src/game/splitParkour.js");
const { PARKOUR_BY_ID, PARKOUR_COUNTDOWN_MS, PARKOUR_INTERMISSION_MS } =
  await import("../src/game/parkour.js");

const ZERO = {
  throttle: 0,
  brake: 0,
  steer: 0,
  handbrake: false,
  boost: false,
  shiftUp: false,
  shiftDown: false,
};

function classList() {
  const values = new Set();
  return {
    add(name) {
      values.add(name);
    },
    remove(name) {
      values.delete(name);
    },
    contains(name) {
      return values.has(name);
    },
    toggle(name, force) {
      if (force === undefined ? !values.has(name) : force) values.add(name);
      else values.delete(name);
    },
  };
}

class FakeVehicle {
  constructor(slot) {
    this.slot = slot;
    this.pos = { x: 100 + slot * 10, z: 200 + slot * 10 };
    this.y = 0;
    this.yaw = 0;
    this.vLong = 0;
    this.vLat = 0;
    this.yawRate = 0;
    this.speedMs = 0;
    this.speedKmh = 0;
    this.topSpeedMs = 60;
    this.gear = 1;
    this.mass = 1200;
    this.halfLength = 2.2;
    this.halfWidth = 0.95;
    this.damageLocked = false;
    this._carHitCd = 0;
    this.damageCalls = 0;
    this.updateCalls = [];
    this.poseCalls = [];
    this.root = {};
    this.def = { brand: "TEST", name: `CAR ${slot + 1}` };
    this.audioState = () => ({});
    this.forward = () => ({ x: Math.sin(this.yaw), z: Math.cos(this.yaw) });
    this.left = () => ({ x: Math.cos(this.yaw), z: -Math.sin(this.yaw) });
  }

  setPose(x, z, yaw) {
    this.pos.x = x;
    this.pos.z = z;
    this.yaw = yaw;
    this.y = 0;
    this.vLong = 0;
    this.vLat = 0;
    this.yawRate = 0;
    this.poseCalls.push({ x, z, yaw });
  }

  _syncTransform() {}
  setNight() {}
  update(dt, controls) {
    this.updateCalls.push({ dt, controls });
    this.pos.x += (controls?.throttle || 0) * dt;
    return null;
  }

  applyDamage() {
    this.damageCalls++;
  }
  dispose() {}
}

function makeHarness(playerCount = 2) {
  const worldCourse = {
    id: "stunt",
    barrier: {},
    barrierMesh: { visible: true },
  };
  const calls = { barriers: [], traffic: [], physics: [], career: 0 };
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    state: "split",
    time: 0,
    voteOpen: false,
    raceManager: null,
    save: { completed: ["dockside"] },
    input: {
      pressed(code) {
        return this.edge.has(code);
      },
      edge: new Set(),
      padSlots: Array.from({ length: playerCount }, (_, slot) => slot)
        .filter((slot) => slot > 0)
        .map((slot) => ({ index: 6 + slot, edge: new Set(), back: false })),
      consumeShift: () => ({ up: false, down: false }),
      releasePads() {},
    },
    sky: { night: false, update() {} },
    audio: {
      countdown() {},
      ui() {},
      update() {},
      releaseVoices() {},
      deny() {},
    },
    camera: { update() {}, snap() {}, setMode() {} },
    cameraObject: { position: { x: 0, y: 0, z: 0 } },
    world: {
      parkourCourses: [worldCourse],
      groundHeightAt: (_x, _z, fallback) => fallback || 0,
      update() {},
      setRaceMode() {},
    },
    traffic: {
      update(...args) {
        calls.traffic.push(args);
      },
    },
    physics: {
      update(...args) {
        calls.physics.push(args);
      },
    },
    effects: { update() {} },
    hud: { hideCountdown() {}, hide() {}, hidePrompt() {} },
    _setBarrier(course, open) {
      calls.barriers.push({ id: course.id, open });
      course._open = open;
      if (course.barrierMesh) course.barrierMesh.visible = !open;
    },
    _hideSplitPrompt() {},
    _handleCameraKeys() {},
    _updateSplitVote() {},
    _splitOptionsPressed: () => false,
    _updateSplitCityPrompt() {},
    _syncPadUi() {},
    _syncClock() {},
    parkourLock() {
      throw new Error("split parkour must not call career parkourLock");
    },
    _updateParkour() {
      calls.career++;
      return false;
    },
    addMoney() {
      calls.career++;
    },
    saveNow() {
      calls.career++;
    },
    autosave() {
      calls.career++;
    },
    syncPlayerDamage() {
      calls.career++;
    },
    writeSave() {
      calls.career++;
    },
  });
  const players = Array.from({ length: playerCount }, (_, slot) => ({
    slot,
    name: `P${slot + 1}`,
    vehicle: new FakeVehicle(slot),
    cam: { update() {}, snap() {} },
    camera: {},
    padIndex: slot > 0 ? 6 + slot : null,
    device: slot === 0 ? "keyboard" : "pad",
    garage: false,
  }));
  const multi = Object.create(LocalMulti.prototype);
  Object.assign(multi, {
    game,
    players,
    cells: [],
    active: true,
    overlay: null,
    resultsEl: null,
    resultsOpen: false,
    extraVehicles: () => players.slice(1).map((p) => p.vehicle),
    snapCameras() {},
    hideSplitResults() {
      this.resultsOpen = false;
    },
  });
  const coordinator = new SplitParkourCoordinator(game);
  multi.splitParkour = coordinator;
  game.multi = multi;
  game.player = players[0].vehicle;
  return { game, multi, coordinator, players, worldCourse, calls };
}

function beginRunning(coordinator) {
  coordinator.start("stunt");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
}

function advanceToGuest(coordinator, game) {
  beginRunning(coordinator);
  game.input.edge.add("KeyR");
  coordinator.update(0.001);
  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  assert.equal(coordinator.activeSlot, 1);
}

test("split controller follows active Xbox pad when Steam virtual pad is idle", () => {
  const multi = Object.create(LocalMulti.prototype);
  const player = { slot: 1, padIndex: 0 };
  const virtual = { index: 0, rawEdge: new Set(), throttle: 0, brake: 0, steer: 0 };
  const xbox = { index: 1, rawEdge: new Set(), throttle: 1, brake: 0, steer: 0 };
  const claimed = new Map([[0, 1]]);
  multi.players = [player];
  multi.game = {
    input: {
      padSlots: [virtual, xbox],
      padTaken: (index) => claimed.has(index),
      padClaims: claimed,
      claimPad: (index, slot) => claimed.set(index, slot),
    },
  };
  const slot = multi.padSlotFor(0);
  assert.equal(slot, xbox);
  assert.equal(player.padIndex, 1);
  assert.equal(claimed.has(0), false);
  assert.equal(claimed.get(1), 1);
});

test("LocalMulti locks countdown and inactive controls without consulting career parkour", () => {
  const { multi, coordinator, game } = makeHarness();
  multi.rawControls = () => ({ ...ZERO, throttle: 1 });
  coordinator.start("stunt");

  assert.deepEqual(multi.controlsFor(0), ZERO);
  assert.deepEqual(multi.controlsFor(1), ZERO);
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  assert.equal(multi.controlsFor(0).throttle, 1);
  assert.deepEqual(multi.controlsFor(1), ZERO);
  assert.equal(game.voteOpen, false);
});

test("split parkour records reset and forfeit during countdown as DNF", () => {
  for (const [code, reason] of [
    ["KeyR", "reset"],
    ["KeyX", "forfeit"],
  ]) {
    const { coordinator, game } = makeHarness();
    coordinator.start("stunt");
    assert.equal(coordinator.phase, "countdown");
    game.input.edge.add(code);

    coordinator.update(0.001);

    assert.equal(coordinator.phase, "intermission");
    assert.equal(coordinator.event.attempts[0].status, "dnf");
    assert.equal(coordinator.event.attempts[0].reason, reason);
    coordinator.update(PARKOUR_INTERMISSION_MS / 1000);
    coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
    assert.equal(coordinator.activeSlot, 1);
  }
});

test("LocalMulti simulates only the running active car", () => {
  const { multi, coordinator, players } = makeHarness();
  coordinator.start("stunt");
  multi.update(1 / 60);
  assert.equal(players[0].vehicle.updateCalls.length, 0);
  assert.equal(players[1].vehicle.updateCalls.length, 0);

  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  multi.update(1 / 60);
  assert.equal(players[0].vehicle.updateCalls.length, 1);
  assert.equal(players[1].vehicle.updateCalls.length, 0);
});

test("split parkour excludes frozen cars from local car-car collisions and damage", () => {
  const { multi, coordinator, players } = makeHarness();
  coordinator.start("stunt");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  const active = players[0].vehicle;
  const inactive = players[1].vehicle;
  inactive.pos.x = active.pos.x;
  inactive.pos.z = active.pos.z;
  active.vLong = 20;
  const before = { x: inactive.pos.x, z: inactive.pos.z };

  multi._collideCars(1 / 60);

  assert.deepEqual({ x: inactive.pos.x, z: inactive.pos.z }, before);
  assert.equal(inactive.vLong, 0);
  assert.equal(inactive.damageCalls, 0);
});

test("Game split updates drive the coordinator instead of career parkour for every driver", () => {
  const { game, multi, coordinator, calls } = makeHarness();
  coordinator.start("stunt");
  const originalUpdate = coordinator.update.bind(coordinator);
  let coordinatorTicks = 0;
  coordinator.update = (dt) => {
    coordinatorTicks++;
    return originalUpdate(dt);
  };

  Game.prototype.update.call(game, 1 / 60, { presentation: false });

  assert.equal(coordinatorTicks, 1);
  assert.equal(calls.career, 0);
  assert.equal(game.parkourBusy(), true);
});

test("parkour countdown, intermission, and results never pass a null driver to traffic", () => {
  const { game, coordinator, players, calls } = makeHarness();
  coordinator.start("stunt");

  Game.prototype.update.call(game, 1 / 60, { presentation: false });
  assert.equal(
    calls.traffic.length,
    0,
    "frozen countdown traffic must not dereference a null driver",
  );

  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  Game.prototype.update.call(game, 1 / 60, { presentation: false });
  assert.equal(calls.traffic.length, 1);
  assert.equal(calls.traffic[0][1], players[0].vehicle);

  coordinator.event.phase = "intermission";
  Game.prototype.update.call(game, 1 / 60, { presentation: false });
  assert.equal(calls.traffic.length, 1);

  coordinator.event.phase = "results";
  coordinator.event.activeIndex = coordinator.event.attempts.length;
  Game.prototype.update.call(game, 1 / 60, { presentation: false });
  assert.equal(calls.traffic.length, 1);
});

test("traffic and physics receive only the active parkour vehicle, including a guest turn", () => {
  const { game, coordinator, players, calls } = makeHarness();
  advanceToGuest(coordinator, game);

  Game.prototype.update.call(game, 1 / 60, { presentation: false });

  assert.equal(calls.traffic.at(-1)[1], players[1].vehicle);
  assert.equal(calls.traffic.at(-1)[3], null);
  assert.equal(calls.physics.at(-1)[1], players[1].vehicle);
  assert.equal(calls.physics.at(-1)[3], null);
});

test("split parkour samples the final gate after the active vehicle moves", () => {
  const { game, multi, coordinator, players } = makeHarness();
  coordinator.start("stunt");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  const attempt = coordinator.event.attempts[0];
  const gate = coordinator.course.finish;
  attempt.checkpoint = coordinator.course.gates.length - 1;
  const active = players[0].vehicle;
  active.update = function update(dt, controls) {
    this.updateCalls.push({ dt, controls });
    this.pos.x = gate.x;
    this.pos.z = gate.z;
    this.y = gate.y;
    return null;
  };
  multi.rawControls = () => ({ ...ZERO, throttle: 1 });

  Game.prototype.update.call(game, 1 / 60, { presentation: false });

  assert.equal(attempt.status, "finished");
  assert.equal(attempt.reason, "finished");
});

test("single-player freeroam still calls its existing career parkour path", () => {
  const game = Object.create(Game.prototype);
  const calls = [];
  game._updateSpeedRecord = () => calls.push("speed");
  game._updateParkour = () => {
    calls.push("parkour");
    return true;
  };
  Game.prototype.updateFreeroamChallenges.call(game, 1 / 60);
  assert.deepEqual(calls, ["speed", "parkour"]);
});

test("shared free roam disposes the event, restores poses, and closes barriers", () => {
  const { game, coordinator, multi, worldCourse } = makeHarness();
  const before = {
    x: game.player.pos.x,
    z: game.player.pos.z,
    yaw: game.player.yaw,
  };
  coordinator.start("stunt");
  game.vote = { close() {} };
  game.cameraMode = "hood";

  Game.prototype.splitFreeRoam.call(game);

  assert.equal(coordinator.active, false);
  assert.equal(game.state, "split");
  assert.deepEqual(
    { x: game.player.pos.x, z: game.player.pos.z, yaw: game.player.yaw },
    before,
  );
  assert.equal(worldCourse._open, false);
  assert.equal(multi.resultsOpen, false);
});

test("switching to a city race disposes split parkour before starting the race", () => {
  const { game, coordinator, worldCourse } = makeHarness();
  const order = [];
  coordinator.start("stunt");
  game.raceManager = {
    split: false,
    startSplit(id) {
      order.push(`start:${id}`);
      return true;
    },
  };
  const originalStop = coordinator.stop.bind(coordinator);
  coordinator.stop = () => {
    order.push("stop");
    return originalStop();
  };

  assert.equal(Game.prototype.startSplitCityRace.call(game, "dockside"), true);
  assert.deepEqual(order, ["stop", "start:dockside"]);
  assert.equal(worldCourse._open, false);
});

test("switching to a voted race disposes split parkour before starting the race", () => {
  const { game, coordinator, worldCourse } = makeHarness();
  const order = [];
  coordinator.start("stunt");
  game.raceManager = {
    _splitLaps: 2,
    startSplit(id) {
      order.push(`start:${id}`);
      return true;
    },
  };
  const originalStop = coordinator.stop.bind(coordinator);
  coordinator.stop = () => {
    order.push("stop");
    return originalStop();
  };

  Game.prototype.startVotedRace.call(game, "dockside");
  assert.deepEqual(order, ["stop", "start:dockside"]);
  assert.equal(worldCourse._open, false);
});

test("LocalMulti.stop disposes split parkour before releasing drivers and career barriers", () => {
  const { game, multi, coordinator, players } = makeHarness();
  const order = [];
  coordinator.start("stunt");
  const originalStop = coordinator.stop.bind(coordinator);
  coordinator.stop = () => {
    order.push("parkour");
    return originalStop();
  };
  game.clearParkourRuns = () => order.push("career-barriers");
  game.input.releasePads = () => order.push("pads");
  game.audio.releaseVoices = () => order.push("voices");
  game.scene = { remove() {} };
  game.splitGarage = { closeAll() {} };
  multi.prevPlayer = null;
  multi.overlay = null;
  multi.resultsEl = null;

  globalThis.document = { body: { classList: { remove() {} } } };
  try {
    LocalMulti.prototype.stop.call(multi);
  } finally {
    delete globalThis.document;
  }

  assert.deepEqual(order.slice(0, 4), [
    "parkour",
    "career-barriers",
    "pads",
    "voices",
  ]);
  assert.equal(
    players.length,
    2,
    "the test fixture retains its player references",
  );
  assert.equal(multi.active, false);
  assert.equal(coordinator.active, false);
});

test("the game loop keeps the active parkour control prompt visible", () => {
  const { game, multi, coordinator } = makeHarness();
  let promptCalls = 0;
  let hideCalls = 0;
  let gateCalls = 0;
  game.parkourBusy = () => false;
  game._trafficViews = () => [];
  game._updateSplitCityPrompt = () => {
    promptCalls++;
  };
  game._hideSplitPrompt = () => {
    hideCalls++;
  };
  game._gateCheckIn = () => {
    gateCalls++;
  };
  game._checkInDrivers = () => [];
  multi.update = () => {};
  coordinator.start("stunt");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);

  Game.prototype.update.call(game, 1 / 60);

  assert.equal(promptCalls, 1);
  assert.equal(hideCalls, 0);
  assert.equal(gateCalls, 0);
});

test("the local parkour HUD renders GO before switching to the running timer", () => {
  const { game, multi, coordinator } = makeHarness();
  const race = { classList: classList(), innerHTML: "" };
  const cell = { classList: classList() };
  multi.cells = [
    {
      speed: { textContent: "" },
      meter: { style: {} },
      gear: { textContent: "" },
      car: { textContent: "" },
      tag: { textContent: "" },
      cell,
      race,
      lastSpeed: -1,
      lastPct: -1,
      lastGear: -1,
      lastCar: "",
      lastTag: "",
      lastRace: "",
      mapCtx: null,
      mapPx: 0,
    },
  ];
  multi.drawCellMap = () => {};
  coordinator.start("stunt");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);

  multi.updateCell(0);
  assert.match(race.innerHTML, />GO</);

  coordinator.update(0.75);
  multi.updateCell(0);
  assert.doesNotMatch(race.innerHTML, />GO</);
  assert.match(race.innerHTML, / S</);
});

test("parkour results suppress race voting and city interactions until free roam", () => {
  const { game, coordinator, calls } = makeHarness();
  const voteCalls = [];
  game.vote = {
    isOpen: false,
    open: () => voteCalls.push("open"),
    update() {},
  };
  game.input.pressed = (code) => code === "KeyV";
  coordinator.start("stunt");
  coordinator.event.phase = "results";
  coordinator.event.activeIndex = coordinator.event.attempts.length;
  game.state = "splitResults";

  Game.prototype._updateSplitVote.call(game, 1 / 60);
  assert.deepEqual(voteCalls, []);

  game.state = "split";
  let promptCalls = 0;
  game.splitGarage = {
    update: () => {
      promptCalls++;
      return "";
    },
    open: new Set(),
  };
  game._gateCheckIn = () => null;
  Game.prototype._updateSplitCityPrompt.call(game, 1 / 60);
  assert.equal(promptCalls, 0);
  assert.equal(calls.career, 0);
});
