import test from "node:test";
import assert from "node:assert/strict";
import {
  PARKOUR_BY_ID,
  PARKOUR_COUNTDOWN_MS,
  PARKOUR_COURSES,
  PARKOUR_INTERMISSION_MS,
  createParkourEvent,
  finishParkourAttempt,
  parkourActiveAttempt,
  parkourGateReached,
  rankParkourAttempts,
  recordParkourCheckpoint,
  tickParkour,
} from "../src/game/parkour.js";

const players = [
  { id: "player-2", number: 2 },
  { id: "player-1", number: 1 },
  { id: "player-3", number: 3 },
];

function event(courseId = "stunt", now = 1000) {
  return createParkourEvent(courseId, players, now);
}

function running(value, now) {
  tickParkour(value, now);
  return value;
}

test("both existing parkour courses expose bounded limits and ordered checkpoints", () => {
  assert.deepEqual(
    PARKOUR_COURSES.map(({ id, limitMs, gates }) => [
      id,
      limitMs,
      gates.length,
    ]),
    [
      ["stunt", 90000, 17],
      ["jump", 130000, 12],
    ],
  );
  assert.equal(PARKOUR_BY_ID.stunt.name, "APEX PARKOUR TOWER");
  assert.equal(PARKOUR_BY_ID.jump.name, "SKYLINE TOWER JUMP");
  assert.deepEqual(PARKOUR_BY_ID.jump.gates[8], {
    x: 348.5,
    y: 86.5,
    z: 342.5,
  });
  for (const course of PARKOUR_COURSES) {
    assert.equal(course.staging.length, 4);
    assert.equal(course.reward, undefined);
    assert.equal(course.bestKey, undefined);
    assert.deepEqual(course.gates.at(-1), course.finish);
    for (const gate of course.gates) {
      assert.ok(
        Number.isFinite(gate.x) &&
          Number.isFinite(gate.y) &&
          Number.isFinite(gate.z),
      );
    }
  }
});

test("Skyline checkpoint heights match the built tower decks", () => {
  assert.equal(PARKOUR_BY_ID.jump.gates[4].y, 34.5);
  assert.equal(PARKOUR_BY_ID.jump.gates[5].y, 46.5);
});

test("the finish gate requires crown altitude, not a sphere through the floor", () => {
  const jump = PARKOUR_BY_ID.jump;
  const last = jump.gates.length - 1;
  const finish = jump.finish;
  assert.equal(
    parkourGateReached(jump, last, finish.x, finish.y, finish.z, 12),
    true,
  );
  assert.equal(
    parkourGateReached(jump, last, finish.x, finish.y, finish.z - 6, 12),
    true,
  );
  // The old 12 m 3D sphere first fired here, 3.44 m under the crown ramp.
  assert.equal(
    parkourGateReached(jump, last, 339.04, 119.06, 346.83, 12),
    false,
  );
  // Ordinary gates keep the 3D sphere.
  const gate = jump.gates[10];
  assert.equal(
    parkourGateReached(jump, 10, gate.x, gate.y, gate.z, 12),
    true,
  );
  assert.equal(
    parkourGateReached(jump, 10, gate.x, gate.y + 11, gate.z, 12),
    true,
  );
});

test("events snapshot participants in stable player-number order", () => {
  const value = event();
  assert.equal(value.courseId, "stunt");
  assert.equal(value.phase, "countdown");
  assert.equal(value.activeIndex, 0);
  assert.equal(value.countdownEndsAt, 1000 + PARKOUR_COUNTDOWN_MS);
  assert.deepEqual(
    value.attempts.map((attempt) => [
      attempt.playerId,
      attempt.number,
      attempt.status,
    ]),
    [
      ["player-1", 1, "pending"],
      ["player-2", 2, "pending"],
      ["player-3", 3, "pending"],
    ],
  );
  assert.equal(parkourActiveAttempt(value).playerId, "player-1");
});

test("countdown starts the active clock at its scheduled boundary", () => {
  const value = event("jump", 5000);
  tickParkour(value, 7999);
  assert.equal(value.phase, "countdown");
  tickParkour(value, 8000);
  assert.equal(value.phase, "running");
  assert.equal(value.turnStartedAt, 8000);
  assert.equal(value.deadlineAt, 8000 + 130000);
  assert.equal(parkourActiveAttempt(value).status, "running");
});

test("unlimited multiplayer events never timeout and can finish beyond the course limit", () => {
  const value = createParkourEvent("stunt", players, 5000, { unlimited: true });
  assert.equal(value.unlimited, true);
  tickParkour(value, value.countdownEndsAt);
  assert.equal(value.deadlineAt, null);
  const finishAt = value.turnStartedAt + PARKOUR_BY_ID.stunt.limitMs + 5000;
  tickParkour(value, finishAt);
  assert.equal(value.phase, "running");
  for (let index = 0; index < PARKOUR_BY_ID.stunt.gates.length; index++) {
    assert.equal(
      recordParkourCheckpoint(value, "player-1", index, finishAt + index),
      true,
    );
  }
  assert.equal(value.attempts[0].status, "finished");
  assert.equal(
    value.attempts[0].timeMs,
    PARKOUR_BY_ID.stunt.limitMs + 5000 + PARKOUR_BY_ID.stunt.gates.length - 1,
  );
});

test("only the active player can advance the next ordered checkpoint", () => {
  const value = running(event(), 4000);
  assert.equal(recordParkourCheckpoint(value, "player-2", 0, 4100), false);
  assert.equal(recordParkourCheckpoint(value, "player-1", 1, 4100), false);
  assert.equal(recordParkourCheckpoint(value, "player-1", 0, 4100), true);
  assert.equal(parkourActiveAttempt(value).checkpoint, 1);
  assert.equal(recordParkourCheckpoint(value, "player-1", 0, 4200), false);
  assert.equal(recordParkourCheckpoint(value, "player-1", 1, 4200), true);
});

test("the final ordered checkpoint finishes with server-held elapsed time", () => {
  const value = running(event(), 4000);
  const course = PARKOUR_BY_ID.stunt;
  for (let index = 0; index < course.gates.length - 1; index++) {
    assert.equal(
      recordParkourCheckpoint(value, "player-1", index, 4100 + index * 100),
      true,
    );
  }
  assert.equal(
    recordParkourCheckpoint(value, "player-1", course.gates.length - 1, 20000),
    true,
  );
  assert.equal(value.phase, "intermission");
  assert.deepEqual(value.attempts[0], {
    playerId: "player-1",
    number: 1,
    status: "finished",
    checkpoint: course.gates.length,
    timeMs: 16000,
    reason: "finished",
  });
  assert.equal(value.nextTurnAt, 20000 + PARKOUR_INTERMISSION_MS);
});

test("late checkpoints cannot beat the deadline and timeout records DNF", () => {
  const value = running(event(), 4000);
  assert.equal(
    recordParkourCheckpoint(value, "player-1", 0, value.deadlineAt - 1),
    true,
  );
  assert.equal(
    recordParkourCheckpoint(value, "player-1", 1, value.deadlineAt),
    false,
  );
  tickParkour(value, value.deadlineAt);
  assert.equal(value.attempts[0].status, "dnf");
  assert.equal(value.attempts[0].reason, "timeout");
  assert.equal(value.attempts[0].timeMs, null);
  assert.equal(value.phase, "intermission");
});

test("a checkpoint at the exact deadline cannot finish the attempt", () => {
  const value = running(event("jump"), 4000);
  assert.equal(
    recordParkourCheckpoint(value, "player-1", 0, value.deadlineAt),
    false,
  );
  assert.equal(parkourActiveAttempt(value).checkpoint, 0);
  tickParkour(value, value.deadlineAt);
  assert.equal(value.attempts[0].status, "dnf");
  assert.equal(value.attempts[0].reason, "timeout");
});

test("forfeit records DNF and advances without rewarding career progress", () => {
  const value = running(event(), 4000);
  assert.equal(finishParkourAttempt(value, "player-2", "forfeit", 5000), false);
  assert.equal(finishParkourAttempt(value, "player-1", "forfeit", 5000), true);
  assert.equal(value.attempts[0].status, "dnf");
  assert.equal(value.attempts[0].reason, "forfeit");
  tickParkour(value, 5000 + PARKOUR_INTERMISSION_MS);
  assert.equal(value.phase, "countdown");
  assert.equal(value.activeIndex, 1);
  assert.equal(parkourActiveAttempt(value).playerId, "player-2");
});

test("every attempt runs once and results rank lowest time first with deterministic ties", () => {
  const value = event("jump", 0);
  tickParkour(value, PARKOUR_COUNTDOWN_MS);
  recordParkourCheckpoint(value, "player-1", 0, PARKOUR_COUNTDOWN_MS + 100);
  finishParkourAttempt(
    value,
    "player-1",
    "finished",
    PARKOUR_COUNTDOWN_MS + 20000,
  );
  tickParkour(value, PARKOUR_COUNTDOWN_MS + 20000 + PARKOUR_INTERMISSION_MS);
  tickParkour(value, PARKOUR_COUNTDOWN_MS + 25500);
  finishParkourAttempt(
    value,
    "player-2",
    "finished",
    PARKOUR_COUNTDOWN_MS + 45500,
  );
  tickParkour(value, PARKOUR_COUNTDOWN_MS + 45500 + PARKOUR_INTERMISSION_MS);
  tickParkour(value, PARKOUR_COUNTDOWN_MS + 51000);
  finishParkourAttempt(
    value,
    "player-3",
    "forfeit",
    PARKOUR_COUNTDOWN_MS + 52000,
  );
  tickParkour(value, PARKOUR_COUNTDOWN_MS + 52000 + PARKOUR_INTERMISSION_MS);

  assert.equal(value.phase, "results");
  assert.deepEqual(
    rankParkourAttempts(value).map((row) => [
      row.playerId,
      row.status,
      row.timeMs,
    ]),
    [
      ["player-1", "finished", 20000],
      ["player-2", "finished", 20000],
      ["player-3", "dnf", null],
    ],
  );
});

test("a disconnected active attempt can become DNF while later participants keep their turn", () => {
  const value = running(event(), 4000);
  assert.equal(
    finishParkourAttempt(value, "player-1", "disconnect", 4500),
    true,
  );
  tickParkour(value, 4500 + PARKOUR_INTERMISSION_MS);
  assert.equal(value.phase, "countdown");
  assert.equal(value.activeIndex, 1);
  assert.equal(value.attempts[1].status, "pending");
});

test("an active countdown disconnect becomes DNF without starting a playable turn", () => {
  const value = event("jump", 1000);
  assert.equal(
    finishParkourAttempt(value, "player-1", "disconnect", 1500),
    true,
  );
  assert.equal(value.phase, "intermission");
  assert.equal(value.attempts[0].status, "dnf");
  assert.equal(value.attempts[0].reason, "disconnect");
  assert.equal(value.turnStartedAt, value.countdownEndsAt);
  assert.equal(value.nextTurnAt, 1500 + PARKOUR_INTERMISSION_MS);
});

test("advancing past intermission skips waiting participants who already left", () => {
  const value = running(event(), 4000);
  finishParkourAttempt(value, "player-1", "forfeit", 5000);
  value.attempts[1].status = "dnf";
  value.attempts[1].reason = "disconnect";
  tickParkour(value, 5000 + PARKOUR_INTERMISSION_MS);
  assert.equal(value.phase, "countdown");
  assert.equal(value.activeIndex, 2);
  assert.equal(parkourActiveAttempt(value).playerId, "player-3");

  const allLeft = event("jump", 0);
  for (const attempt of allLeft.attempts) {
    attempt.status = "dnf";
    attempt.reason = "disconnect";
  }
  allLeft.phase = "intermission";
  allLeft.nextTurnAt = PARKOUR_INTERMISSION_MS;
  tickParkour(allLeft, allLeft.nextTurnAt);
  assert.equal(allLeft.phase, "results");
  assert.equal(allLeft.activeIndex, allLeft.attempts.length);
});
