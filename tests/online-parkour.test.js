import test from "node:test";
import assert from "node:assert/strict";
import { OnlineParkour } from "../src/game/online-parkour.js";
import {
  PARKOUR_BY_ID,
  createParkourEvent,
  finishParkourAttempt,
  recordParkourCheckpoint,
  tickParkour,
} from "../src/game/parkour.js";

const PLAYER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const ZERO = {
  throttle: 0,
  brake: 0,
  steer: 0,
  handbrake: false,
  boost: false,
};
const player = (id, number, extra = {}) => ({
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
    damageLocked: false,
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
    save: { owned: { sp320: {} } },
    player: vehicle(),
    input: {
      throttle: 1,
      brake: 0,
      steer: -0.4,
      handbrake: false,
      boost: true,
    },
    world: {
      groundHeightAt: (_x, _z, fallback) => fallback || 0,
      parkourCourses: [{ id: "stunt", barrier: {}, _open: false }],
    },
    audio: {
      countdown(value) {
        calls.push(["countdown", value]);
      },
      ui() {},
      finish() {},
    },
    camera: {
      snap() {},
      setMode(mode) {
        calls.push(["camera", mode]);
      },
    },
    hud: {
      show() {
        calls.push(["hudShow"]);
      },
      hidePrompt() {},
      hideResults() {},
      setNav() {},
      setObjective(...args) {
        calls.push(["objective", ...args]);
      },
      setRaceVisible(value) {
        calls.push(["raceVisible", value]);
      },
      setLetterbox(value) {
        calls.push(["letterbox", value]);
      },
      hideCountdown() {},
      showCountdown(value) {
        calls.push(["count", value]);
      },
      showGo() {
        calls.push(["go"]);
      },
      showResults(data) {
        calls.push(["results", data]);
      },
    },
    nav: null,
    _setBarrier(course, open) {
      calls.push(["barrier", open]);
      course._open = open;
    },
    showOnlineParkourResults(rows) {
      calls.push(["parkourResults", rows]);
      game.state = "results";
    },
    VehicleClass: class {
      constructor(scene, def, upgrades, cosmetics, opts) {
        Object.assign(this, vehicle());
        this.def = def;
        this.opts = opts;
        this.setPose(opts.x || 0, opts.z || 0, opts.yaw || 0);
      }
    },
  };
  const manager = {
    game,
    phase: "idle",
    race: null,
    rivals: [],
    remotes: [],
    online: false,
    onlineSession: null,
    onlineRoam: {
      room: null,
      suspend() {
        calls.push(["suspend"]);
      },
    },
  };
  const transport = {
    playerId: PLAYER_ID,
    now: 1000,
    calls: [],
    samples: new Map(),
    room: null,
    serverNow() {
      return this.now;
    },
    sample(id, at) {
      this.samples.set(at, id);
      return this.room?.players.find((row) => row.id === id)?.lastState || null;
    },
    sendState(state) {
      this.calls.push(["state", state]);
      return true;
    },
    parkourCheckpoint(index) {
      this.calls.push(["checkpoint", index]);
      return true;
    },
    parkourForfeit() {
      this.calls.push(["forfeit"]);
      return true;
    },
  };
  const room = {
    code: "ABC234",
    hostId: PLAYER_ID,
    status: "roam",
    sequence: 2,
    players: [player(OTHER_ID, 2), player(PLAYER_ID, 1)],
  };
  transport.room = room;
  return { game, manager, transport, room, calls };
}

function event(courseId = "stunt", now = 1000) {
  return createParkourEvent(
    courseId,
    [
      { id: OTHER_ID, number: 2 },
      { id: PLAYER_ID, number: 1 },
    ],
    now,
  );
}

function start(f, value = event()) {
  const session = new OnlineParkour(f.manager);
  f.manager.onlineSession = session;
  assert.equal(session.start(value, f.transport, f.room), true);
  return { session, value };
}

function running(value) {
  tickParkour(value, value.countdownEndsAt);
  return value;
}

test("online parkour teleports the field, opens the course, and freezes staged ghosts", () => {
  const f = fixture();
  const { session } = start(f);
  const course = PARKOUR_BY_ID.stunt;
  assert.equal(f.manager.online, true);
  assert.equal(f.manager.phase, "idle");
  assert.deepEqual(
    { x: f.game.player.pos.x, z: f.game.player.pos.z },
    { x: course.start.x, z: course.start.z },
  );
  assert.equal(f.manager.remotes.length, 1);
  assert.equal(f.manager.remotes[0].vehicle.pos.x, course.staging[1].x);
  assert.equal(f.manager.remotes[0].vehicle.pos.z, course.staging[1].z);
  assert.equal(
    f.calls.some(([name]) => name === "suspend"),
    true,
  );
  assert.equal(
    f.calls.some(([name, open]) => name === "barrier" && open),
    true,
  );
  assert.deepEqual(session.controls(), ZERO);
  session.dispose();
});

test("only the active local driver receives controls during the server-running turn", () => {
  const f = fixture();
  const { session } = start(f, running(event()));
  assert.deepEqual(session.controls(), {
    throttle: 1,
    brake: 0,
    steer: -0.4,
    handbrake: false,
    boost: true,
  });
  const guest = event("jump");
  tickParkour(guest, guest.countdownEndsAt);
  finishParkourAttempt(guest, PLAYER_ID, "forfeit", guest.turnStartedAt + 1);
  tickParkour(guest, guest.nextTurnAt);
  tickParkour(guest, guest.countdownEndsAt);
  session.resync(guest, f.transport, f.room);
  assert.equal(f.game.player.pos.x, PARKOUR_BY_ID.jump.staging[0].x);
  assert.equal(f.game.player.damageLocked, true);
  assert.deepEqual(session.controls(), ZERO);
  session.dispose();
});

test("running state is sent at 100 ms and only the nearby next checkpoint is requested", () => {
  const f = fixture();
  const value = running(event());
  const { session } = start(f, value);
  f.transport.now = value.turnStartedAt;
  session.update(0.1);
  assert.equal(
    f.transport.calls.filter(([name]) => name === "state").length,
    1,
  );
  const gate = PARKOUR_BY_ID.stunt.gates[0];
  f.game.player.pos = { x: gate.x, y: gate.y, z: gate.z };
  f.game.player.y = gate.y;
  session.update(0.1);
  session.update(0.1);
  session.update(1.5);
  assert.equal(f.calls.filter(([name]) => name === "go").length, 1);
  assert.deepEqual(
    f.transport.calls.filter(([name]) => name === "checkpoint"),
    [["checkpoint", 0]],
  );
  recordParkourCheckpoint(value, PLAYER_ID, 0, f.transport.now);
  session.resync(value, f.transport, f.room);
  f.game.player.pos = {
    x: PARKOUR_BY_ID.stunt.gates[1].x,
    y: PARKOUR_BY_ID.stunt.gates[1].y,
    z: PARKOUR_BY_ID.stunt.gates[1].z,
  };
  f.game.player.y = PARKOUR_BY_ID.stunt.gates[1].y;
  session.update(0.5);
  assert.deepEqual(
    f.transport.calls.filter(([name]) => name === "checkpoint"),
    [
      ["checkpoint", 0],
      ["checkpoint", 1],
    ],
  );
  session.dispose();
});

test("reset and forfeit are local DNF requests only during the active countdown or run", () => {
  const f = fixture();
  const { session } = start(f);
  assert.equal(session.forfeit("reset"), true);
  assert.deepEqual(f.transport.calls.at(-1), ["forfeit"]);
  const next = event("jump");
  tickParkour(next, next.countdownEndsAt);
  finishParkourAttempt(next, PLAYER_ID, "forfeit", next.turnStartedAt + 1);
  tickParkour(next, next.nextTurnAt);
  session.resync(next, f.transport, f.room);
  assert.equal(session.forfeit("reset"), false);
  assert.equal(
    f.transport.calls.filter(([name]) => name === "forfeit").length,
    1,
  );
  session.dispose();
});

test("remote ghosts ignore pre-turn, future, and stale active-turn samples", () => {
  for (const sampleAt of ["before", "future", "stale"]) {
    const f = fixture();
    f.room.players = [player(OTHER_ID, 1), player(PLAYER_ID, 2)];
    const value = running(
      createParkourEvent(
        "stunt",
        [
          { id: OTHER_ID, number: 1 },
          { id: PLAYER_ID, number: 2 },
        ],
        1000,
      ),
    );
    const { session } = start(f, value);
    const ghost = f.manager.remotes[0].vehicle;
    const startPose = PARKOUR_BY_ID.stunt.start;
    f.transport.now =
      sampleAt === "stale"
        ? value.turnStartedAt + 2001
        : value.turnStartedAt + 100;
    f.room.players.find((row) => row.id === OTHER_ID).lastState = {
      at:
        sampleAt === "before"
          ? value.turnStartedAt - 1
          : sampleAt === "future"
            ? f.transport.now + 1
            : value.turnStartedAt,
      x: 999,
      y: 0,
      z: 999,
      yaw: 0,
      speed: 20,
    };
    session.update(0.1);
    assert.deepEqual(
      { x: ghost.pos.x, z: ghost.pos.z },
      { x: startPose.x, z: startPose.z },
      sampleAt,
    );
    session.dispose();
  }
});

test("official results use the server-provided order and never recompute it", () => {
  const f = fixture();
  const value = running(event());
  const { session } = start(f, value);
  const course = PARKOUR_BY_ID.stunt;
  for (let index = 0; index < course.gates.length; index++) {
    recordParkourCheckpoint(
      value,
      PLAYER_ID,
      index,
      value.turnStartedAt + 1000 + index * 100,
    );
  }
  tickParkour(value, value.nextTurnAt);
  running(value);
  finishParkourAttempt(value, OTHER_ID, "timeout", value.deadlineAt);
  tickParkour(value, value.nextTurnAt);
  assert.deepEqual(
    session.rankedResults(),
    [],
    "results are not official until the server order arrives",
  );
  session.resync(value, f.transport, f.room, [OTHER_ID, PLAYER_ID]);
  const rows = f.calls.find(([name]) => name === "parkourResults")?.[1];
  assert.deepEqual(
    rows.map((row) => [
      row.username,
      row.position,
      row.result.dnf,
      row.result.timeMs,
    ]),
    [
      ["Rival", 1, true, null],
      ["Driver", 2, false, 1000 + (course.gates.length - 1) * 100],
    ],
  );
  assert.equal(f.game.state, "results");
  assert.equal(f.manager.phase, "idle");
  session.dispose();
});

test("reconnect restores a fresh active sample and disposal closes the course and ghosts", () => {
  const f = fixture();
  const value = running(event());
  const { session } = start(f, value);
  const gate = PARKOUR_BY_ID.stunt.gates[3];
  f.transport.now = value.turnStartedAt;
  f.room.players.find((row) => row.id === PLAYER_ID).lastState = {
    at: value.turnStartedAt,
    x: gate.x,
    y: gate.y,
    z: gate.z,
    yaw: 0.5,
    speed: 36,
  };
  f.transport.now += 1;
  session.resync(value, f.transport, f.room);
  assert.deepEqual(
    {
      x: f.game.player.pos.x,
      y: f.game.player.y,
      z: f.game.player.pos.z,
      yaw: f.game.player.yaw,
    },
    {
      x: gate.x,
      y: gate.y,
      z: gate.z,
      yaw: 0.5,
    },
  );
  const ghost = f.manager.remotes[0].vehicle;
  session.dispose();
  assert.equal(ghost.disposed, true);
  assert.equal(f.manager.remotes.length, 0);
  assert.equal(f.manager.onlineSession, null);
  assert.equal(f.manager.online, false);
  assert.equal(f.game.player.damageLocked, false);
  assert.equal(
    f.calls.some(([name, open]) => name === "barrier" && open === false),
    true,
  );
});
