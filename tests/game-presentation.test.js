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

function fixture() {
  const calls = [];
  const record =
    (name, result) =>
    (...args) => {
      calls.push({ name, args });
      return result;
    };
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    state: "play",
    time: 0,
    autosaveTimer: 20,
    _miniAcc: 0,
    _syncPadUi: record("syncPad"),
    _syncClock: record("clock"),
    _handleCameraKeys: record("cameraKeys"),
    parkourLock: record("parkourLock"),
    parkourBusy: () => false,
    _guardSideBridges: record("bridges"),
    handleInteractions: record("interactions"),
    updateFreeroamChallenges: record("challenges"),
    updateDriftChain: record("driftChain"),
    _updateRedLightBonus: record("redLight"),
    _updateObjective: record("objective"),
    _raceState: record("raceState", {}),
    save: {},
    updateFuel: record("fuel"),
    _watchWreck: record("wreck"),
    autosave: record("autosave"),
    world: {
      setRaceMode: record("raceMode"),
      updateSimulation: record("worldSimulation"),
      update: record("world"),
    },
    traffic: { update: record("traffic") },
    weather: { update: record("weather") },
    sky: { night: 0, update: record("sky") },
    cameraObject: { position: { x: 0, y: 0, z: 0 } },
    camera: { update: record("camera"), addShake: record("shake") },
    player: {
      pos: { x: 0, z: 0 },
      speedKmh: 0,
      setNight: record("night"),
      update: record("player", null),
      audioState: () => ({}),
    },
    input: {
      throttle: 1,
      brake: 0,
      steer: 0,
      handbrake: false,
      boost: false,
      pressed: () => false,
      consumeShift: () => ({ up: false, down: false }),
      padConnected: false,
    },
    raceManager: { active: false, online: false, phase: "idle" },
    hud: {
      setRaceVisible: record("raceVisible"),
      setObjective: record("hudObjective"),
      update: record("hud"),
    },
    nav: null,
    physics: null,
    onlineRoam: null,
    effects: { update: record("effects") },
    minimap: { draw: record("minimap") },
    audio: { update: record("audio") },
  });
  return { game, calls };
}

test("catch-up steps advance driving and collider state without repeating presentation", () => {
  const { game, calls } = fixture();
  game.update(1 / 60, { presentation: false, presentationDt: 0.2 });

  assert.equal(calls.filter(({ name }) => name === "player").length, 1);
  // Background traffic runs at 30 Hz while the car is creeping (speed 0), so a
  // single 1/60 s catch-up step does not advance it.
  assert.equal(calls.filter(({ name }) => name === "traffic").length, 0);
  assert.equal(
    calls.filter(({ name }) => name === "worldSimulation").length,
    1,
  );
  assert.deepEqual(calls.find(({ name }) => name === "player").args, [
    1 / 60,
    {
      throttle: 1,
      brake: 0,
      steer: 0,
      handbrake: false,
      boost: false,
      shiftUp: false,
      shiftDown: false,
    },
    game.world,
  ]);
  assert.deepEqual(calls.find(({ name }) => name === "worldSimulation").args, [
    1 / 60,
  ]);
  for (const name of [
    "weather",
    "sky",
    "world",
    "camera",
    "effects",
    "hud",
    "minimap",
    "audio",
  ]) {
    assert.equal(
      calls.some(({ name: called }) => called === name),
      false,
      `${name} must wait for presentation`,
    );
  }
});

test("the results screen keeps retrying an unacknowledged online finish", () => {
  const { game, calls } = fixture();
  game.state = "results";
  game.raceManager = {
    active: true,
    online: true,
    onlineSession: {},
    wallRoute: [],
    update(...args) {
      calls.push({ name: "onlineResultsUpdate", args });
    },
  };
  game.update(1 / 60, { presentation: false, presentationDt: 0.2 });
  assert.deepEqual(
    calls.find(({ name }) => name === "onlineResultsUpdate").args,
    [1 / 60, { presentation: false, presentationDt: 0.2 }],
  );
});

test("the final catch-up step presents accumulated frame time while simulating one fixed step", () => {
  const { game, calls } = fixture();
  game.update(1 / 60, { presentation: true, presentationDt: 0.2 });

  assert.deepEqual(calls.find(({ name }) => name === "player").args[0], 1 / 60);
  assert.deepEqual(calls.find(({ name }) => name === "world").args, [
    1 / 60,
    game.player.pos,
    game.sky,
    0.2,
  ]);
  for (const name of ["weather", "sky", "camera", "effects", "hud", "audio"]) {
    const call = calls.find(({ name: called }) => called === name);
    assert.ok(call, `${name} must run on the presentation step`);
    assert.equal(call.args[0], 0.2, `${name} must use accumulated frame time`);
  }
  assert.equal(
    calls.some(({ name }) => name === "worldSimulation"),
    false,
    "the full world update owns the final collider simulation step",
  );
});
