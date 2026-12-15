import test from "node:test";
import assert from "node:assert/strict";
import { createParkourEvent } from "../src/game/parkour.js";
import { OnlineTransport } from "../src/online.js";

const CODE = "ABC234";
const PLAYER_ID = "11111111-1111-4111-8111-111111111111";
const room = {
  code: CODE,
  hostId: PLAYER_ID,
  status: "lobby",
  raceId: null,
  laps: null,
  players: [
    {
      id: PLAYER_ID,
      username: "Driver",
      number: 1,
      slot: 0,
      carId: "sp320",
      ready: false,
      result: null,
      lastState: null,
      roamPose: null,
      connected: true,
    },
  ],
  sequence: 1,
  createdAt: 1000,
  updatedAt: 2000,
  startedAt: null,
  startAt: null,
  seed: null,
  expiresAt: 2000000,
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fixture({ fetchHandler, failSend = false, now = Date.now } = {}) {
  const requests = [];
  const sockets = [];
  const timers = new Map();
  let timerId = 0;
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(...args) {
      this.args = args;
      this.url = args[0];
      this.readyState = FakeWebSocket.CONNECTING;
      this.sent = [];
      this.closeCalls = [];
      sockets.push(this);
    }
    send(data) {
      if (failSend) throw new Error("socket write failed");
      this.sent.push(data);
    }
    close(code, reason) {
      this.closeCalls.push([code, reason]);
      this.readyState = FakeWebSocket.CLOSED;
    }
    serverOpen() {
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.({});
    }
    serverMessage(data) {
      this.onmessage?.({ data });
    }
    serverClose(code = 1006, reason = "") {
      this.readyState = FakeWebSocket.CLOSED;
      this.onclose?.({ code, reason });
    }
    serverError() {
      this.onerror?.({});
    }
  }
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    if (fetchHandler) return fetchHandler(url, init);
    if (init.method === "POST") return jsonResponse({ code: CODE }, 201);
    return jsonResponse({ room: structuredClone(room) });
  };
  const transport = new OnlineTransport({
    origin: "https://game.test",
    fetchImpl,
    WebSocketImpl: FakeWebSocket,
    now,
    schedule(fn, delay) {
      const id = ++timerId;
      timers.set(id, { fn, delay });
      return id;
    },
    cancelSchedule(id) {
      timers.delete(id);
    },
  });
  return { transport, requests, sockets, timers };
}

function welcome(socket, sequence = 1, serverNow = 1000) {
  socket.serverMessage(
    JSON.stringify({
      type: "welcome",
      seq: sequence,
      playerId: PLAYER_ID,
      serverNow,
      room: { ...room, sequence },
    }),
  );
}

test("creation posts same-origin with cookie credentials and opens the room socket", async () => {
  const f = fixture();
  const events = [];
  f.transport.subscribe((event) => events.push(event));
  assert.deepEqual(await f.transport.create(), { ok: true, code: CODE });
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, "https://game.test/api/rooms");
  assert.equal(f.requests[0].init.method, "POST");
  assert.equal(f.requests[0].init.credentials, "same-origin");
  assert.deepEqual(f.requests[0].init.headers, { accept: "application/json" });
  assert.equal(f.requests[0].init.body, undefined);
  assert.equal(f.sockets.length, 1);
  assert.deepEqual(f.sockets[0].args, [
    `wss://game.test/api/rooms/${CODE}/live`,
  ]);
  assert.equal(f.transport.code, CODE);
  assert.equal(f.transport.status, "connecting");
  f.sockets[0].serverOpen();
  assert.equal(f.transport.connected, true);
  assert.deepEqual(
    f.sockets[0].sent.map((data) => JSON.parse(data)),
    [{ type: "capabilities", features: ["parkour"] }],
  );
  assert.deepEqual(
    events.map((event) => event.type),
    ["status", "status"],
  );
  assert.deepEqual(
    events.map((event) => event.status),
    ["connecting", "open"],
  );
});

test("joining normalizes the code and authenticates the snapshot before WebSocket upgrade", async () => {
  const f = fixture();
  assert.deepEqual(await f.transport.join(" abc234 "), {
    ok: true,
    code: CODE,
    room,
  });
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, `https://game.test/api/rooms/${CODE}`);
  assert.equal(f.requests[0].init.method, "GET");
  assert.equal(f.requests[0].init.credentials, "same-origin");
  assert.deepEqual(f.requests[0].init.headers, { accept: "application/json" });
  assert.deepEqual(f.sockets[0].args, [
    `wss://game.test/api/rooms/${CODE}/live`,
  ]);
  assert.equal(f.transport.room.code, CODE);
});

test("invalid codes and failed or mismatched snapshots never open a socket", async () => {
  const invalid = fixture();
  assert.deepEqual(await invalid.transport.join("ABC!23"), {
    ok: false,
    error: "invalid_room",
  });
  assert.equal(invalid.requests.length, 0);
  assert.equal(invalid.sockets.length, 0);

  const denied = fixture({
    fetchHandler: async () => jsonResponse({ error: "login_required" }, 401),
  });
  const errors = [];
  denied.transport.subscribe((event) => {
    if (event.type === "error") errors.push(event);
  });
  assert.deepEqual(await denied.transport.join(CODE), {
    ok: false,
    error: "login_required",
  });
  assert.equal(denied.sockets.length, 0);
  assert.equal(denied.transport.status, "closed");
  assert.deepEqual(errors, [{ type: "error", error: "login_required" }]);

  const mismatch = fixture({
    fetchHandler: async () =>
      jsonResponse({ room: { ...room, code: "ZZZ222" } }),
  });
  assert.deepEqual(await mismatch.transport.join(CODE), {
    ok: false,
    error: "invalid_response",
  });
  assert.equal(mismatch.sockets.length, 0);

  const malformed = fixture({
    fetchHandler: async () => jsonResponse({ room: { ...room, sequence: -1 } }),
  });
  assert.deepEqual(await malformed.transport.join(CODE), {
    ok: false,
    error: "invalid_response",
  });
  assert.equal(malformed.sockets.length, 0);
});

test("concurrent joins share one snapshot request and one socket", async () => {
  const f = fixture();
  const results = await Promise.all([
    f.transport.join(CODE),
    f.transport.join(CODE),
  ]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(f.requests.length, 1);
  assert.equal(f.sockets.length, 1);
});

test("subscriptions receive server packets and local commands use exact wire shapes", async () => {
  const f = fixture();
  const events = [];
  f.transport.subscribe((event) => events.push(event));
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket);
  const parkourEvent = createParkourEvent(
    "jump",
    [{ id: PLAYER_ID, number: 1 }],
    2000,
  );
  socket.serverMessage(
    JSON.stringify({ type: "parkour", seq: 2, event: parkourEvent }),
  );
  socket.serverMessage(
    JSON.stringify({ type: "parkour", seq: 3, event: null }),
  );
  assert.equal(f.transport.playerId, PLAYER_ID);
  assert.equal(f.transport.setReady(true), true);
  assert.equal(f.transport.setCar("s13"), true);
  for (const method of [
    "begin",
    "race",
    "returnToRoam",
    "leave",
    "parkour",
    "parkourCheckpoint",
    "parkourForfeit",
    "parkourReturnToRoam",
  ]) {
    assert.equal(
      typeof f.transport[method],
      "function",
      `${method} must be available`,
    );
  }
  assert.equal(f.transport.begin(), true);
  assert.equal(f.transport.race("midtown"), true);
  assert.equal(
    f.transport.sendState({ x: 1, y: 2, z: 3, yaw: 4, speed: 5 }),
    true,
  );
  assert.equal(
    f.transport.finish({ timeMs: 65000, position: 1, bestLapMs: 62000 }),
    true,
  );
  assert.equal(f.transport.returnToRoam(), true);
  assert.equal(f.transport.parkour("jump"), true);
  assert.equal(f.transport.parkourCheckpoint(3), true);
  assert.equal(f.transport.parkourForfeit(), true);
  assert.equal(f.transport.parkourReturnToRoam(), true);
  assert.equal(f.transport.leave(), true);
  assert.deepEqual(
    socket.sent.map((data) => JSON.parse(data)),
    [
      { type: "capabilities", features: ["parkour"] },
      { type: "ready", ready: true },
      { type: "car", carId: "s13" },
      { type: "begin" },
      { type: "race", raceId: "midtown" },
      { type: "state", x: 1, y: 2, z: 3, yaw: 4, speed: 5 },
      { type: "finish", timeMs: 65000, position: 1, bestLapMs: 62000 },
      { type: "return" },
      { type: "parkour", courseId: "jump" },
      { type: "parkourCheckpoint", index: 3 },
      { type: "parkourForfeit" },
      { type: "parkourReturn" },
      { type: "leave" },
    ],
  );
  const sent = socket.sent.length;
  assert.equal(f.transport.setReady("yes"), false);
  assert.equal(f.transport.setCar("bogus"), false);
  assert.equal(
    f.transport.sendState({ x: 5000, y: 0, z: 0, yaw: 0, speed: 0 }),
    false,
  );
  assert.equal(
    f.transport.sendState({
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      speed: 0,
      playerId: "spoofed",
    }),
    false,
  );
  assert.equal(
    f.transport.finish({ timeMs: 1, position: 0, bestLapMs: 1 }),
    false,
  );
  assert.equal(f.transport.parkour("bogus"), false);
  assert.equal(f.transport.parkourCheckpoint(-1), false);
  assert.equal(f.transport.parkourCheckpoint(32), false);
  assert.equal(socket.sent.length, sent);
  assert.deepEqual(
    events
      .filter((event) => event.type === "welcome")
      .map((event) => event.playerId),
    [PLAYER_ID],
  );
  assert.deepEqual(
    events
      .filter((event) => event.type === "parkour")
      .map((event) => event.event),
    [parkourEvent, null],
  );
});

test("race packets update transport state and expose interpolated remote samples", async () => {
  const f = fixture();
  const events = [];
  const unsubscribe = f.transport.subscribe((event) => events.push(event));
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket);
  const startRoom = {
    ...room,
    status: "racing",
    raceId: "midtown",
    laps: 3,
    sequence: 2,
    startedAt: 2000,
    startAt: 5000,
    seed: 42,
  };
  socket.serverMessage(
    JSON.stringify({
      type: "start",
      seq: 2,
      room: startRoom,
      startAt: 5000,
      serverNow: 2000,
    }),
  );
  socket.serverMessage(
    JSON.stringify({
      type: "state",
      seq: 3,
      playerId: PLAYER_ID,
      at: 1000,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      speed: 10,
    }),
  );
  socket.serverMessage(
    JSON.stringify({
      type: "state",
      seq: 4,
      playerId: PLAYER_ID,
      at: 1200,
      x: 20,
      y: 0,
      z: 0,
      yaw: 0,
      speed: 30,
    }),
  );
  assert.deepEqual(f.transport.sample(PLAYER_ID, 1250), {
    x: 15,
    y: 0,
    z: 0,
    yaw: 0,
    speed: 25,
  });
  const result = { timeMs: 195000, position: 1, bestLapMs: 62000 };
  socket.serverMessage(
    JSON.stringify({ type: "finish", seq: 5, playerId: PLAYER_ID, result }),
  );
  const { connected, ...rawPlayer } = room.players[0];
  const resultsRoom = {
    ...startRoom,
    status: "results",
    sequence: 6,
    players: [{ ...room.players[0], result }],
  };
  socket.serverMessage(
    JSON.stringify({
      type: "results",
      seq: 6,
      rows: [{ ...rawPlayer, result }],
      room: resultsRoom,
    }),
  );
  socket.serverMessage(
    JSON.stringify({
      type: "playerLeft",
      seq: 7,
      playerId: PLAYER_ID,
      hostId: PLAYER_ID,
      room: { ...startRoom, sequence: 7 },
    }),
  );
  socket.serverMessage(JSON.stringify({ type: "error", error: "not_host" }));
  assert.deepEqual(
    events
      .filter((event) => !["status"].includes(event.type))
      .map((event) => event.type),
    [
      "welcome",
      "start",
      "state",
      "state",
      "finish",
      "results",
      "playerLeft",
      "error",
    ],
  );
  assert.equal(f.transport.room.status, "racing");
  assert.equal(f.transport.sample(PLAYER_ID, 1250), null);
  unsubscribe();
  socket.serverMessage(JSON.stringify({ type: "error", error: "not_host" }));
  assert.equal(events.filter((event) => event.type === "error").length, 1);
});

test("a reconnect welcome clears stale samples from the previous socket", async () => {
  const f = fixture();
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket);
  const roamRoom = { ...room, status: "roam", sequence: 2 };
  socket.serverMessage(
    JSON.stringify({ type: "room", seq: 2, room: roamRoom }),
  );
  socket.serverMessage(
    JSON.stringify({
      type: "state",
      seq: 3,
      playerId: PLAYER_ID,
      at: 1000,
      x: 25,
      y: 0,
      z: 0,
      yaw: 0,
      speed: 10,
    }),
  );
  assert.equal(f.transport.sample(PLAYER_ID, 1100).x, 25);
  f.sockets[0].serverClose(1006);
  const retry = [...f.timers.values()][0];
  f.timers.clear();
  await retry.fn();
  const reconnect = f.sockets.at(-1);
  reconnect.serverOpen();
  reconnect.serverMessage(
    JSON.stringify({
      type: "welcome",
      seq: 4,
      playerId: PLAYER_ID,
      serverNow: 4000,
      room: { ...roamRoom, sequence: 4 },
    }),
  );
  assert.equal(f.transport.sample(PLAYER_ID, 1100), null);
  f.transport.dispose();
});

test("a racing reconnect welcome recalibrates the device clock before countdown", async () => {
  const f = fixture({ now: () => 100000 });
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  const racingRoom = {
    ...room,
    status: "racing",
    raceId: "midtown",
    laps: 3,
    sequence: 2,
    startedAt: 2000,
    startAt: 5000,
    seed: 42,
  };
  socket.serverMessage(
    JSON.stringify({
      type: "welcome",
      seq: 2,
      playerId: PLAYER_ID,
      room: racingRoom,
      serverNow: 2000,
    }),
  );
  assert.equal(f.transport.serverNow(), 2000);
  f.transport.dispose();
});

test("welcome calibrates the server clock at the request and pong midpoint", async () => {
  let now = 100000;
  const f = fixture({ now: () => now });
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  now = 100100;
  socket.serverOpen();
  now = 100200;
  welcome(socket, 1, 201000);
  assert.equal(f.transport.serverNow(), 201100);
  f.transport.dispose();
});

test("race start calibrates the server clock from the race request and start midpoint", async () => {
  let now = 100000;
  const f = fixture({ now: () => now });
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket);
  now = 100100;
  assert.equal(f.transport.race("midtown"), true);
  now = 100300;
  const startRoom = {
    ...room,
    status: "racing",
    raceId: "midtown",
    laps: 3,
    sequence: 2,
    startedAt: 101200,
    startAt: 104200,
    seed: 42,
  };
  socket.serverMessage(
    JSON.stringify({
      type: "start",
      seq: 2,
      room: startRoom,
      startAt: 104200,
      serverNow: 101200,
    }),
  );
  assert.equal(f.transport.serverNow(), 101300);
  f.transport.dispose();
});

test("clock calibration ignores a pong received before its request", async () => {
  let now = 1000;
  const f = fixture({ now: () => now });
  await f.transport.join(CODE);
  now = 900;
  f.sockets[0].serverOpen();
  welcome(f.sockets[0], 1, 5000);
  assert.equal(f.transport.serverNow(), 900);
  f.transport.dispose();
});

test("clock calibration bounds extreme device clock skew", async () => {
  const f = fixture({ now: () => 1000 });
  await f.transport.join(CODE);
  f.sockets[0].serverOpen();
  welcome(f.sockets[0], 1, 86405000);
  assert.equal(f.transport.serverNow(), 86401000);
  f.transport.dispose();
});

test("server start time corrects interpolation for device clock skew", async () => {
  let now = 1000;
  const f = fixture({ now: () => now });
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket);
  const startRoom = {
    ...room,
    status: "racing",
    raceId: "midtown",
    laps: 3,
    sequence: 2,
    startedAt: 2000,
    startAt: 5000,
    seed: 42,
  };
  socket.serverMessage(
    JSON.stringify({
      type: "start",
      seq: 2,
      room: startRoom,
      startAt: 5000,
      serverNow: 2000,
    }),
  );
  socket.serverMessage(
    JSON.stringify({
      type: "state",
      seq: 3,
      playerId: PLAYER_ID,
      at: 2100,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      speed: 10,
    }),
  );
  socket.serverMessage(
    JSON.stringify({
      type: "state",
      seq: 4,
      playerId: PLAYER_ID,
      at: 2300,
      x: 20,
      y: 0,
      z: 0,
      yaw: 0,
      speed: 30,
    }),
  );
  now = 1300;
  assert.equal(f.transport.serverNow(), 2300);
  assert.deepEqual(f.transport.sample(PLAYER_ID), {
    x: 10,
    y: 0,
    z: 0,
    yaw: 0,
    speed: 20,
  });
  f.transport.dispose();
});

test("phase changes clear interpolation samples instead of leaking city or race poses", async () => {
  const f = fixture();
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket);
  const state = (seq, at, x) =>
    socket.serverMessage(
      JSON.stringify({
        type: "state",
        seq,
        playerId: PLAYER_ID,
        at,
        x,
        y: 0,
        z: 0,
        yaw: 0,
        speed: 10,
      }),
    );
  state(2, 1000, 10);
  const roamRoom = { ...room, status: "roam", sequence: 3 };
  socket.serverMessage(
    JSON.stringify({ type: "room", seq: 3, room: roamRoom }),
  );
  assert.equal(f.transport.sample(PLAYER_ID, 1100), null);
  state(4, 2000, 20);
  const racingRoom = {
    ...room,
    status: "racing",
    raceId: "midtown",
    laps: 3,
    sequence: 5,
    startAt: 5000,
    startedAt: 2000,
  };
  socket.serverMessage(
    JSON.stringify({
      type: "start",
      seq: 5,
      room: racingRoom,
      startAt: 5000,
      serverNow: 2000,
    }),
  );
  assert.equal(f.transport.sample(PLAYER_ID, 2100), null);
  state(6, 3000, 30);
  assert.equal(f.transport.sample(PLAYER_ID, 3100).x, 30);
  const result = { timeMs: 195000, position: 1, bestLapMs: 62000 };
  const { connected, ...row } = room.players[0];
  const resultsRoom = {
    ...racingRoom,
    status: "results",
    sequence: 7,
    players: [{ ...room.players[0], result }],
  };
  socket.serverMessage(
    JSON.stringify({
      type: "results",
      seq: 7,
      rows: [{ ...row, result }],
      room: resultsRoom,
    }),
  );
  socket.serverMessage(
    JSON.stringify({
      type: "room",
      seq: 8,
      room: { ...room, status: "roam", sequence: 8 },
    }),
  );
  assert.equal(f.transport.sample(PLAYER_ID, 3100), null);
  f.transport.dispose();
});

test("parkour start and clear discard samples from the previous activity", async () => {
  const f = fixture();
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket);
  const state = (seq, at, x) =>
    socket.serverMessage(
      JSON.stringify({
        type: "state",
        seq,
        playerId: PLAYER_ID,
        at,
        x,
        y: 0,
        z: 0,
        yaw: 0,
        speed: 10,
      }),
    );
  state(2, 1000, 10);
  assert.equal(f.transport.sample(PLAYER_ID, 1100).x, 10);
  const event = createParkourEvent(
    "jump",
    [{ id: PLAYER_ID, number: 1 }],
    2000,
  );
  socket.serverMessage(JSON.stringify({ type: "parkour", seq: 3, event }));
  assert.equal(f.transport.sample(PLAYER_ID, 1100), null);
  state(4, 4000, 40);
  assert.equal(f.transport.sample(PLAYER_ID, 4100).x, 40);
  socket.serverMessage(JSON.stringify({ type: "parkour", seq: 5, event }));
  assert.equal(f.transport.sample(PLAYER_ID, 4100).x, 40);
  socket.serverMessage(
    JSON.stringify({ type: "parkour", seq: 6, event: null }),
  );
  assert.equal(f.transport.sample(PLAYER_ID, 4100), null);
  f.transport.dispose();
});

test("stale and duplicate state cannot rewind the room or interpolation buffer", async () => {
  const f = fixture();
  const events = [];
  f.transport.subscribe((event) => events.push(event));
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket, 1);
  const state = (seq, at, x) =>
    JSON.stringify({
      type: "state",
      seq,
      playerId: PLAYER_ID,
      at,
      x,
      y: 0,
      z: 0,
      yaw: 0,
      speed: 10,
    });
  socket.serverMessage(state(3, 300, 30));
  socket.serverMessage(state(2, 200, 20));
  socket.serverMessage(state(3, 300, 99));
  socket.serverMessage(
    JSON.stringify({ type: "room", seq: 4, room: { ...room, sequence: 4 } }),
  );
  assert.deepEqual(
    events
      .filter((event) => ["welcome", "state", "room"].includes(event.type))
      .map((event) => event.type),
    ["welcome", "state", "room"],
  );
  assert.equal(f.transport.sample(PLAYER_ID, 400).x, 30);
  assert.equal(f.transport.room.sequence, 4);
});

test("malformed, oversized and binary incoming messages close without reconnecting", async () => {
  for (const data of ["{", "x".repeat(17000), new ArrayBuffer(8)]) {
    const f = fixture();
    const events = [];
    f.transport.subscribe((event) => events.push(event));
    await f.transport.join(CODE);
    const socket = f.sockets[0];
    socket.serverOpen();
    welcome(socket);
    socket.serverMessage(data);
    assert.deepEqual(socket.closeCalls, [[1008, "invalid_message"]]);
    assert.equal(f.transport.connected, false);
    assert.equal(f.transport.status, "closed");
    assert.equal(f.timers.size, 0);
    assert.deepEqual(
      events.filter((event) => event.type === "error"),
      [{ type: "error", error: "protocol_error" }],
    );
    socket.serverClose(1006);
    assert.equal(f.timers.size, 0);
    f.transport.dispose();
  }
});

test("policy close 1008 emits a terminal transport error without reconnecting", async () => {
  const f = fixture();
  const events = [];
  f.transport.subscribe((event) => events.push(event));
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket);
  socket.serverClose(1008, "invalid_state");
  assert.equal(f.transport.connected, false);
  assert.equal(f.transport.status, "error");
  assert.equal(f.timers.size, 0);
  assert.deepEqual(events.filter((event) => event.type === "status").at(-1), {
    type: "status",
    status: "error",
    code: 1008,
    reason: "invalid_state",
    terminal: true,
  });
  assert.deepEqual(
    events.filter((event) => event.type === "error"),
    [
      {
        type: "error",
        error: "protocol_error",
        code: 1008,
        reason: "invalid_state",
      },
    ],
  );
  f.transport.dispose();
});

test("normal close 1000 remains a clean intentional close", async () => {
  const f = fixture();
  const events = [];
  f.transport.subscribe((event) => events.push(event));
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket);
  socket.serverClose(1000, "done");
  assert.equal(f.transport.status, "closed");
  assert.equal(f.timers.size, 0);
  assert.deepEqual(events.filter((event) => event.type === "status").at(-1), {
    type: "status",
    status: "closed",
    code: 1000,
    reason: "done",
  });
  assert.deepEqual(
    events.filter((event) => event.type === "error"),
    [],
  );
  f.transport.dispose();
});

test("unexpected network close reports the failure and still reconnects", async () => {
  const f = fixture();
  const events = [];
  f.transport.subscribe((event) => events.push(event));
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket);
  socket.serverClose(1006, "lost");
  assert.equal(f.transport.status, "reconnecting");
  assert.equal(f.timers.size, 1);
  assert.deepEqual(
    events.filter((event) => event.type === "error"),
    [
      {
        type: "error",
        error: "socket_error",
        code: 1006,
        reason: "lost",
      },
    ],
  );
  f.transport.dispose();
});

test("close and error reconnect once while concurrent joins reuse the reconnect socket", async () => {
  const f = fixture();
  await f.transport.join(CODE);
  f.sockets[0].serverOpen();
  f.sockets[0].serverError();
  assert.deepEqual(f.sockets[0].closeCalls, [[undefined, undefined]]);
  assert.equal(f.transport.status, "reconnecting");
  assert.equal(f.timers.size, 1);
  const results = await Promise.all([
    f.transport.join(CODE),
    f.transport.join(CODE),
  ]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(f.requests.length, 2);
  assert.equal(f.sockets.length, 2);
  assert.equal(f.timers.size, 0);
  f.sockets[0].serverClose(1006);
  assert.equal(f.timers.size, 0);
  f.sockets[1].serverOpen();
  f.sockets[1].serverClose(1006);
  assert.equal(f.timers.size, 1);
  const retry = [...f.timers.values()][0];
  f.timers.clear();
  await retry.fn();
  assert.equal(f.requests.length, 3);
  assert.equal(f.sockets.length, 3);
  f.transport.dispose();
});

test("dispose closes the active socket, clears samples and cancels pending reconnects", async () => {
  const f = fixture();
  const events = [];
  f.transport.subscribe((event) => events.push(event));
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket);
  socket.serverMessage(
    JSON.stringify({
      type: "state",
      seq: 2,
      playerId: PLAYER_ID,
      at: 1000,
      x: 1,
      y: 2,
      z: 3,
      yaw: 0,
      speed: 4,
    }),
  );
  assert.notEqual(f.transport.sample(PLAYER_ID, 1100), null);
  f.transport.dispose();
  assert.deepEqual(socket.closeCalls, [[1000, "disposed"]]);
  assert.equal(f.transport.status, "disposed");
  assert.equal(f.transport.connected, false);
  assert.equal(f.transport.sample(PLAYER_ID, 1100), null);
  assert.equal(f.transport.setReady(true), false);
  const eventCount = events.length;
  socket.serverMessage(JSON.stringify({ type: "error", error: "not_host" }));
  assert.equal(events.length, eventCount);
  assert.equal(f.timers.size, 0);
});

test("dispose during a snapshot prevents a late WebSocket from being created", async () => {
  let resolveFetch;
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const f = fixture({
    fetchHandler: () => {
      markStarted();
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    },
  });
  const pending = f.transport.join(CODE);
  await started;
  f.transport.dispose();
  resolveFetch(jsonResponse({ room }));
  assert.deepEqual(await pending, { ok: false, error: "disposed" });
  assert.equal(f.sockets.length, 0);
  assert.equal(f.timers.size, 0);
});

test("a reentrant join from the connecting notification cannot duplicate the socket", async () => {
  const f = fixture();
  let requested = false;
  let nested;
  f.transport.subscribe((event) => {
    if (
      event.type === "status" &&
      event.status === "connecting" &&
      !requested
    ) {
      requested = true;
      nested = f.transport.join(CODE);
    }
  });
  const first = await f.transport.join(CODE);
  assert.deepEqual(await nested, first);
  assert.equal(f.requests.length, 1);
  assert.equal(f.sockets.length, 1);
  f.transport.dispose();
});

test("state from a player outside the bounded room is a protocol error", async () => {
  const f = fixture();
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket);
  socket.serverMessage(
    JSON.stringify({
      type: "state",
      seq: 2,
      playerId: "22222222-2222-4222-8222-222222222222",
      at: 1000,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      speed: 0,
    }),
  );
  assert.deepEqual(socket.closeCalls, [[1008, "invalid_message"]]);
  assert.equal(
    f.transport.sample("22222222-2222-4222-8222-222222222222", 1100),
    null,
  );
  assert.equal(f.timers.size, 0);
});

test("a failed socket write closes the stale socket and schedules one reconnect", async () => {
  const f = fixture({ failSend: true });
  await f.transport.join(CODE);
  const socket = f.sockets[0];
  socket.serverOpen();
  welcome(socket);
  assert.equal(f.transport.setReady(true), false);
  assert.deepEqual(socket.closeCalls, [[undefined, undefined]]);
  assert.equal(f.transport.connected, false);
  assert.equal(f.transport.status, "reconnecting");
  assert.equal(f.timers.size, 1);
  f.transport.dispose();
  assert.equal(f.timers.size, 0);
});
