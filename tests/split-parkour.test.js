import test from "node:test";
import assert from "node:assert/strict";
import {
  PARKOUR_BY_ID,
  PARKOUR_COUNTDOWN_MS,
  PARKOUR_INTERMISSION_MS,
  parkourActiveAttempt,
} from "../src/game/parkour.js";
import { SplitParkourCoordinator } from "../src/game/splitParkour.js";

class FakeVehicle {
  constructor(slot, game) {
    this.slot = slot;
    this.game = game;
    this.pos = { x: 100 + slot * 10, z: 200 + slot * 10 };
    this.y = 2 + slot;
    this.yaw = slot * 0.2;
    this.vLong = 0;
    this.vLat = 0;
    this.yawRate = 0;
    this.damageLocked = false;
    this.poseCalls = [];
    this.syncCalls = 0;
    this.updateCalls = [];
    this.damageCalls = 0;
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

  _syncTransform() {
    this.syncCalls++;
  }

  update(dt, controls) {
    this.updateCalls.push({ dt, controls });
    this.pos.x += (controls?.throttle || 0) * dt;
    return null;
  }

  applyDamage() {
    this.damageCalls++;
  }
}

function makeHarness(numbers = [0, 1, 2]) {
  const barriers = [PARKOUR_BY_ID.stunt, PARKOUR_BY_ID.jump].map((course) => ({
    id: course.id,
    barrier: {},
    barrierMesh: { visible: true },
  }));
  const calls = { barrier: [], results: [], career: 0 };
  const game = {
    state: "split",
    voteOpen: false,
    raceManager: null,
    input: {
      pressed(code) {
        return this.edge.has(code);
      },
      edge: new Set(),
      padSlots: numbers
        .filter((slot) => slot > 0)
        .map((slot) => ({
          index: 6 + slot,
          edge: new Set(),
          back: false,
        })),
    },
    sky: { night: false },
    audio: {
      countdown() {},
      ui() {},
    },
    world: {
      parkourCourses: barriers,
      groundHeightAt: (_x, _z, fallback) => fallback || 0,
    },
    _setBarrier(course, open) {
      calls.barrier.push({ id: course.id, open });
      course._open = open;
      if (course.barrierMesh) course.barrierMesh.visible = !open;
    },
    addMoney() {
      calls.career++;
    },
    saveNow() {
      calls.career++;
    },
    syncPlayerDamage() {
      calls.career++;
    },
    writeSave() {
      calls.career++;
    },
  };
  const players = numbers.map((slot) => ({
    slot,
    number: slot + 1,
    name: `P${slot + 1}`,
    vehicle: new FakeVehicle(slot, game),
    padIndex: slot > 0 ? 6 + slot : null,
    garage: false,
  }));
  const multi = {
    players,
    active: true,
    splitParkour: null,
    padSlotFor(slot) {
      const player = players[slot];
      return (
        game.input.padSlots.find(
          (s) => player && s.index === player.padIndex,
        ) || null
      );
    },
    showSplitResults(payload) {
      calls.results.push(payload);
    },
    snapCameras() {},
  };
  game.multi = multi;
  const coordinator = new SplitParkourCoordinator(game);
  multi.splitParkour = coordinator;
  return { game, multi, coordinator, barriers, calls };
}

function placeAtGate(coordinator, index, heightOffset = 0) {
  const attempt = parkourActiveAttempt(coordinator.event);
  const gate = coordinator.course.gates[index];
  const vehicle = coordinator.activeVehicle;
  vehicle.pos.x = gate.x;
  vehicle.pos.z = gate.z;
  vehicle.y = gate.y + heightOffset;
}

function finishActive(coordinator) {
  for (let i = 0; i < coordinator.course.gates.length; i++) {
    placeAtGate(coordinator, i);
    coordinator.update(0);
  }
}

test("starting stages every driver by player number and puts the first active car on the start line", () => {
  const { coordinator, game, barriers } = makeHarness([2, 0, 1]);
  assert.equal(coordinator.start("stunt"), true);

  assert.deepEqual(
    coordinator.event.attempts.map((a) => a.number),
    [1, 2, 3],
  );
  assert.equal(
    coordinator.event.attempts.map((a) => a.playerId).join(","),
    "p1,p2,p3",
  );
  for (const number of [1, 2, 3]) {
    const vehicle = game.multi.players.find(
      (p) => p.slot + 1 === number,
    ).vehicle;
    const staging = PARKOUR_BY_ID.stunt.staging[number - 1];
    const call = vehicle.poseCalls[0];
    assert.deepEqual(call, { x: staging.x, z: staging.z, yaw: staging.yaw });
    assert.equal(vehicle.y, staging.y);
    assert.equal(vehicle._groundY ?? vehicle.y, vehicle.y);
  }
  assert.equal(coordinator.activeSlot, 0);
  const first = game.multi.players.find((p) => p.slot === 0).vehicle;
  assert.deepEqual(first.pos, {
    x: PARKOUR_BY_ID.stunt.start.x,
    z: PARKOUR_BY_ID.stunt.start.z,
  });
  assert.equal(first.yaw, PARKOUR_BY_ID.stunt.start.yaw);
  assert.equal(barriers.find((b) => b.id === "stunt")._open, true);
  assert.equal(
    coordinator.controlsAllowed(0),
    false,
    "countdown must lock the active driver",
  );
  assert.equal(
    coordinator.controlsAllowed(1),
    false,
    "inactive drivers must be locked",
  );
  assert.equal(
    coordinator.simulates(0),
    false,
    "countdown cars must stay frozen",
  );
});

test("the countdown unlocks only the active driver at the portable event boundary", () => {
  const { coordinator } = makeHarness();
  coordinator.start("jump");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);

  assert.equal(coordinator.event.phase, "running");
  assert.equal(coordinator.controlsAllowed(0), true);
  assert.equal(coordinator.controlsAllowed(1), false);
  assert.equal(coordinator.simulates(0), true);
  assert.equal(coordinator.simulates(1), false);
  assert.equal(
    coordinator.activeVehicle,
    coordinator.game.multi.players[0].vehicle,
  );
});

test("the active HUD shows a brief GO state when the countdown ends", () => {
  const { coordinator } = makeHarness();
  coordinator.start("stunt");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);

  assert.equal(coordinator.hudFor(0).go, true);
  coordinator.update(0.75);
  assert.equal(coordinator.hudFor(0).go, false);
});

test("checkpoints require the active player, ordered gates, and matching 3D height", () => {
  const { coordinator } = makeHarness();
  coordinator.start("jump");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);

  placeAtGate(coordinator, 0, PARKOUR_BY_ID.jump.gateRadius + 1);
  coordinator.update(0.001);
  assert.equal(parkourActiveAttempt(coordinator.event).checkpoint, 0);

  placeAtGate(coordinator, 0);
  coordinator.update(0.001);
  assert.equal(parkourActiveAttempt(coordinator.event).checkpoint, 1);

  placeAtGate(coordinator, 2);
  coordinator.update(0.001);
  assert.equal(
    parkourActiveAttempt(coordinator.event).checkpoint,
    1,
    "skipped gates do not count",
  );

  placeAtGate(coordinator, 1);
  coordinator.update(0.001);
  assert.equal(parkourActiveAttempt(coordinator.event).checkpoint, 2);
});

test("the final ordered gate finishes the active attempt without career rewards", () => {
  const { coordinator, calls } = makeHarness();
  coordinator.start("jump");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);

  for (let i = 0; i < PARKOUR_BY_ID.jump.gates.length; i++) {
    placeAtGate(coordinator, i);
    coordinator.update(0.001);
  }

  const attempt = coordinator.event.attempts[0];
  assert.equal(attempt.status, "finished");
  assert.equal(attempt.reason, "finished");
  assert.equal(attempt.timeMs, PARKOUR_BY_ID.jump.gates.length);
  assert.equal(coordinator.event.phase, "intermission");
  assert.equal(calls.career, 0);
});

test("P1 reset and an active guest gamepad forfeit record DNF and advance turns", () => {
  const { coordinator, game } = makeHarness([0, 1]);
  coordinator.start("stunt");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);

  game.input.edge.add("KeyR");
  coordinator.update(0.001);
  assert.equal(coordinator.event.attempts[0].status, "dnf");
  assert.equal(coordinator.event.attempts[0].reason, "reset");
  assert.equal(coordinator.event.phase, "intermission");

  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);
  assert.equal(coordinator.activeSlot, 1);
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  Object.assign(
    game.input.padSlots.find((s) => s.index === 7),
    { back: true, edge: new Set() },
  );
  coordinator.update(0.001);

  assert.equal(coordinator.event.attempts[1].status, "dnf");
  assert.equal(coordinator.event.attempts[1].reason, "forfeit");
  assert.equal(coordinator.event.phase, "intermission");
  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);
  assert.equal(coordinator.event.phase, "results");
  assert.equal(game.state, "splitResults");
});

test("a disconnected active guest pad records DNF and advances the turn", () => {
  const { coordinator, game } = makeHarness([0, 1]);
  coordinator.start("stunt");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  game.input.edge.add("KeyR");
  coordinator.update(0.001);
  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  assert.equal(coordinator.activeSlot, 1);

  game.input.padSlots.length = 0;
  coordinator.update(0.001);

  assert.equal(coordinator.event.attempts[1].status, "dnf");
  assert.equal(coordinator.event.attempts[1].reason, "disconnect");
  assert.equal(coordinator.event.phase, "intermission");
});

test("P1 gamepad reset and guest gamepad reset work on their own active turns", () => {
  const { coordinator, game } = makeHarness([0, 1]);
  game.multi.players[0].padIndex = 6;
  game.input.padSlots.push({ index: 6, edge: new Set(["KeyR"]) });
  coordinator.start("stunt");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  coordinator.update(0.001);
  assert.equal(coordinator.event.attempts[0].reason, "reset");

  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  Object.assign(
    game.input.padSlots.find((s) => s.index === 7),
    { edge: new Set(["KeyR"]) },
  );
  coordinator.update(0.001);
  assert.equal(coordinator.event.attempts[1].reason, "reset");
});

test("an active multiplayer turn remains running beyond the former course limit", () => {
  const { coordinator } = makeHarness([0, 1]);
  coordinator.start("stunt");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  coordinator.update(PARKOUR_BY_ID.stunt.limitMs / 1000 + 0.001);

  assert.equal(coordinator.event.unlimited, true);
  assert.equal(coordinator.event.deadlineAt, null);
  assert.equal(coordinator.event.attempts[0].status, "running");
  assert.equal(coordinator.event.phase, "running");
});

test("results rank finish time first and break ties in favor of the lower player number", () => {
  const { coordinator, game, calls } = makeHarness([0, 1, 2]);
  coordinator.start("jump");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  finishActive(coordinator);

  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  finishActive(coordinator);

  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  Object.assign(
    game.input.padSlots.find((s) => s.index === 8),
    { edge: new Set(["KeyR"]) },
  );
  coordinator.update(0.001);
  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);

  assert.equal(coordinator.event.phase, "results");
  assert.equal(game.state, "splitResults");
  const payload = calls.results.at(-1);
  assert.ok(payload.parkour);
  assert.deepEqual(
    payload.results.map((r) => r.number),
    [1, 2, 3],
  );
  assert.deepEqual(
    payload.results.map((r) => r.status),
    ["finished", "finished", "dnf"],
  );
  assert.equal(payload.results[0].position, 1, "P1 wins the zero-time tie");
  assert.equal(payload.results[0].time, 0);
  assert.equal(payload.results[2].reason, "reset");
  assert.equal(payload.results[2].time, null);
  assert.equal("reward" in payload.parkour, false);
  assert.equal("bestKey" in payload.parkour, false);
});

test("a faster later turn wins, while DNF rows follow finishers", () => {
  const { coordinator, calls } = makeHarness([0, 1, 2]);
  coordinator.start("jump");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  coordinator.update(1);
  finishActive(coordinator);

  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  finishActive(coordinator);

  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  Object.assign(
    coordinator.game.input.padSlots.find((s) => s.index === 8),
    { edge: new Set(["KeyR"]) },
  );
  coordinator.update(0.001);
  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);

  const rows = calls.results.at(-1).results;
  assert.deepEqual(
    rows.map((r) => r.number),
    [2, 1, 3],
  );
  assert.equal(rows[0].position, 1);
  assert.equal(rows[1].position, 2);
  assert.equal(rows[2].status, "dnf");
});

test("all four sequential drivers appear in final rankings ordered by recorded time", () => {
  const { coordinator, game, calls } = makeHarness([0, 1, 2, 3]);
  coordinator.start("stunt");

  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  coordinator.update(3);
  finishActive(coordinator);
  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);

  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  coordinator.update(1);
  finishActive(coordinator);
  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);

  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  coordinator.update(2);
  finishActive(coordinator);
  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);

  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  coordinator.update(0.5);
  finishActive(coordinator);
  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);

  assert.equal(coordinator.event.phase, "results");
  const payload = calls.results.at(-1);
  assert.deepEqual(payload.results.map((row) => row.number), [4, 2, 3, 1]);
  assert.deepEqual(payload.results.map((row) => row.position), [1, 2, 3, 4]);
  assert.deepEqual(
    payload.results.map((row) => row.status),
    ["finished", "finished", "finished", "finished"],
  );
  assert.equal(payload.parkour.winner.number, 4);
  assert.equal(game.state, "splitResults");
});

test("all-DNF results do not invent a finish-time winner", () => {
  const { coordinator, calls } = makeHarness([0, 1]);
  coordinator.start("jump");
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  coordinator.game.input.pressed = (code) => code === "KeyR";
  coordinator.update(0.001);
  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);
  coordinator.update(PARKOUR_COUNTDOWN_MS / 1000);
  Object.assign(
    coordinator.game.input.padSlots.find((s) => s.index === 7),
    { back: true, edge: new Set() },
  );
  coordinator.update(0.001);
  coordinator.update(PARKOUR_INTERMISSION_MS / 1000);

  const payload = calls.results.at(-1);
  assert.equal(payload.parkour.winner, null);
  assert.equal(payload.results[0].status, "dnf");
  assert.equal(payload.results[1].status, "dnf");
});

test("stopping restores pre-event poses and damage locks and closes the course barrier", () => {
  const { coordinator, game, barriers, calls } = makeHarness();
  const saved = game.multi.players.map((p) => ({
    x: p.vehicle.pos.x,
    y: p.vehicle.y,
    z: p.vehicle.pos.z,
    yaw: p.vehicle.yaw,
    damageLocked: p.vehicle.damageLocked,
  }));
  game.multi.players[2].vehicle.damageLocked = true;
  saved[2].damageLocked = true;

  coordinator.start("stunt");
  assert.equal(game.multi.players[1].vehicle.damageLocked, true);
  game.multi.players[1].vehicle.pos.x = -999;
  assert.equal(coordinator.stop(), true);

  assert.equal(coordinator.active, false);
  for (let i = 0; i < game.multi.players.length; i++) {
    const vehicle = game.multi.players[i].vehicle;
    const { x, y, z, yaw } = saved[i];
    assert.deepEqual(
      { x: vehicle.pos.x, y: vehicle.y, z: vehicle.pos.z, yaw: vehicle.yaw },
      { x, y, z, yaw },
    );
    assert.equal(vehicle.damageLocked, saved[i].damageLocked);
  }
  assert.equal(barriers.find((b) => b.id === "stunt")._open, false);
  assert.equal(calls.barrier.at(-1).open, false);
});

test("stopping restores exact saved heights instead of snapping airborne cars to the ground", () => {
  const { coordinator, game } = makeHarness([0, 1]);
  game.world.groundHeightAt = () => -40;
  const saved = game.multi.players.map((p) => p.vehicle.y);

  coordinator.start("stunt");
  assert.deepEqual(
    game.multi.players.map((p) => p.vehicle.y),
    [0, 0],
  );
  coordinator.stop();

  assert.deepEqual(
    game.multi.players.map((p) => p.vehicle.y),
    saved,
  );
});

test("invalid or undersized split sessions cannot start a parkour event", () => {
  const { coordinator } = makeHarness([0]);
  assert.equal(coordinator.start("missing"), false);
  assert.equal(coordinator.start("stunt"), false);
  assert.equal(coordinator.active, false);
});
