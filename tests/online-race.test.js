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

const { OnlineRace } = await import("../src/game/online-race.js");
const { RaceManager } = await import("../src/game/race.js");
import { RACE_BY_ID } from "../src/data.js";

const PLAYER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const racer = (id, number, extra = {}) => ({
  id,
  username: id === PLAYER_ID ? "Driver" : "Rival",
  number,
  slot: number - 1,
  carId: "sp320",
  ready: true,
  result: null,
  lastState: null,
  roamPose: null,
  connected: true,
  ...extra,
});

function vehicle() {
  return {
    pos: { x: 0, y: 0, z: 0 },
    y: 0,
    yaw: 0,
    vLong: 0,
    vLat: 0,
    yawRate: 0,
    root: { visible: true },
    disposed: false,
    setPose(x, z, yaw) {
      this.pos.x = x;
      this.pos.z = z;
      this.yaw = yaw;
    },
    _syncTransform() {},
    dispose() {
      this.disposed = true;
    },
  };
}

function fixture() {
  const calls = [];
  const game = {
    state: "play",
    scene: {},
    save: { money: 123, races: 4, wins: 2, completed: [], best: {}, owned: {} },
    player: vehicle(),
    VehicleClass: class {
      constructor(scene, def, upgrades, cosmetics, opts) {
        Object.assign(this, vehicle());
        this.def = def;
        this.opts = opts;
        this.setPose(opts.x || 0, opts.z || 0, opts.yaw || 0);
      }
    },
    input: { throttle: 1, brake: 0, steer: 0, handbrake: false, boost: false },
    world: { groundHeightAt: () => 0 },
    sky: { night: 0 },
    audio: { ui() {}, deny() {}, countdown() {}, finish() {} },
    hud: {
      visible: true,
      show() {
        this.visible = true;
      },
      hidePrompt() {},
      hideResults() {},
      setNav() {},
      setObjective() {},
      setRaceVisible() {},
      setLetterbox() {},
      showCountdown() {},
      showGo() {},
      hideCountdown() {},
      updateRace() {
        calls.push(["raceHud"]);
      },
      toast() {},
      showResults(data) {
        calls.push(["results", data]);
      },
    },
    camera: {
      setMode() {},
      snap() {},
      updateCinematic(dt) {
        calls.push(["cinematic", dt]);
      },
    },
    effects: null,
    nav: null,
    equipOnlineCar(id) {
      calls.push(["equip", id]);
      return true;
    },
    restoreOnlinePlayer() {
      calls.push(["restore"]);
    },
  };
  game.scaledReward = (amount) => {
    calls.push(["reward"]);
    return amount;
  };
  game.portalRace = () => calls.push(["portalRace"]);
  const manager = {
    game,
    phase: "idle",
    race: null,
    rivals: [],
    remotes: [],
    online: true,
    onlineRoam: {
      suspend() {
        calls.push(["suspendRoam"]);
      },
    },
    time: 0,
    lap: 1,
    nextIdx: 0,
    position: 1,
    playerScore: 0,
    _goTimer: 0,
    _lastRaceId: null,
    _bestLap: 0,
    _lapStartedAt: 0,
    _buildRoute() {
      const race = this.race;
      this.route = [race.start, ...race.gates];
      this.routeTotal = 1000;
    },
    _buildCourseVisuals() {},
    _disposeCourse() {},
    warmOnline() {},
    _progress() {
      return 0;
    },
    _updatePlayerProgress() {},
    _updateStandings() {
      calls.push(["standings"]);
    },
    _separate() {
      calls.push(["separate"]);
    },
    lapToast() {
      calls.push(["lapToast"]);
    },
  };
  const transport = {
    calls: [],
    samples: [],
    now: 5000,
    playerId: PLAYER_ID,
    finishResult: true,
    serverNow() {
      return this.now;
    },
    sample(id, at) {
      this.samples.push(at);
      return { x: id === OTHER_ID ? 20 : 0, y: 1, z: 30, yaw: 0.5, speed: 72 };
    },
    sendState(state) {
      this.calls.push(["state", state]);
      return true;
    },
    finish(result) {
      this.calls.push(["finish", result]);
      return this.finishResult;
    },
  };
  return { manager, game, calls, transport };
}

function start(f, extra = {}) {
  const room = {
    code: "ABC234",
    hostId: PLAYER_ID,
    status: "racing",
    raceId: "midtown",
    laps: 3,
    players: [racer(OTHER_ID, 2), racer(PLAYER_ID, 1, { carId: "s13" })],
    sequence: 3,
    startAt: 8000,
    serverNow: 5000,
    ...extra,
  };
  const session = new OnlineRace(f.manager);
  f.manager.onlineSession = session;
  assert.equal(session.start(room, f.transport), true);
  return { room, session };
}

test("online start uses the selected multi-lap race, shared grid and ghosts outside the AI field", () => {
  const f = fixture();
  const { room } = start(f);
  assert.equal(f.manager.online, true);
  assert.equal(f.manager.phase, "countdown");
  assert.equal(f.manager.onlineStartAt, 8000);
  assert.equal(f.manager.race.id, "midtown");
  assert.equal(f.manager.race.laps, 3);
  assert.equal(f.manager.rivals.length, 0);
  assert.equal(f.manager.remotes.length, 1);
  assert.equal(f.manager.remotes[0].id, OTHER_ID);
  assert.equal(f.manager.remotes.length + 1, 2);
  assert.equal(
    f.calls.some(([name]) => name === "equip" || name === "restore"),
    false,
  );
  assert.deepEqual(f.calls[0], ["suspendRoam"]);
  assert.equal(f.game.player.pos.x, f.manager.remotes[0].vehicle.pos.x);
  assert.notEqual(f.game.player.pos.z, f.manager.remotes[0].vehicle.pos.z);
  assert.equal(
    room.players.find((player) => player.id === PLAYER_ID).result,
    null,
  );
});

test("online start restores the HUD hidden by the tower gate so the countdown is visible", () => {
  const f = fixture();
  f.game.hud.visible = false;
  start(f);
  assert.equal(f.game.hud.visible, true);
});

test("online start rejects unknown races and mismatched room lap counts", () => {
  for (const extra of [
    { raceId: "bogus", laps: 3 },
    { raceId: "midtown", laps: 1 },
  ]) {
    const f = fixture();
    const session = new OnlineRace(f.manager);
    const room = {
      code: "ABC234",
      hostId: PLAYER_ID,
      status: "racing",
      ...extra,
      players: [racer(PLAYER_ID, 1)],
      startAt: 8000,
    };
    assert.equal(session.start(room, f.transport), false);
    assert.equal(f.manager.phase, "idle");
    assert.equal(f.manager.race, null);
    assert.equal(f.manager.remotes.length, 0);
  }
});

test("online countdown follows the server start clock and unlocks controls at go", () => {
  const f = fixture();
  const { session } = start(f);
  f.transport.now = 6900;
  session.update(0.1);
  assert.equal(f.manager.phase, "countdown");
  f.transport.now = 7050;
  session.update(0.1);
  assert.equal(f.manager.phase, "countdown");
  f.transport.now = 8050;
  session.update(0.1);
  assert.equal(f.manager.phase, "racing");
  assert.deepEqual(session.controls(), {
    throttle: 1,
    brake: 0,
    steer: 0,
    handbrake: false,
    boost: false,
  });
});

test("online catch-up steps keep countdown timing without repeating the cinematic camera", () => {
  const f = fixture();
  const { session } = start(f);
  f.transport.now = 6900;
  session.update(1 / 60, { presentation: false, presentationDt: 0.2 });
  assert.equal(f.manager.phase, "countdown");
  assert.equal(
    f.calls.some(([name]) => name === "cinematic"),
    false,
  );

  session.update(1 / 60, { presentation: true, presentationDt: 0.2 });
  const cinematic = f.calls.filter(([name]) => name === "cinematic");
  assert.equal(cinematic.length, 1);
  assert.equal(cinematic[0][1], 0.2);
});

test("online catch-up steps keep ghost physics and networking but present the race HUD once", () => {
  const f = fixture();
  const { session } = start(f);
  f.transport.now = 8050;
  session.update(1 / 60, { presentation: false, presentationDt: 0.2 });
  f.transport.now += 1000 / 60;
  session.update(1 / 60, { presentation: false, presentationDt: 0.2 });
  assert.equal(f.manager.remotes[0].vehicle.pos.x, 20);
  assert.equal(
    f.transport.calls.some(([name]) => name === "state"),
    true,
  );
  assert.equal(f.manager.position, 1);
  assert.equal(
    f.calls.some(([name]) => name === "raceHud"),
    false,
  );

  f.transport.now += 1000 / 60;
  session.update(1 / 60, { presentation: true, presentationDt: 0.2 });
  assert.equal(f.calls.filter(([name]) => name === "raceHud").length, 1);
});

test("online updates interpolate ghosts and transmit the local pose", () => {
  const f = fixture();
  const { session } = start(f);
  f.manager.phase = "racing";
  f.game.player.pos = { x: 5, y: 2, z: 7 };
  f.game.player.y = 2;
  f.game.player.yaw = 0.25;
  f.game.player.vLong = 20;
  session.update(1 / 60);
  assert.equal(f.manager.remotes[0].vehicle.pos.x, 20);
  assert.equal(f.manager.remotes[0].vehicle.y, 1);
  assert.equal(f.manager.remotes[0].vehicle.yaw, 0.5);
  assert.equal(f.manager.remotes[0].vehicle.vLong, 20);
  assert.equal(f.transport.calls[0][0], "state");
  assert.equal(f.transport.calls[0][1].x, 5);
  assert.equal(f.transport.calls[0][1].speed, 72);
});

test("disconnected online updates freeze race progress and withhold state", () => {
  const f = fixture();
  const { session } = start(f);
  f.transport.now = 8050;
  session.update(1 / 60);
  const time = f.manager.time;
  const states = f.transport.calls.filter(([name]) => name === "state").length;
  f.transport.connected = false;
  f.transport.now = 12000;

  session.update(1 / 60);

  assert.equal(f.manager.time, time);
  assert.equal(
    f.transport.calls.filter(([name]) => name === "state").length,
    states,
  );
  assert.deepEqual(session.controls(), {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
    boost: false,
  });
});

test("warm racing resync restores the authoritative local pose and progress before sending", () => {
  const f = fixture();
  const { room, session } = start(f);
  f.transport.now = 8050;
  session.update(1 / 60);
  f.manager.lap = 3;
  f.manager.nextIdx = 5;
  f.game.player.setPose(999, 999, 1);
  f.transport.connected = false;
  session.update(1 / 60);

  room.players.find((player) => player.id === PLAYER_ID).lastState = {
    at: 11900,
    x: 111,
    y: 2,
    z: 222,
    yaw: 0.75,
    speed: 72,
    lap: 2,
    gateIdx: 1,
  };
  f.transport.now = 12000;
  f.transport.connected = true;
  assert.equal(session.resync(room, f.transport), true);
  assert.equal(f.manager.lap, 2);
  assert.equal(f.manager.nextIdx, 1);
  assert.deepEqual(
    {
      x: f.game.player.pos.x,
      y: f.game.player.y,
      z: f.game.player.pos.z,
      yaw: f.game.player.yaw,
    },
    { x: 111, y: 2, z: 222, yaw: 0.75 },
  );

  session.update(1 / 60);
  const sent = f.transport.calls.filter(([name]) => name === "state").at(-1)[1];
  assert.equal(sent.lap, 2);
  assert.equal(sent.gateIdx, 1);
  assert.equal(sent.x, 111);
});

test("late starts and racing reconnects preserve elapsed server race time", () => {
  for (const [now, elapsed] of [
    [8650, 0.65],
    [12500, 4.5],
  ]) {
    const f = fixture();
    f.transport.now = now;
    const { session } = start(f);
    session.update(1 / 60);
    assert.equal(f.manager.phase, "racing");
    assert.ok(
      Math.abs(f.manager.time - elapsed) < 1e-9,
      `${now} must resume at ${elapsed}s`,
    );
    assert.ok(Math.abs(f.manager._lapStartedAt - elapsed) < 1e-9);
  }
});

test("cold racing reconnect restores server-held local and remote progress", () => {
  const f = fixture();
  f.transport.now = 12500;
  const localState = {
    at: 12000,
    x: 111,
    y: 2,
    z: 222,
    yaw: 0.75,
    speed: 72,
    lap: 2,
    gateIdx: 1,
  };
  const remoteState = {
    at: 11900,
    x: 20,
    y: 1,
    z: 30,
    yaw: 0.5,
    speed: 36,
    lap: 1,
    gateIdx: 2,
  };
  const { session } = start(f, {
    players: [
      racer(OTHER_ID, 2, { lastState: remoteState }),
      racer(PLAYER_ID, 1, { carId: "s13", lastState: localState }),
    ],
  });

  assert.equal(f.manager.lap, 2);
  assert.equal(f.manager.nextIdx, 1);
  assert.deepEqual(
    {
      x: f.game.player.pos.x,
      y: f.game.player.y,
      z: f.game.player.pos.z,
      yaw: f.game.player.yaw,
    },
    { x: 111, y: 2, z: 222, yaw: 0.75 },
  );
  assert.equal(f.game.player.vLong, 20);
  assert.equal(f.manager.remotes[0].lap, 1);
  assert.equal(f.manager.remotes[0].gateIdx, 2);
  assert.deepEqual(
    {
      x: f.manager.remotes[0].vehicle.pos.x,
      z: f.manager.remotes[0].vehicle.pos.z,
    },
    { x: 20, z: 30 },
  );

  session.update(1 / 60);
  assert.equal(f.manager.phase, "racing");
  assert.equal(f.manager.time, 4.5);
});

test("cold racing reconnect never submits the reconnect-to-finish interval as a best lap", () => {
  const f = fixture();
  f.transport.now = 12500;
  const finalGate = RACE_BY_ID.midtown.gates.length - 1;
  const localState = {
    at: 12000,
    x: 111,
    y: 2,
    z: 222,
    yaw: 0.75,
    speed: 72,
    lap: 3,
    gateIdx: finalGate,
  };
  const { session } = start(f, {
    players: [racer(PLAYER_ID, 1, { carId: "s13", lastState: localState })],
  });

  session.update(1 / 60);
  f.manager.time = 5;
  assert.equal(session.completeGate(), true);
  const finish = f.transport.calls.find(([name]) => name === "finish");
  assert.deepEqual(finish, [
    "finish",
    { timeMs: 5000, position: 1, bestLapMs: 0 },
  ]);
});

test("cold racing reconnect discards the first partial lap and times later laps normally", () => {
  const f = fixture();
  f.transport.now = 12500;
  const localState = {
    at: 12000,
    x: 111,
    y: 2,
    z: 222,
    yaw: 0.75,
    speed: 72,
    lap: 2,
    gateIdx: 1,
  };
  const { session } = start(f, {
    players: [racer(PLAYER_ID, 1, { carId: "s13", lastState: localState })],
  });

  session.update(1 / 60);
  f.manager.time = 10;
  assert.equal(session.completeGate(), false);
  assert.equal(f.manager._bestLap, 0);
  f.manager.time = 75;
  assert.equal(session.completeGate(), true);
  const finish = f.transport.calls.find(([name]) => name === "finish");
  assert.deepEqual(finish, [
    "finish",
    { timeMs: 75000, position: 1, bestLapMs: 65000 },
  ]);
});

test("online state transmission stays near 20 Hz instead of flooding every fixed step", () => {
  const f = fixture();
  const { session } = start(f);
  f.transport.now = 8050;
  session.update(1 / 60);
  for (let step = 0; step < 60; step++) session.update(1 / 60);
  const states = f.transport.calls.filter(([name]) => name === "state");
  assert.ok(
    states.length >= 19 && states.length <= 21,
    `expected about 20 state messages, got ${states.length}`,
  );
  assert.equal(states[0][1].lap, 1);
  assert.equal(states[0][1].gateIdx, 0);
});

test("catch-up ghost interpolation advances by simulation time when the wall clock is unchanged", () => {
  const f = fixture();
  const { session } = start(f);
  f.transport.now = 8050;
  session.update(1 / 60);
  f.transport.samples.length = 0;
  session.update(1 / 60, { presentation: false, presentationDt: 0.2 });
  session.update(1 / 60, { presentation: false, presentationDt: 0.2 });
  assert.equal(f.transport.samples.length, 2);
  assert.ok(
    Math.abs(f.transport.samples[1] - f.transport.samples[0] - 1000 / 60) <
      1e-6,
  );
});

test("online standings use each remote racer lap and checkpoint progress", () => {
  const f = fixture();
  const { session } = start(f);
  f.manager._progress = (lap, idx) => (lap - 1) * 10 + idx + 0.5;
  f.manager.lap = 2;
  f.manager.nextIdx = 0;
  f.manager.remotes[0].lap = 2;
  f.manager.remotes[0].gateIdx = 3;
  session._updateStandings();
  assert.equal(f.manager.position, 2);
});

test("an out-of-course remote checkpoint cannot crash standings", () => {
  const f = fixture();
  const { session } = start(f);
  f.manager._progress = RaceManager.prototype._progress;
  f.manager.remotes[0].lap = 1;
  f.manager.remotes[0].gateIdx = 31;
  assert.doesNotThrow(() => session._updateStandings());
  assert.equal(f.manager.position, 1);
});

test("racing reconnect resync preserves the existing field, results and server elapsed time", () => {
  const f = fixture();
  const { room, session } = start(f);
  const remote = f.manager.remotes[0];
  f.manager.phase = "racing";
  f.manager.time = 99;
  f.manager.lap = 2;
  f.manager.nextIdx = 1;
  f.manager._bestLap = 31;
  const remoteResult = { timeMs: 120000, position: 1, bestLapMs: 40000 };
  session.applyResults([{ id: OTHER_ID, result: remoteResult }]);
  f.transport.now = 12500;
  room.players = room.players.map((player) =>
    player.id === OTHER_ID
      ? {
          ...player,
          result: remoteResult,
          lastState: {
            at: 12000,
            x: 20,
            y: 0,
            z: 30,
            yaw: 0,
            speed: 0,
            lap: 2,
            gateIdx: 2,
          },
        }
      : player,
  );

  assert.equal(session.resync(room, f.transport), true);
  assert.equal(f.manager.onlineSession, session);
  assert.equal(f.manager.remotes.length, 1);
  assert.equal(f.manager.remotes[0], remote);
  assert.equal(f.manager.phase, "racing");
  assert.equal(f.manager.time, 4.5);
  assert.equal(f.manager.lap, 2);
  assert.equal(f.manager.nextIdx, 1);
  assert.equal(f.manager._bestLap, 31);
  assert.equal(remote.result, remoteResult);
  assert.equal(remote.gateIdx, 2);
});

test("three-lap completion records each best lap and reports the local finish exactly once", () => {
  const f = fixture();
  const { session } = start(f);
  f.manager.phase = "racing";
  f.manager.time = 62;
  f.manager.position = 1;
  assert.equal(session.completeGate(), false);
  assert.equal(f.manager.lap, 2);
  assert.equal(f.manager.nextIdx, 0);
  assert.equal(f.manager._bestLap, 62);
  f.manager.time = 130;
  assert.equal(session.completeGate(), false);
  assert.equal(f.manager.lap, 3);
  assert.equal(f.manager._bestLap, 62);
  const before = structuredClone(f.game.save);
  f.manager.time = 195;
  assert.equal(session.completeGate(), true);
  assert.equal(session.finish(), false);
  assert.deepEqual(
    f.transport.calls.filter(([name]) => name === "finish"),
    [["finish", { timeMs: 195000, position: 1, bestLapMs: 62000 }]],
  );
  assert.deepEqual(f.game.save, before);
  assert.equal(f.game.state, "results");
  assert.equal(
    f.calls.some(
      ([name]) =>
        name === "reward" || name === "portalRace" || name === "restore",
    ),
    false,
  );
  const display = f.calls.find(([name]) => name === "results")[1];
  assert.equal(display.name, "MIDTOWN MAYHEM");
  assert.equal(display.lap, 3);
  assert.equal(display.laps, 3);
  assert.equal(display.payout, 0);
  assert.equal(f.manager.remotes.length, 0);
});

test("a failed finish send is retried until the server acknowledges the local result", () => {
  const f = fixture();
  const { session } = start(f);
  f.manager.phase = "racing";
  f.manager.time = 65;
  f.transport.finishResult = false;
  assert.equal(session.finish(), true);
  assert.equal(
    f.transport.calls.filter(([name]) => name === "finish").length,
    1,
  );

  f.transport.now += 250;
  session.update(1 / 60);
  assert.equal(
    f.transport.calls.filter(([name]) => name === "finish").length,
    2,
  );
  const official = { timeMs: 65000, position: 1, bestLapMs: 65000 };
  session.applyResults([{ id: PLAYER_ID, result: official }]);
  session.update(1 / 60);
  assert.equal(
    f.transport.calls.filter(([name]) => name === "finish").length,
    2,
  );
  assert.equal(session._pendingFinish, null);
});

test("racing reconnect retries a delivered but unacknowledged finish without resetting completion", () => {
  const f = fixture();
  const { room, session } = start(f);
  f.manager.phase = "racing";
  f.manager.time = 65;
  assert.equal(session.finish(), true);
  assert.equal(
    f.transport.calls.filter(([name]) => name === "finish").length,
    1,
  );

  f.transport.now = 12500;
  assert.equal(session.resync(room, f.transport), true);
  session.update(1 / 60);
  assert.equal(f.manager.phase, "finished");
  assert.equal(
    f.transport.calls.filter(([name]) => name === "finish").length,
    2,
  );
});

test("official results preserve known finishes and rank the complete field", () => {
  const f = fixture();
  const { session } = start(f);
  const own = { timeMs: 195000, position: 2, bestLapMs: 62000 };
  const remote = { timeMs: 190000, position: 1, bestLapMs: 63000 };
  const officialRemote = { ...remote, position: 2, timeMs: 191000 };
  const officialOwn = { ...own, position: 1 };
  session.applyResults([{ id: PLAYER_ID, result: own }]);
  session.applyResults([{ id: OTHER_ID, result: remote }]);
  session.applyResults([{ id: OTHER_ID, result: null }]);
  session.applyOfficialResults([
    { id: OTHER_ID, result: officialRemote },
    { id: PLAYER_ID, result: officialOwn },
  ]);
  session.applyResults([{ id: OTHER_ID, result: null }]);
  assert.deepEqual(session.officialResults(), [
    { id: PLAYER_ID, result: officialOwn },
    { id: OTHER_ID, result: officialRemote },
  ]);
});

test("official deadline results stop an unfinished local racer before more state or finish sends", () => {
  for (const method of ["applyResults", "applyOfficialResults"]) {
    const f = fixture();
    const { session } = start(f);
    f.manager.phase = "racing";
    session._sendElapsed = 0.05;
    const deadline = { timeMs: 600000, position: 2, bestLapMs: 0 };

    session[method]([{ id: PLAYER_ID, result: deadline }]);
    assert.equal(session._finished, true, method);
    assert.equal(f.manager.phase, "finished", method);
    assert.equal(session._pendingFinish, null, method);
    assert.equal(f.manager.remotes.length, 0, method);

    session.update(1 / 60);
    assert.equal(session.finish(), false, method);
    assert.equal(
      f.transport.calls.some(([name]) => name === "state" || name === "finish"),
      false,
      method,
    );
  }
});

test("race disposal clears race-only state without restoring the session car or ending local multiplayer", () => {
  const f = fixture();
  const { session } = start(f);
  const remote = f.manager.remotes[0].vehicle;
  f.game.endLocalMulti = () => {
    throw new Error("must not end local multiplayer");
  };
  session.dispose();
  assert.equal(remote.disposed, true);
  assert.equal(f.manager.online, true);
  assert.equal(f.manager.remotes.length, 0);
  assert.equal(f.manager.phase, "idle");
  assert.equal(f.manager.race, null);
  assert.equal(
    f.calls.some(([name]) => name === "restore"),
    false,
  );
  session.dispose({ endSession: true });
  assert.equal(f.manager.online, false);
});
