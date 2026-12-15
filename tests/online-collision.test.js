import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { CAR_BY_ID } from "../src/data.js";
import {
  applyRemotePose,
  separateOnlineVehicles,
} from "../src/game/online-collision.js";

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

const { RaceManager } = await import("../src/game/race.js");
const { OnlineRace } = await import("../src/game/online-race.js");
const { OnlineRoam } = await import("../src/game/online-roam.js");

const PLAYER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const THIRD_ID = "33333333-3333-4333-8333-333333333333";
const DT = 1 / 60;

function vehicle(def, opts = {}) {
  const length = def.shape.length;
  const width = def.shape.width;
  const v = {
    def,
    mass: 1400,
    halfLength: length / 2,
    halfWidth: width / 2,
    izz: (1400 * (length * length + width * width)) / 12,
    pos: { x: opts.x || 0, y: opts.y || 0, z: opts.z || 0 },
    y: opts.y || 0,
    yaw: opts.yaw || 0,
    vLong: 0,
    vLat: 0,
    yawRate: 0,
    damage: 0,
    impact: 0,
    controlLoss: 0,
    disposed: false,
    setPose(x, z, yaw) {
      this.pos.x = x;
      this.pos.z = z;
      this.yaw = yaw;
    },
    forward() {
      return { x: Math.sin(this.yaw), z: Math.cos(this.yaw) };
    },
    left() {
      return { x: Math.cos(this.yaw), z: -Math.sin(this.yaw) };
    },
    applyDamage(amount) {
      this.damage += amount;
    },
    _syncTransform() {},
    dispose() {
      this.disposed = true;
    },
  };
  return v;
}

function place(v, x, z, yaw, speed = 0) {
  v.pos.x = x;
  v.pos.z = z;
  v.y = 0;
  v.yaw = yaw;
  v.vLong = speed;
  v.vLat = 0;
  v.yawRate = 0;
  v._syncTransform();
}

function gameFixture() {
  const player = vehicle(CAR_BY_ID.sp320);
  const game = {
    state: "play",
    scene: {},
    player,
    save: {
      money: 0,
      races: 0,
      wins: 0,
      completed: [],
      best: {},
      owned: { sp320: {} },
    },
    VehicleClass: class {
      constructor(scene, def, upgrades, cosmetics, opts) {
        return vehicle(def, opts);
      }
    },
    input: { throttle: 1, brake: 0, steer: 0, handbrake: false, boost: false },
    world: { groundHeightAt: () => 0 },
    sky: { night: 0 },
    nav: null,
    effects: null,
    audio: { ui() {}, deny() {}, countdown() {}, finish() {}, crash() {} },
    hud: {
      hidePrompt() {},
      hideResults() {},
      setNav() {},
      setObjective() {},
      setRaceVisible() {},
      setLetterbox() {},
      showCountdown() {},
      showGo() {},
      hideCountdown() {},
      updateRace() {},
      toast() {},
      showResults() {},
    },
    camera: { setMode() {}, snap() {}, updateCinematic() {} },
    equipOnlineCar() {
      return true;
    },
    restoreOnlinePlayer() {},
  };
  const manager = new RaceManager(game);
  manager._buildCourseVisuals = () => {};
  manager._disposeCourse = () => {};
  manager._updatePlayerProgress = () => {};
  return { game, manager, player };
}

const racer = (id, number) => ({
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
});

function transportFixture() {
  const samples = new Map();
  return {
    samples,
    calls: [],
    playerId: PLAYER_ID,
    serverNow() {
      return 5000;
    },
    sample(id) {
      return samples.get(id) || null;
    },
    sendState(state) {
      this.calls.push(["state", state]);
      return true;
    },
    finish(result) {
      this.calls.push(["finish", result]);
      return true;
    },
  };
}

function raceFixture(players = [racer(PLAYER_ID, 1), racer(OTHER_ID, 2)]) {
  const f = gameFixture();
  const transport = transportFixture();
  const session = new OnlineRace(f.manager);
  f.manager.onlineSession = session;
  const room = {
    code: "ABC234",
    hostId: PLAYER_ID,
    status: "racing",
    raceId: "midtown",
    laps: 3,
    players,
    sequence: 1,
    startAt: 5000,
  };
  assert.equal(session.start(room, transport), true);
  f.manager.phase = "racing";
  return { ...f, session, transport };
}

function roamFixture() {
  const f = gameFixture();
  const transport = transportFixture();
  const roam = new OnlineRoam(f.manager);
  f.manager.onlineRoam = roam;
  const room = {
    code: "ABC234",
    hostId: PLAYER_ID,
    status: "roam",
    raceId: null,
    laps: null,
    players: [racer(PLAYER_ID, 1), racer(OTHER_ID, 2)],
    sequence: 1,
  };
  assert.equal(roam.start(room, transport), true);
  return { ...f, roam, transport };
}

function primeRace(f, local, remotePose, remoteId = OTHER_ID) {
  place(f.player, local.x, local.z, local.yaw, local.speed || 0);
  f.transport.samples.set(remoteId, remotePose);
  f.session.update(DT);
}

test("online resolver separates an existing overlap even when neither car moved", () => {
  const f = raceFixture();
  const remote = f.manager.remotes[0].vehicle;
  const bodyWidth = f.player.halfWidth + remote.halfWidth;
  primeRace(
    f,
    { x: 0.75, z: 0, yaw: 0 },
    { x: 1.5, y: 0, z: 0, yaw: 0, speed: 0 },
  );
  assert.ok(
    remote.pos.x - f.player.pos.x >= bodyWidth - 0.05,
    `stationary overlap was left unresolved: ${remote.pos.x - f.player.pos.x.toFixed(3)} m`,
  );
});

test("online race sweeps a normal-speed head-on hit, separates both bodies and keeps them apart", () => {
  const f = raceFixture();
  const remote = f.manager.remotes[0].vehicle;
  const bodyLength = f.player.halfLength + remote.halfLength;
  primeRace(
    f,
    { x: 0, z: 0, yaw: 0 },
    { x: 0, y: 0, z: 5, yaw: Math.PI, speed: 0 },
  );

  place(f.player, 0, 1.5, 0, 45);
  f.transport.samples.set(OTHER_ID, {
    x: 0,
    y: 0,
    z: 3.5,
    yaw: Math.PI,
    speed: 162,
  });
  f.session.update(DT);

  assert.ok(
    remote.pos.z - f.player.pos.z >= bodyLength - 0.05,
    `head-on bodies still overlap: ${(remote.pos.z - f.player.pos.z).toFixed(3)} m`,
  );
  assert.ok(
    Math.abs(f.player.vLong) < 45,
    `local closing speed survived: ${f.player.vLong}`,
  );
  assert.ok(
    Math.abs(remote.vLong) < 45,
    `remote closing speed survived: ${remote.vLong}`,
  );

  for (let frame = 0; frame < 6; frame++) {
    place(f.player, f.player.pos.x, f.player.pos.z + 12 * DT, 0, 12);
    f.session.update(DT);
    assert.ok(
      remote.pos.z - f.player.pos.z >= bodyLength - 0.05,
      `cars passed through each other on frame ${frame}: ${(remote.pos.z - f.player.pos.z).toFixed(3)} m`,
    );
  }
});

test("online resolver uses a reversing remote path for collision impulse", () => {
  const f = raceFixture();
  primeRace(f, { x: 0, z: 0, yaw: 0 }, { x: 0, y: 0, z: 5, yaw: 0, speed: 0 });

  f.transport.samples.set(OTHER_ID, { x: 0, y: 0, z: 3.5, yaw: 0, speed: 18 });
  f.session.update(DT);

  assert.ok(
    f.player.vLong < -0.1,
    `reversing closing contact did not push the local car: ${f.player.vLong}`,
  );
});

test("online collision reuses sampled reverse and lateral velocity across repeated contacts", () => {
  const cases = [
    { name: "reverse", dx: 0, dz: -5 * DT, expected: { x: 0, z: -5 } },
    { name: "lateral", dx: 5 * DT, dz: 0, expected: { x: 5, z: 0 } },
  ];
  for (const motion of cases) {
    const body = () => ({
      pos: { x: 0, y: 0, z: 0 },
      y: 0,
      yaw: 0,
      vLong: 0,
      vLat: 0,
      yawRate: 0,
      halfLength: 2,
      halfWidth: 1,
      _syncTransform() {},
    });
    const remote = { vehicle: body() };
    const player = body();
    const manager = {
      remotes: [remote],
      game: { player },
      _sweptContact(a, b) {
        return {
          t: 0,
          hit: {},
          ap: { ...a.pos, yaw: a.yaw },
          bp: { ...b.pos, yaw: b.yaw },
        };
      },
      _moveContactBody() {},
      _resolveContact() {},
      _contactHit() {
        return null;
      },
      _rememberContactPose() {},
    };
    applyRemotePose(remote, { x: 0, y: 0, z: 0, yaw: 0, speed: 18 }, DT);
    for (let frame = 1; frame <= 8; frame++) {
      applyRemotePose(
        remote,
        {
          x: motion.dx * frame,
          y: 0,
          z: motion.dz * frame,
          yaw: 0,
          speed: 18,
        },
        DT,
      );
      separateOnlineVehicles(manager, DT);
      const vehicle = remote.vehicle;
      const worldX = vehicle.vLat;
      const worldZ = vehicle.vLong;
      assert.ok(
        Math.abs(worldX - motion.expected.x) < 1e-9 &&
          Math.abs(worldZ - motion.expected.z) < 1e-9,
        `${motion.name} velocity drifted on frame ${frame}: ${worldX.toFixed(3)}, ${worldZ.toFixed(3)}`,
      );
    }
  }
});

test("online side contact separates on the body normal and retains the correction for a held sample", () => {
  const f = raceFixture();
  const remote = f.manager.remotes[0].vehicle;
  const bodyWidth = f.player.halfWidth + remote.halfWidth;
  primeRace(f, { x: 0, z: 0, yaw: 0 }, { x: 5, y: 0, z: 0, yaw: 0, speed: 0 });

  place(f.player, 0.75, 0, 0);
  f.transport.samples.set(OTHER_ID, { x: 1.5, y: 0, z: 0, yaw: 0, speed: 0 });
  f.session.update(DT);
  assert.ok(
    remote.pos.x - f.player.pos.x >= bodyWidth - 0.05,
    `side bodies were not separated on x: ${f.player.pos.x}, ${remote.pos.x}`,
  );
  assert.ok(
    Math.abs(f.player.pos.z) < 0.05 && Math.abs(remote.pos.z) < 0.05,
    "side separation was dragged along the cars instead of along the contact normal",
  );

  const separatedX = remote.pos.x;
  f.session.update(DT);
  assert.ok(
    remote.pos.x >= bodyWidth - 0.05,
    "the next interpolated sample undid the separation",
  );
  assert.ok(
    Math.abs(remote.pos.x - separatedX) < 0.05,
    "held interpolation repeatedly snapped the remote pose",
  );

  f.transport.samples.set(OTHER_ID, { x: 50, y: 0, z: 0, yaw: 0, speed: 0 });
  f.session.update(DT);
  assert.ok(
    Math.abs(remote.pos.x - 50) < 0.05,
    "a genuine remote pose jump retained stale collision correction",
  );
});

test("online broad phase resolves remote-versus-remote contacts without involving the local car", () => {
  const f = raceFixture([
    racer(PLAYER_ID, 1),
    racer(OTHER_ID, 2),
    racer(THIRD_ID, 3),
  ]);
  const first = f.manager.remotes.find(
    (remote) => remote.id === OTHER_ID,
  ).vehicle;
  const second = f.manager.remotes.find(
    (remote) => remote.id === THIRD_ID,
  ).vehicle;
  const bodyWidth = first.halfWidth + second.halfWidth;
  place(f.player, 100, 100, 0);
  f.transport.samples.set(OTHER_ID, { x: 0, y: 0, z: 0, yaw: 0, speed: 0 });
  f.transport.samples.set(THIRD_ID, { x: 5, y: 0, z: 0, yaw: 0, speed: 0 });
  f.session.update(DT);

  f.transport.samples.set(OTHER_ID, { x: 0.75, y: 0, z: 0, yaw: 0, speed: 0 });
  f.transport.samples.set(THIRD_ID, { x: 1.5, y: 0, z: 0, yaw: 0, speed: 0 });
  f.session.update(DT);
  assert.ok(
    second.pos.x - first.pos.x >= bodyWidth - 0.05,
    `remote pair still overlaps: ${second.pos.x - first.pos.x.toFixed(3)} m`,
  );
  assert.equal(f.player.pos.x, 100);
  assert.equal(f.player.pos.z, 100);
});

test("online race startup disposes roam ghosts before clearing the shared remote field", () => {
  const f = roamFixture();
  const roamVehicle = f.manager.remotes[0].vehicle;
  const room = {
    code: "ABC234",
    hostId: PLAYER_ID,
    status: "racing",
    raceId: "midtown",
    laps: 3,
    players: [racer(PLAYER_ID, 1), racer(OTHER_ID, 2)],
    sequence: 2,
    startAt: 5000,
  };

  assert.equal(f.manager.startOnline(room, f.transport), true);
  assert.equal(roamVehicle.disposed, true);
  assert.equal(f.manager.remotes.length, 1);
  assert.notEqual(f.manager.remotes[0].vehicle, roamVehicle);
  assert.equal(f.manager.remotes[0].vehicle.disposed, false);
  assert.equal(f.manager.online, true);
});

test("online roam uses the same swept local-versus-remote collision response", () => {
  const f = roamFixture();
  const remote = f.manager.remotes[0].vehicle;
  const bodyLength = f.player.halfLength + remote.halfLength;
  place(f.player, 0, 0, 0);
  f.transport.samples.set(OTHER_ID, {
    x: 0,
    y: 0,
    z: 5,
    yaw: Math.PI,
    speed: 0,
  });
  f.roam.update(DT);

  place(f.player, 0, 1.5, 0, 45);
  f.transport.samples.set(OTHER_ID, {
    x: 0,
    y: 0,
    z: 3.5,
    yaw: Math.PI,
    speed: 162,
  });
  f.roam.update(DT);
  assert.ok(
    remote.pos.z - f.player.pos.z >= bodyLength - 0.05,
    `roam bodies still overlap: ${(remote.pos.z - f.player.pos.z).toFixed(3)} m`,
  );
  assert.ok(
    Math.abs(f.player.vLong) < 45,
    "roam collision did not slow the local car",
  );
});
