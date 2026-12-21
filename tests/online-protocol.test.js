import test from "node:test";
import assert from "node:assert/strict";
import {
  StateBuffer,
  SequenceGate,
  decodeServerMessage,
  encodeClientPacket,
  isRoomSnapshot,
} from "../src/online-protocol.js";
import {
  PARKOUR_BY_ID,
  createParkourEvent,
  finishParkourAttempt,
  PARKOUR_COUNTDOWN_MS,
  tickParkour,
} from "../src/game/parkour.js";

const player = {
  id: "11111111-1111-4111-8111-111111111111",
  username: "Driver",
  number: 1,
  slot: 0,
  carId: "sp320",
  ready: true,
  result: null,
  lastState: null,
  roamPose: null,
};
const pose = { at: 2100, x: 12, y: 3, z: 14, yaw: 0.5, speed: 42 };
const result = { timeMs: 65000, position: 1, bestLapMs: 62000 };
const room = {
  code: "ABC234",
  hostId: player.id,
  status: "lobby",
  raceId: null,
  laps: null,
  players: [{ ...player, connected: true }],
  sequence: 7,
  createdAt: 1000,
  updatedAt: 2000,
  startedAt: null,
  startAt: null,
  seed: null,
  expiresAt: 2000000,
};
const roamRoom = { ...room, status: "roam", sequence: 8, startedAt: 2000 };
const racingRoom = {
  ...room,
  status: "racing",
  raceId: "downtown",
  laps: 2,
  players: [{ ...player, lastState: pose, roamPose: pose, connected: true }],
  sequence: 9,
  startedAt: 2000,
  startAt: 5000,
  seed: 42,
};
const resultsRoom = {
  ...racingRoom,
  status: "results",
  players: [
    { ...player, result, lastState: pose, roamPose: pose, connected: true },
  ],
  sequence: 12,
};
const closedRoom = {
  ...room,
  hostId: null,
  status: "closed",
  players: [{ ...player, number: 2, slot: 1, connected: false }],
  sequence: 13,
};
const parkourEvent = createParkourEvent(
  "stunt",
  [
    { id: player.id, number: 1 },
    { id: "22222222-2222-4222-8222-222222222222", number: 2 },
  ],
  1000 + PARKOUR_COUNTDOWN_MS,
);

test("client packets exactly match the tower room contract", () => {
  const cases = [
    ["ready", { ready: true }, { type: "ready", ready: true }],
    ["car", { carId: "s13" }, { type: "car", carId: "s13" }],
    ["begin", {}, { type: "begin" }],
    ["rematch", {}, { type: "rematch" }],
    ["race", { raceId: "downtown" }, { type: "race", raceId: "downtown" }],
    [
      "capabilities",
      { features: ["parkour"] },
      { type: "capabilities", features: ["parkour"] },
    ],
    ["parkour", { courseId: "stunt" }, { type: "parkour", courseId: "stunt" }],
    [
      "parkourCheckpoint",
      { index: 3 },
      { type: "parkourCheckpoint", index: 3 },
    ],
    ["parkourForfeit", {}, { type: "parkourForfeit" }],
    ["parkourReturn", {}, { type: "parkourReturn" }],
    ["return", {}, { type: "return" }],
    ["leave", {}, { type: "leave" }],
    [
      "state",
      { x: 1, y: 2, z: 3, yaw: 4, speed: 5 },
      { type: "state", x: 1, y: 2, z: 3, yaw: 4, speed: 5 },
    ],
    [
      "finish",
      { timeMs: 65000, position: 1, bestLapMs: 62000 },
      { type: "finish", timeMs: 65000, position: 1, bestLapMs: 62000 },
    ],
  ];
  for (const [type, fields, expected] of cases) {
    assert.deepEqual(JSON.parse(encodeClientPacket(type, fields)), expected);
  }
});

test("racing state carries bounded lap and checkpoint progress through interpolation", () => {
  const fields = { x: 1, y: 2, z: 3, yaw: 4, speed: 5, lap: 2, gateIdx: 3 };
  assert.deepEqual(JSON.parse(encodeClientPacket("state", fields)), {
    type: "state",
    ...fields,
  });
  assert.equal(encodeClientPacket("state", { ...fields, lap: 0 }), null);
  assert.equal(encodeClientPacket("state", { ...fields, gateIdx: -1 }), null);
  assert.equal(
    encodeClientPacket("state", { x: 1, y: 2, z: 3, yaw: 4, speed: 5, lap: 2 }),
    null,
  );

  const packet = {
    type: "state",
    seq: 10,
    playerId: player.id,
    at: 2100,
    ...fields,
  };
  assert.deepEqual(decodeServerMessage(JSON.stringify(packet)), packet);
  const buffer = new StateBuffer({ delayMs: 0 });
  assert.equal(
    buffer.add({
      at: 2000,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      speed: 10,
      lap: 1,
      gateIdx: 2,
    }),
    true,
  );
  assert.equal(
    buffer.add({
      at: 2200,
      x: 20,
      y: 0,
      z: 0,
      yaw: 0,
      speed: 20,
      lap: 2,
      gateIdx: 0,
    }),
    true,
  );
  assert.deepEqual(
    { lap: buffer.sample(2100).lap, gateIdx: buffer.sample(2100).gateIdx },
    { lap: 2, gateIdx: 0 },
  );
});

test("client validation rejects identity, unknown fields and out-of-range values", () => {
  assert.equal(encodeClientPacket("ready", { ready: "yes" }), null);
  assert.equal(encodeClientPacket("car", { carId: "not-a-car" }), null);
  assert.equal(encodeClientPacket("start", {}), null);
  assert.equal(encodeClientPacket("begin", { playerId: player.id }), null);
  assert.equal(encodeClientPacket("rematch", { ready: true }), null);
  assert.equal(encodeClientPacket("race", { raceId: "not-a-race" }), null);
  assert.equal(
    encodeClientPacket("race", { raceId: "downtown", laps: 2 }),
    null,
  );
  assert.equal(encodeClientPacket("race", { raceId: 1 }), null);
  assert.equal(encodeClientPacket("capabilities", { features: [] }), null);
  assert.equal(
    encodeClientPacket("capabilities", { features: ["parkour", "parkour"] }),
    null,
  );
  assert.equal(
    encodeClientPacket("capabilities", { features: ["unknown"] }),
    null,
  );
  assert.equal(
    encodeClientPacket("parkour", { courseId: "not-a-course" }),
    null,
  );
  assert.equal(
    encodeClientPacket("parkour", { courseId: "stunt", laps: 1 }),
    null,
  );
  assert.equal(encodeClientPacket("parkourCheckpoint", { index: -1 }), null);
  assert.equal(encodeClientPacket("parkourCheckpoint", { index: 32 }), null);
  assert.equal(encodeClientPacket("parkourCheckpoint", { index: 1.5 }), null);
  assert.equal(
    encodeClientPacket("parkourForfeit", { playerId: player.id }),
    null,
  );
  assert.equal(
    encodeClientPacket("parkourReturn", { courseId: "stunt" }),
    null,
  );
  assert.equal(encodeClientPacket("return", { raceId: "downtown" }), null);
  assert.equal(encodeClientPacket("leave", { playerId: player.id }), null);
  assert.equal(
    encodeClientPacket("state", { x: 2001, y: 0, z: 0, yaw: 0, speed: 0 }),
    null,
  );
  assert.equal(
    encodeClientPacket("state", { x: 0, y: 0, z: 0, yaw: 0, speed: 501 }),
    null,
  );
  // Stock cars can exceed 200 km/h; those state packets must still encode.
  assert.notEqual(
    encodeClientPacket("state", { x: 0, y: 0, z: 0, yaw: 0, speed: 300 }),
    null,
  );
  assert.equal(
    encodeClientPacket("state", {
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      speed: 0,
      playerId: player.id,
    }),
    null,
  );
  assert.equal(
    encodeClientPacket("finish", { timeMs: 1, position: 0, bestLapMs: 1 }),
    null,
  );
  assert.equal(
    encodeClientPacket("finish", { timeMs: 1, position: 1.5, bestLapMs: 1 }),
    null,
  );
  assert.equal(encodeClientPacket("unknown"), null);
});

test("all backend packet types pass complete boundary validation", () => {
  const state = { type: "state", seq: 10, playerId: player.id, ...pose };
  const packets = [
    { type: "welcome", seq: 7, playerId: player.id, serverNow: 7000, room },
    { type: "room", seq: 8, room: roamRoom },
    { type: "error", error: "not_host" },
    { type: "start", seq: 9, room: racingRoom, startAt: 5000, serverNow: 2000 },
    state,
    { type: "finish", seq: 11, playerId: player.id, result },
    { type: "parkour", seq: 11, event: parkourEvent },
    { type: "parkour", seq: 11, event: null },
    {
      type: "results",
      seq: 12,
      rows: [{ ...player, result }],
      room: resultsRoom,
    },
    {
      type: "playerLeft",
      seq: 13,
      playerId: player.id,
      hostId: null,
      room: closedRoom,
    },
  ];
  for (const packet of packets)
    assert.deepEqual(decodeServerMessage(JSON.stringify(packet)), packet);
  assert.deepEqual(
    decodeServerMessage(
      JSON.stringify({
        ...state,
        lastState: state,
      }),
    ),
    null,
  );
});

test("room snapshots expose connected only on players, not result rows", () => {
  const connected = { ...player, connected: true };
  const connectedRoom = { ...room, players: [connected] };
  assert.deepEqual(
    decodeServerMessage(
      JSON.stringify({
        type: "welcome",
        seq: 7,
        playerId: player.id,
        serverNow: 7000,
        room: connectedRoom,
      }),
    ),
    {
      type: "welcome",
      seq: 7,
      playerId: player.id,
      serverNow: 7000,
      room: connectedRoom,
    },
  );
  assert.deepEqual(
    decodeServerMessage(
      JSON.stringify({ type: "room", seq: 7, room: connectedRoom }),
    ),
    {
      type: "room",
      seq: 7,
      room: connectedRoom,
    },
  );
  assert.equal(
    decodeServerMessage(
      JSON.stringify({ type: "welcome", seq: 7, playerId: player.id, room }),
    ),
    null,
  );
  assert.equal(
    decodeServerMessage(
      JSON.stringify({
        type: "welcome",
        seq: 7,
        playerId: player.id,
        serverNow: -1,
        room,
      }),
    ),
    null,
  );
  assert.equal(
    decodeServerMessage(
      JSON.stringify({
        type: "results",
        seq: 12,
        rows: [{ ...player, result, connected: true }],
        room: resultsRoom,
      }),
    ),
    null,
  );
});

test("room validation enforces status, race metadata, stable numbers and host identity", () => {
  assert.equal(isRoomSnapshot(room), true);
  assert.equal(isRoomSnapshot(roamRoom), true);
  assert.equal(isRoomSnapshot(racingRoom), true);
  assert.equal(isRoomSnapshot(resultsRoom), true);
  assert.equal(isRoomSnapshot(closedRoom), true);

  const invalid = [
    { ...room, status: "finished" },
    { ...room, raceId: "dockside", laps: 1 },
    { ...room, laps: 1 },
    { ...roamRoom, raceId: "dockside" },
    { ...racingRoom, raceId: "not-a-race" },
    { ...racingRoom, laps: 1 },
    { ...racingRoom, raceId: null },
    { ...resultsRoom, players: [{ ...player, result: null, connected: true }] },
    { ...closedRoom, raceId: "dockside", laps: 1 },
    { ...room, hostId: null },
    { ...room, hostId: "22222222-2222-4222-8222-222222222222" },
    { ...room, players: [{ ...player, number: 2, connected: true }] },
    { ...room, players: [{ ...player, number: 0, connected: true }] },
    {
      ...room,
      players: [
        { ...player, connected: true },
        {
          ...player,
          id: "22222222-2222-4222-8222-222222222222",
          number: 5,
          slot: 1,
          connected: true,
        },
      ],
    },
    { ...room, players: [{ ...player, slot: -1, connected: true }] },
    { ...room, players: [{ ...player, connected: "yes" }] },
    {
      ...room,
      players: [
        { ...player, number: 1, slot: 0, roamPose: undefined, connected: true },
      ],
    },
    {
      ...room,
      players: [
        { ...player, connected: true },
        {
          ...player,
          id: "22222222-2222-4222-8222-222222222222",
          username: "Two",
          connected: true,
        },
      ],
    },
  ];
  for (const value of invalid)
    assert.equal(isRoomSnapshot(value), false, JSON.stringify(value));
});

test("incoming messages are bounded, JSON-only and schema checked", () => {
  assert.equal(decodeServerMessage("{"), null);
  assert.equal(decodeServerMessage("null"), null);
  assert.equal(decodeServerMessage(new ArrayBuffer(8)), null);
  assert.equal(decodeServerMessage("x".repeat(17000)), null);
  assert.equal(
    decodeServerMessage(
      JSON.stringify({
        type: "state",
        seq: 1,
        playerId: player.id,
        ...pose,
        speed: -1,
      }),
    ),
    null,
  );
  assert.equal(
    decodeServerMessage(JSON.stringify({ type: "unknown", seq: 1 })),
    null,
  );
  assert.equal(
    decodeServerMessage(
      JSON.stringify({ type: "error", error: "x".repeat(100) }),
    ),
    null,
  );
  assert.equal(
    decodeServerMessage(
      JSON.stringify({
        type: "start",
        seq: 9,
        room: roamRoom,
        startAt: 5000,
        serverNow: 2000,
      }),
    ),
    null,
  );
  assert.equal(
    decodeServerMessage(
      JSON.stringify({
        type: "results",
        seq: 12,
        rows: [{ ...player, result }],
        room: racingRoom,
      }),
    ),
    null,
  );
});

test("parkour events enforce phase clocks and ordered attempt states", () => {
  const fresh = () =>
    createParkourEvent(
      "stunt",
      [
        { id: player.id, number: 1 },
        { id: "22222222-2222-4222-8222-222222222222", number: 2 },
      ],
      4000,
    );
  const countdown = fresh();
  const running = fresh();
  tickParkour(running, running.countdownEndsAt);
  const intermission = fresh();
  tickParkour(intermission, intermission.countdownEndsAt);
  finishParkourAttempt(
    intermission,
    player.id,
    "forfeit",
    intermission.turnStartedAt + 1000,
  );
  const encode = (event) => JSON.stringify({ type: "parkour", seq: 14, event });

  assert.deepEqual(
    decodeServerMessage(encode(countdown)),
    JSON.parse(encode(countdown)),
  );
  assert.deepEqual(
    decodeServerMessage(encode(running)),
    JSON.parse(encode(running)),
  );
  assert.deepEqual(
    decodeServerMessage(encode(intermission)),
    JSON.parse(encode(intermission)),
  );
  const invalid = [
    { ...countdown, countdownEndsAt: null },
    { ...countdown, deadlineAt: countdown.countdownEndsAt + 1000 },
    { ...running, deadlineAt: null },
    { ...running, turnStartedAt: running.turnStartedAt + 1 },
    { ...running, deadlineAt: running.turnStartedAt + 1 },
    { ...intermission, nextTurnAt: null },
    {
      ...running,
      attempts: running.attempts.map((attempt, index) =>
        index === 1
          ? { ...attempt, status: "finished", timeMs: 1000, reason: "finished" }
          : attempt,
      ),
    },
    {
      ...intermission,
      attempts: intermission.attempts.map((attempt, index) =>
        index === 0
          ? {
              ...attempt,
              status: "finished",
              timeMs: 1000,
              reason: "finished",
              checkpoint: 0,
            }
          : attempt,
      ),
    },
  ];
  for (const event of invalid)
    assert.equal(
      decodeServerMessage(encode(event)),
      null,
      JSON.stringify(event),
    );
});

test("unlimited parkour wire events allow null deadlines and long finished times", () => {
  const event = createParkourEvent(
    "stunt",
    [{ id: player.id, number: 1 }],
    4000,
    { unlimited: true },
  );
  tickParkour(event, event.countdownEndsAt);
  const finishAt = event.turnStartedAt + PARKOUR_BY_ID.stunt.limitMs + 5000;
  event.attempts[0].checkpoint = PARKOUR_BY_ID.stunt.gates.length;
  finishParkourAttempt(event, player.id, "finished", finishAt);
  const packet = { type: "parkour", seq: 14, event };
  assert.equal(event.deadlineAt, null);
  assert.equal(event.attempts[0].timeMs, PARKOUR_BY_ID.stunt.limitMs + 5000);
  assert.deepEqual(
    decodeServerMessage(JSON.stringify(packet)),
    packet,
  );
});

test("parkour results require the exact server-issued ranking order", () => {
  const otherId = "22222222-2222-4222-8222-222222222222";
  const event = createParkourEvent(
    "stunt",
    [
      { id: player.id, number: 1 },
      { id: otherId, number: 2 },
    ],
    4000,
  );
  tickParkour(event, event.countdownEndsAt);
  finishParkourAttempt(event, player.id, "forfeit", event.turnStartedAt + 1000);
  tickParkour(event, event.nextTurnAt);
  tickParkour(event, event.countdownEndsAt);
  finishParkourAttempt(event, otherId, "forfeit", event.turnStartedAt + 1000);
  tickParkour(event, event.nextTurnAt);
  event.attempts[0] = {
    ...event.attempts[0],
    status: "finished",
    checkpoint: PARKOUR_BY_ID.stunt.gates.length,
    timeMs: 20000,
    reason: "finished",
  };
  const packet = {
    type: "parkour",
    seq: 14,
    event,
    ranking: [player.id, otherId],
  };
  const encode = (value) => JSON.stringify(value);

  assert.deepEqual(decodeServerMessage(encode(packet)), packet);
  for (const invalid of [
    { type: "parkour", seq: 14, event },
    { ...packet, ranking: [otherId, player.id] },
    { ...packet, ranking: [player.id, player.id] },
    { ...packet, ranking: [player.id] },
    { ...packet, ranking: [player.id, otherId, player.id] },
    { ...packet, ranking: [player.id, 2] },
    { ...packet, event: null },
  ])
    assert.equal(
      decodeServerMessage(encode(invalid)),
      null,
      JSON.stringify(invalid),
    );
  const countdown = createParkourEvent(
    "jump",
    [{ id: player.id, number: 1 }],
    4000,
  );
  assert.equal(
    decodeServerMessage(
      encode({
        type: "parkour",
        seq: 14,
        event: countdown,
        ranking: [player.id],
      }),
    ),
    null,
  );
});

test("parkour events reject malformed turns, attempts and unsupported courses", () => {
  const packet = { type: "parkour", seq: 14, event: parkourEvent };
  assert.deepEqual(decodeServerMessage(JSON.stringify(packet)), packet);
  const invalid = [
    { ...packet, seq: -1 },
    { ...packet, event: { ...parkourEvent, courseId: "not-a-course" } },
    { ...packet, event: { ...parkourEvent, phase: "waiting" } },
    { ...packet, event: { ...parkourEvent, activeIndex: 2 } },
    { ...packet, event: { ...parkourEvent, attempts: [] } },
    {
      ...packet,
      event: {
        ...parkourEvent,
        attempts: parkourEvent.attempts.map((attempt, index) =>
          index === 0
            ? {
                ...attempt,
                status: "finished",
                timeMs: null,
                reason: "finished",
              }
            : attempt,
        ),
      },
    },
    {
      ...packet,
      event: {
        ...parkourEvent,
        attempts: parkourEvent.attempts.map((attempt, index) =>
          index === 0 ? { ...attempt, checkpoint: 18 } : attempt,
        ),
      },
    },
    { ...packet, event: { ...parkourEvent, extra: true } },
  ];
  for (const value of invalid)
    assert.equal(
      decodeServerMessage(JSON.stringify(value)),
      null,
      JSON.stringify(value),
    );
});

test("sequence tracking admits the equal-sequence join handshake but rejects duplicate state", () => {
  const gate = new SequenceGate();
  assert.equal(gate.accept({ type: "room", seq: 4 }), true);
  assert.equal(gate.accept({ type: "welcome", seq: 4 }), true);
  assert.equal(gate.accept({ type: "room", seq: 4 }), false);
  assert.equal(gate.accept({ type: "state", seq: 5 }), true);
  assert.equal(gate.accept({ type: "state", seq: 5 }), false);
  assert.equal(gate.accept({ type: "state", seq: 4 }), false);
  assert.equal(gate.accept({ type: "room", seq: 6 }), true);
  assert.equal(gate.accept({ type: "error", error: "not_host" }), true);
});

test("interpolation renders about 100 ms behind without extrapolating", () => {
  const buffer = new StateBuffer({ delayMs: 100 });
  buffer.add({ at: 1000, x: 0, y: 10, z: 20, yaw: Math.PI * 1.75, speed: 20 });
  buffer.add({ at: 1200, x: 20, y: 30, z: 60, yaw: Math.PI * 0.25, speed: 60 });
  const sampled = buffer.sample(1250);
  assert.deepEqual(
    { x: sampled.x, y: sampled.y, z: sampled.z, speed: sampled.speed },
    { x: 15, y: 25, z: 50, speed: 50 },
  );
  assert.ok(Math.abs(sampled.yaw - Math.PI / 8) < 1e-9);
  assert.deepEqual(buffer.sample(900), {
    x: 0,
    y: 10,
    z: 20,
    yaw: Math.PI * 1.75,
    speed: 20,
  });
  assert.deepEqual(buffer.sample(1500), {
    x: 20,
    y: 30,
    z: 60,
    yaw: Math.PI * 0.25,
    speed: 60,
  });
});

test("timestamped interpolation samples expose the observation used for freshness checks", () => {
  const buffer = new StateBuffer({ delayMs: 100 });
  buffer.add({ at: 1000, x: 0, y: 0, z: 0, yaw: 0, speed: 10 });
  buffer.add({ at: 1200, x: 20, y: 0, z: 0, yaw: 0, speed: 30 });
  assert.deepEqual(buffer.sample(1250, true), {
    x: 15,
    y: 0,
    z: 0,
    yaw: 0,
    speed: 25,
    at: 1200,
  });
  assert.deepEqual(buffer.sample(1500, true), {
    x: 20,
    y: 0,
    z: 0,
    yaw: 0,
    speed: 30,
    at: 1200,
  });
  assert.deepEqual(buffer.sample(1250), {
    x: 15,
    y: 0,
    z: 0,
    yaw: 0,
    speed: 25,
  });
});

test("state buffering sorts late samples, replaces duplicate timestamps and stays bounded", () => {
  const buffer = new StateBuffer({ delayMs: 0, maxSamples: 2 });
  buffer.add({ at: 200, x: 20, y: 0, z: 0, yaw: 0, speed: 0 });
  buffer.add({ at: 100, x: 0, y: 0, z: 0, yaw: 0, speed: 0 });
  buffer.add({ at: 200, x: 99, y: 0, z: 0, yaw: 0, speed: 0 });
  assert.equal(buffer.size, 2);
  assert.equal(buffer.sample(200).x, 99);
  buffer.add({ at: 300, x: 300, y: 0, z: 0, yaw: 0, speed: 0 });
  assert.equal(buffer.size, 2);
  assert.equal(buffer.sample(200).x, 99);
  assert.equal(buffer.sample(250).x, 199.5);
  buffer.clear();
  assert.equal(buffer.size, 0);
  assert.equal(buffer.sample(250), null);
});
