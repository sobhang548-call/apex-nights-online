import test from "node:test";
import assert from "node:assert/strict";
import { OnlineRoam, onlinePauseBlocked } from "../src/game/online-roam.js";

const PLAYER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const THIRD_ID = "33333333-3333-4333-8333-333333333333";
const pose = (x, z, yaw = 0, at = 1000) => ({ at, x, y: 0, z, yaw, speed: 0 });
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
    save: {
      active: "sp320",
      money: 123,
      races: 4,
      wins: 2,
      completed: ["midtown"],
      best: { midtown: 62 },
      owned: {
        sp320: { fuel: 75, damage: 0.1 },
        s13: { fuel: 90, damage: 0.2 },
      },
      position: { x: 5, z: 6, yaw: 0.5 },
    },
    player: vehicle(),
    input: {},
    world: { groundHeightAt: () => 0 },
    sky: { night: 0 },
    audio: { ui() {}, deny() {} },
    camera: { snap() {}, setMode() {} },
    hud: {
      visible: true,
      show() {
        this.visible = true;
      },
      hidePrompt() {},
      setNav() {},
      setObjective() {},
      setRaceVisible() {},
      setLetterbox() {},
    },
    equipOnlineCar(id) {
      calls.push(["equip", id]);
      game.equipped = id;
      return true;
    },
    restoreOnlinePlayer() {
      calls.push(["restore"]);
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
    online: false,
    onlineRoam: null,
    onlineSession: null,
    race: null,
    rivals: [],
    remotes: [],
    _separate() {
      calls.push(["separate"]);
    },
  };
  const samples = new Map();
  const transport = {
    playerId: PLAYER_ID,
    calls: [],
    time: 5000,
    serverNow() {
      return this.time;
    },
    sample(id) {
      return samples.get(id) || null;
    },
    sendState(state) {
      this.calls.push(["state", state]);
      return true;
    },
  };
  return { manager, game, calls, transport, samples };
}

function start(f, extra = {}) {
  const room = {
    code: "ABC234",
    hostId: PLAYER_ID,
    status: "roam",
    raceId: null,
    laps: null,
    players: [
      player(PLAYER_ID, 1, { carId: "s13" }),
      player(OTHER_ID, 2, { roamPose: pose(20, 30, 0.5) }),
      player(THIRD_ID, 4),
    ],
    sequence: 2,
    createdAt: 1000,
    updatedAt: 2000,
    startedAt: 1000,
    startAt: null,
    seed: null,
    expiresAt: 2000000,
    ...extra,
  };
  const roam = new OnlineRoam(f.manager);
  f.manager.onlineRoam = roam;
  assert.equal(roam.start(room, f.transport), true);
  return { room, roam };
}

test("first roam equips the selected owned car once and uses numbered tower spawns", () => {
  const f = fixture();
  const { roam } = start(f, {
    players: [
      player(PLAYER_ID, 2, { carId: "s13", roamPose: pose(90, 90) }),
      player(OTHER_ID, 1),
    ],
  });
  assert.deepEqual(f.calls, [["equip", "s13"]]);
  assert.equal(f.manager.online, true);
  assert.equal(f.game.player.pos.x, 152);
  assert.equal(f.game.player.pos.z, 42);
  assert.equal(f.game.player.yaw, Math.PI);
  assert.equal(f.manager.remotes.length, 1);
  assert.equal(f.manager.remotes[0].vehicle.pos.x, 136);
  assert.equal(f.manager.remotes[0].vehicle.opts.simple, true);
  assert.equal(f.manager.rivals.length, 0);
  roam.dispose();
});

test("entering online roam restores the HUD hidden by the tower gate so race prompts are visible", () => {
  const f = fixture();
  f.game.hud.visible = false;
  const { roam } = start(f);
  assert.equal(f.game.hud.visible, true);
  roam.dispose();
});

test("roam refuses an unowned session car without changing session state", () => {
  const f = fixture();
  f.game.equipOnlineCar = () => false;
  const room = {
    code: "ABC234",
    hostId: PLAYER_ID,
    status: "roam",
    raceId: null,
    laps: null,
    players: [player(PLAYER_ID, 1, { carId: "gt63" })],
    sequence: 2,
  };
  const roam = new OnlineRoam(f.manager);
  assert.equal(roam.start(room, f.transport), false);
  assert.equal(f.manager.online, false);
  assert.equal(f.manager.remotes.length, 0);
});

test("returning from a race restores valid roam poses and rebuilds ghosts without re-equipping", () => {
  const f = fixture();
  const { roam, room } = start(f);
  const firstRemote = f.manager.remotes[0].vehicle;
  roam.suspend();
  assert.equal(firstRemote.disposed, true);
  assert.equal(f.manager.remotes.length, 0);
  assert.equal(
    f.calls.some(([name]) => name === "restore"),
    false,
  );
  const returned = {
    ...room,
    sequence: 3,
    players: room.players.map((item) => ({
      ...item,
      roamPose:
        item.id === PLAYER_ID
          ? pose(11, 22, 0.25)
          : item.id === OTHER_ID
            ? pose(33, 44, 0.75)
            : { at: -1, x: 0, y: 0, z: 0, yaw: 0, speed: 0 },
    })),
  };
  assert.equal(roam.start(returned, f.transport, { resume: true }), true);
  assert.equal(f.calls.filter(([name]) => name === "equip").length, 1);
  assert.deepEqual(
    { x: f.game.player.pos.x, z: f.game.player.pos.z, yaw: f.game.player.yaw },
    { x: 11, z: 22, yaw: 0.25 },
  );
  const remotes = [...f.manager.remotes].sort((a, b) =>
    a.id.localeCompare(b.id),
  );
  assert.equal(remotes.find((item) => item.id === OTHER_ID).vehicle.pos.x, 33);
  assert.equal(remotes.find((item) => item.id === THIRD_ID).vehicle.pos.x, 184);
  roam.dispose();
});

test("roam room sync updates departed ghosts without moving or re-equipping the local car", () => {
  const f = fixture();
  const { roam, room } = start(f);
  const departed = f.manager.remotes.find(
    (item) => item.id === THIRD_ID,
  ).vehicle;
  f.game.player.pos.x = 77;
  f.game.player.pos.z = 88;
  f.game.player.vLong = 31;
  const updated = {
    ...room,
    sequence: 3,
    players: room.players.filter((item) => item.id !== THIRD_ID),
  };
  assert.equal(roam.syncRoom(updated), true);
  assert.deepEqual(
    {
      x: f.game.player.pos.x,
      z: f.game.player.pos.z,
      speed: f.game.player.vLong,
    },
    { x: 77, z: 88, speed: 31 },
  );
  assert.equal(departed.disposed, true);
  assert.deepEqual(
    f.manager.remotes.map((item) => item.id),
    [OTHER_ID],
  );
  assert.equal(f.calls.filter(([name]) => name === "equip").length, 1);
  assert.equal(f.calls.filter(([name]) => name === "restore").length, 0);
  roam.dispose();
});

test("roam sends at 100 ms and interpolates ghosts without career mutation", () => {
  const f = fixture();
  const { roam } = start(f);
  const before = structuredClone(f.game.save);
  f.game.player.pos = { x: 5, y: 2, z: 7 };
  f.game.player.y = 2;
  f.game.player.yaw = 0.25;
  f.game.player.vLong = 20;
  f.samples.set(OTHER_ID, { x: 40, y: 1, z: 50, yaw: 0.5, speed: 72 });
  f.samples.set(THIRD_ID, { x: 60, y: 1, z: 70, yaw: -0.5, speed: 36 });
  roam.update(0.06);
  assert.equal(f.transport.calls.length, 0);
  roam.update(0.05);
  assert.equal(f.transport.calls.length, 1);
  assert.deepEqual(f.transport.calls[0], [
    "state",
    { x: 5, y: 2, z: 7, yaw: 0.25, speed: 72 },
  ]);
  const remote = f.manager.remotes.find((item) => item.id === OTHER_ID).vehicle;
  assert.deepEqual(
    {
      x: remote.pos.x,
      y: remote.y,
      z: remote.pos.z,
      yaw: remote.yaw,
      speed: remote.vLong,
    },
    { x: 40, y: 1, z: 50, yaw: 0.5, speed: 20 },
  );
  assert.deepEqual(f.game.save, before);
  roam.update(0.1);
  assert.equal(f.transport.calls.length, 2);
  roam.dispose();
});

test("session car persists between races and career state restores only on final disposal", () => {
  const f = fixture();
  const { roam, room } = start(f);
  roam.suspend();
  roam.start(room, f.transport, { resume: true });
  assert.equal(f.calls.filter(([name]) => name === "equip").length, 1);
  assert.equal(f.calls.filter(([name]) => name === "restore").length, 0);
  const ghost = f.manager.remotes[0].vehicle;
  roam.dispose();
  roam.dispose();
  assert.equal(ghost.disposed, true);
  assert.equal(f.manager.remotes.length, 0);
  assert.equal(f.manager.online, false);
  assert.equal(f.calls.filter(([name]) => name === "restore").length, 1);
});

test("a racing reconnect can adopt the session car before roam is available", () => {
  const f = fixture();
  const roam = new OnlineRoam(f.manager);
  assert.equal(roam.ensureCar("s13"), true);
  assert.equal(roam.ensureCar("s13"), true);
  assert.equal(f.calls.filter(([name]) => name === "equip").length, 1);
  roam.dispose();
  assert.equal(f.calls.filter(([name]) => name === "restore").length, 1);
});

test("pause is allowed in online roam but blocked while an online race is active", () => {
  assert.equal(onlinePauseBlocked({ online: true, phase: "idle" }), false);
  assert.equal(onlinePauseBlocked({ online: true, phase: "countdown" }), true);
  assert.equal(onlinePauseBlocked({ online: true, phase: "racing" }), true);
  assert.equal(onlinePauseBlocked({ online: false, phase: "racing" }), false);
});
