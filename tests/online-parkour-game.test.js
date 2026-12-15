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

function harness() {
  const calls = [];
  const pressed = new Set();
  const player = {
    pos: { x: 0, z: 0 },
    y: 0,
    yaw: 0,
    vLong: 0,
    vLat: 0,
    speedKmh: 0,
    damageLocked: false,
    def: { id: "sp320" },
    setNight() {},
    audioState() {
      return {};
    },
    update(dt, controls) {
      calls.push(["drive", dt, controls]);
      return null;
    },
  };
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    state: "play",
    time: 0,
    player,
    multi: null,
    nav: null,
    save: { money: 123, completed: [], settings: {} },
    input: {
      throttle: 1,
      brake: 0,
      steer: 0,
      handbrake: false,
      boost: false,
      pressed(code) {
        return pressed.has(code);
      },
      consumeShift() {
        return { up: false, down: false };
      },
    },
    sky: { night: false, update() {} },
    world: {
      updateSimulation() {},
      setRaceMode(value) {
        calls.push(["raceMode", value]);
      },
    },
    traffic: { update() {} },
    physics: {
      update() {
        return 0;
      },
    },
    effects: { update() {} },
    camera: { update() {}, addShake() {} },
    cameraObject: { position: { x: 0, y: 0, z: 0 } },
    audio: {
      update() {},
      deny() {
        calls.push(["deny"]);
      },
    },
    hud: {
      setRaceVisible() {},
      update() {},
      setObjective() {},
      setNav() {},
      hidePrompt() {},
      hideCountdown() {},
      hideResults() {},
      setLetterbox() {},
    },
    raceManager: { active: false, phase: "idle", online: true },
    autosaveTimer: 999,
    _miniAcc: 999,
    _syncClock() {},
    _handleCameraKeys() {},
    _guardSideBridges() {},
    handleInteractions() {
      throw new Error("career interactions must not run during online parkour");
    },
    updateFreeroamChallenges() {
      throw new Error("career challenges must not run during online parkour");
    },
    updateDriftChain() {
      throw new Error(
        "career drift rewards must not run during online parkour",
      );
    },
    _updateRedLightBonus() {
      throw new Error("career bonuses must not run during online parkour");
    },
    _updateObjective() {
      throw new Error("career objective must not replace parkour objective");
    },
    parkourLock() {
      throw new Error("career parkour lock must not run during online parkour");
    },
    resetCar() {
      throw new Error("reset must forfeit an active online parkour turn");
    },
    openMap() {
      throw new Error("map must stay closed during online parkour");
    },
    openPause() {
      throw new Error("pause must stay closed during online parkour");
    },
    toast(...args) {
      calls.push(["toast", ...args]);
    },
  });
  const controls = {
    throttle: 0.25,
    brake: 0,
    steer: -0.5,
    handbrake: false,
    boost: false,
  };
  game.onlineParkour = {
    active: true,
    controls() {
      return controls;
    },
    update(dt) {
      calls.push(["parkourUpdate", dt]);
    },
    forfeit() {
      calls.push(["forfeit"]);
      return true;
    },
  };
  return { game, calls, pressed, controls };
}

test("online parkour owns driving controls and suppresses career interactions and rewards", () => {
  const f = harness();
  Game.prototype.update.call(f.game, 1 / 60, { presentation: false });
  assert.equal(f.game.parkourBusy(), true);
  assert.deepEqual(
    f.calls.find(([name]) => name === "drive"),
    [
      "drive",
      1 / 60,
      {
        ...f.controls,
        shiftUp: false,
        shiftDown: false,
      },
    ],
  );
  assert.deepEqual(
    f.calls.filter(([name]) => name === "parkourUpdate"),
    [["parkourUpdate", 1 / 60]],
  );
  assert.equal(f.calls.find(([name]) => name === "raceMode")[1], true);
});

test("reset forfeits only the active online turn while map and pause remain blocked", () => {
  const f = harness();
  f.pressed.add("KeyR");
  Game.prototype.update.call(f.game, 1 / 60, { presentation: false });
  assert.deepEqual(
    f.calls.filter(([name]) => name === "forfeit"),
    [["forfeit"]],
  );

  const paused = harness();
  paused.game.onlineParkour = { active: true };
  paused.game.pauseScreen = {
    classList: {
      remove() {
        paused.calls.push(["pauseScreen"]);
      },
    },
  };
  paused.game.syncPauseSettings = () => paused.calls.push(["pauseSettings"]);
  Game.prototype.openPause.call(paused.game);
  assert.equal(paused.game.state, "play");
  assert.deepEqual(paused.calls, [
    ["deny"],
    [
      "toast",
      "NO PAUSE",
      "Online parkour in progress",
      "Every driver is competing live",
      "",
    ],
  ]);
});

test("active online parkour routes ordinary updates to apply and reconnects through resync", () => {
  const f = harness();
  const calls = [];
  f.game.onlineParkour = {
    active: true,
    apply(...args) {
      calls.push(["apply", ...args]);
      return true;
    },
    resync(...args) {
      calls.push(["resync", ...args]);
      return true;
    },
  };
  const event = { courseId: "stunt", phase: "running" };
  const transport = { playerId: "driver" };
  const room = { code: "ABC234" };
  const ranking = ["driver"];

  assert.equal(
    Game.prototype.startOnlineParkour.call(f.game, event, {
      transport,
      room,
      ranking,
    }),
    true,
  );
  assert.equal(
    Game.prototype.startOnlineParkour.call(f.game, event, {
      transport,
      room,
      ranking,
      resume: true,
    }),
    true,
  );
  assert.deepEqual(calls, [
    ["apply", event, ranking],
    ["resync", event, transport, room, ranking],
  ]);
});

test("online parkour results show DNF and zero payout without touching career progress", () => {
  const f = harness();
  const before = structuredClone(f.game.save);
  let disposed = 0;
  f.game.driver = { id: "driver" };
  f.game.onlineParkour = {
    active: true,
    course: { name: "APEX PARKOUR TOWER" },
    dispose() {
      disposed++;
    },
  };
  f.game.hud.showResults = (data) => f.calls.push(["results", data]);
  const rows = [
    {
      id: "driver",
      number: 1,
      username: "Driver",
      position: 2,
      result: {
        position: 2,
        timeMs: null,
        bestLapMs: null,
        dnf: true,
        reason: "timeout",
      },
    },
  ];
  Game.prototype.showOnlineParkourResults.call(f.game, rows);
  const data = f.calls.find(([name]) => name === "results")[1];
  assert.equal(data.dnf, true);
  assert.equal(data.reason, "timeout");
  assert.equal(data.payout, 0);
  assert.equal(data.fieldResults, rows);
  assert.equal(f.game.state, "results");
  assert.deepEqual(f.game.save, before);

  f.game.startOnlineRoam = (options) => {
    f.calls.push(["roam", options]);
    return true;
  };
  assert.equal(
    Game.prototype.endOnlineParkour.call(f.game, { restoreRoam: true }),
    true,
  );
  assert.equal(disposed, 1);
  assert.deepEqual(f.calls.at(-1), ["roam", { resume: true }]);
});
