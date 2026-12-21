// Browser-side wire contract for APEX Tower online rooms. This module deliberately
// has no Worker or career dependencies: the server derives identity from the
// session cookie, and every network value is checked before it reaches a caller.

import { getParkourCourse, rankParkourAttempts } from "./game/parkour.js";

export const ROOM_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{6}$/;
export const MAX_CLIENT_MESSAGE_BYTES = 64 * 1024;
export const MAX_SERVER_MESSAGE_BYTES = 64 * 1024;

const CAR_IDS = new Set([
  "sp320",
  "s13",
  "sp340",
  "a45",
  "sp440",
  "nightfall",
  "s43",
  "sakura",
  "venom",
  "rs3",
  "gtm",
  "gt63",
  "modele",
  "voltx",
  "roma",
  "rosso",
  "aero",
  "apexr",
  "velocita",
  "eclipsegt",
  "nightdrive",
  "royalawd",
  "monarchx",
]);
// The browser cannot import Worker-only modules. This bounded, read-only wire
// copy is checked against the authoritative server catalogue by the parity test.
export const RACE_LAPS = Object.freeze([
  Object.freeze({ id: "dockside", laps: 1 }),
  Object.freeze({ id: "sunset", laps: 1 }),
  Object.freeze({ id: "downtown", laps: 2 }),
  Object.freeze({ id: "neon", laps: 1 }),
  Object.freeze({ id: "harbor", laps: 2 }),
  Object.freeze({ id: "industrial", laps: 2 }),
  Object.freeze({ id: "coast", laps: 1 }),
  Object.freeze({ id: "zenith", laps: 1 }),
  Object.freeze({ id: "midtown", laps: 3 }),
  Object.freeze({ id: "ring", laps: 1 }),
  Object.freeze({ id: "king", laps: 2 }),
  Object.freeze({ id: "legend", laps: 2 }),
]);
const RACE_LAPS_BY_ID = new Map(RACE_LAPS.map(({ id, laps }) => [id, laps]));
const encoder = new TextEncoder();
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const exactKeys = (value, keys) =>
  record(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => hasOwn(value, key));
const finite = (value, min, max) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= min &&
  value <= max;
const integer = (value, min, max) =>
  Number.isSafeInteger(value) && value >= min && value <= max;
const identifier = (value, max = 128) =>
  typeof value === "string" && value.length > 0 && value.length <= max;
const nullableTime = (value) =>
  value === null || integer(value, 0, Number.MAX_SAFE_INTEGER);
// The fastest stock car tops out around 400 km/h and boost adds a little on
// top. The old 200 km/h bound made every state packet above it fail encoding
// silently, freezing that driver's ghost and checkpoint validation. Keep the
// bound generous enough for the whole attainable speed range.
const motion = (value) =>
  finite(value.x, -2000, 2000) &&
  finite(value.y, -100, 500) &&
  finite(value.z, -2000, 2000) &&
  finite(value.yaw, -1e6, 1e6) &&
  finite(value.speed, 0, 500);
const motionKeys = ["x", "y", "z", "yaw", "speed"];
const progressKeys = ["lap", "gateIdx"];
const validProgress = (value) =>
  integer(value.lap, 1, 3) && integer(value.gateIdx, 0, 31);
const optionalProgressKeys = (value, keys) =>
  exactKeys(value, keys) ||
  (exactKeys(value, [...keys, ...progressKeys]) && validProgress(value));

function validResult(value) {
  return (
    exactKeys(value, ["timeMs", "position", "bestLapMs"]) &&
    integer(value.timeMs, 0, 86400000) &&
    integer(value.position, 1, 4) &&
    integer(value.bestLapMs, 0, 86400000)
  );
}

function validLastState(value) {
  return (
    value === null ||
    (optionalProgressKeys(value, ["at", ...motionKeys]) &&
      integer(value.at, 0, Number.MAX_SAFE_INTEGER) &&
      motion(value))
  );
}

function validParkourEvent(value) {
  if (
    !exactKeys(value, [
      "courseId",
      "unlimited",
      "phase",
      "activeIndex",
      "countdownEndsAt",
      "turnStartedAt",
      "deadlineAt",
      "nextTurnAt",
      "attempts",
    ])
  )
    return false;
  const course = getParkourCourse(value.courseId);
  if (
    !course ||
    typeof value.unlimited !== "boolean" ||
    !["countdown", "running", "intermission", "results"].includes(
      value.phase,
    ) ||
    !integer(value.activeIndex, 0, 4) ||
    !integer(value.countdownEndsAt, 0, Number.MAX_SAFE_INTEGER) ||
    !nullableTime(value.turnStartedAt) ||
    !nullableTime(value.deadlineAt) ||
    !nullableTime(value.nextTurnAt) ||
    !Array.isArray(value.attempts) ||
    value.attempts.length < 1 ||
    value.attempts.length > 4
  )
    return false;
  const ids = new Set();
  const numbers = new Set();
  for (const attempt of value.attempts) {
    if (
      !exactKeys(attempt, [
        "playerId",
        "number",
        "status",
        "checkpoint",
        "timeMs",
        "reason",
      ]) ||
      !identifier(attempt.playerId) ||
      !integer(attempt.number, 1, 4) ||
      !["pending", "running", "finished", "dnf"].includes(attempt.status) ||
      !integer(attempt.checkpoint, 0, course.gates.length) ||
      !nullableTime(attempt.timeMs) ||
      !(
        attempt.reason === null ||
        ["finished", "timeout", "forfeit", "disconnect", "reset"].includes(
          attempt.reason,
        )
      )
    )
      return false;
    if (attempt.status === "finished") {
      if (
        attempt.timeMs === null ||
        (!value.unlimited && attempt.timeMs > course.limitMs) ||
        attempt.reason !== "finished" ||
        attempt.checkpoint !== course.gates.length
      )
        return false;
    } else if (attempt.status === "dnf") {
      if (
        attempt.timeMs !== null ||
        !["timeout", "forfeit", "disconnect", "reset"].includes(
          attempt.reason,
        ) ||
        attempt.checkpoint >= course.gates.length
      )
        return false;
    } else {
      if (
        attempt.timeMs !== null ||
        attempt.reason !== null ||
        (attempt.status === "pending"
          ? attempt.checkpoint !== 0
          : attempt.checkpoint >= course.gates.length)
      )
        return false;
    }
    if (ids.has(attempt.playerId) || numbers.has(attempt.number)) return false;
    ids.add(attempt.playerId);
    numbers.add(attempt.number);
  }
  if (
    value.attempts.some(
      (attempt, index) =>
        index > 0 && attempt.number <= value.attempts[index - 1].number,
    )
  )
    return false;
  const terminal = (attempt) =>
    attempt.status === "finished" || attempt.status === "dnf";
  if (value.phase === "results") {
    return (
      value.activeIndex === value.attempts.length &&
      value.nextTurnAt === null &&
      value.attempts.every(terminal) &&
      value.turnStartedAt !== null &&
      (value.unlimited ? value.deadlineAt === null :
        value.deadlineAt === value.turnStartedAt + course.limitMs)
    );
  }
  if (value.activeIndex >= value.attempts.length) return false;
  if (
    !value.attempts.slice(0, value.activeIndex).every(terminal) ||
    !value.attempts
      .slice(value.activeIndex + 1)
      .every(
        (attempt) => attempt.status === "pending" || attempt.status === "dnf",
      )
  )
    return false;
  const active = value.attempts[value.activeIndex];
  if (value.phase === "countdown") {
    return (
      active.status === "pending" &&
      value.turnStartedAt === null &&
      value.deadlineAt === null &&
      value.nextTurnAt === null
    );
  }
  if (
    value.turnStartedAt === null ||
    (value.unlimited
      ? value.deadlineAt !== null
      : value.deadlineAt !== value.turnStartedAt + course.limitMs)
  )
    return false;
  if (value.phase === "running") {
    return (
      active.status === "running" &&
      value.countdownEndsAt === value.turnStartedAt &&
      value.nextTurnAt === null
    );
  }
  return terminal(active) && value.nextTurnAt !== null;
}

function validParkourPacket(value) {
  if (
    !integer(value.seq, 0, Number.MAX_SAFE_INTEGER) ||
    !hasOwn(value, "event")
  )
    return false;
  if (value.event === null) return exactKeys(value, ["type", "seq", "event"]);
  if (!validParkourEvent(value.event)) return false;
  if (value.event.phase !== "results")
    return exactKeys(value, ["type", "seq", "event"]);
  if (
    !exactKeys(value, ["type", "seq", "event", "ranking"]) ||
    !Array.isArray(value.ranking)
  )
    return false;
  const expected = rankParkourAttempts(value.event).map(
    (attempt) => attempt.playerId,
  );
  return (
    value.ranking.length === expected.length &&
    value.ranking.every((id, index) => id === expected[index])
  );
}

function validPlayer(value, requiresResult = false, snapshot = false) {
  const keys = [
    "id",
    "username",
    "number",
    "slot",
    "carId",
    "ready",
    "result",
    "lastState",
    "roamPose",
  ];
  if (snapshot) keys.push("connected");
  if (!exactKeys(value, keys)) return false;
  return (
    identifier(value.id) &&
    typeof value.username === "string" &&
    value.username.length > 0 &&
    value.username.length <= 32 &&
    integer(value.number, 1, 4) &&
    integer(value.slot, 0, 3) &&
    CAR_IDS.has(value.carId) &&
    typeof value.ready === "boolean" &&
    (requiresResult
      ? validResult(value.result)
      : validResult(value.result) || value.result === null) &&
    validLastState(value.lastState) &&
    validLastState(value.roamPose) &&
    (!snapshot || typeof value.connected === "boolean")
  );
}

function validRoom(value) {
  if (
    !exactKeys(value, [
      "code",
      "hostId",
      "status",
      "raceId",
      "laps",
      "players",
      "sequence",
      "createdAt",
      "updatedAt",
      "startedAt",
      "startAt",
      "seed",
      "expiresAt",
    ])
  )
    return false;
  if (
    !ROOM_CODE_PATTERN.test(value.code) ||
    !(value.hostId === null || identifier(value.hostId)) ||
    !["lobby", "roam", "racing", "results", "closed"].includes(value.status) ||
    !Array.isArray(value.players) ||
    value.players.length > 4 ||
    !value.players.every((player) =>
      validPlayer(player, value.status === "results", true),
    ) ||
    !integer(value.sequence, 0, Number.MAX_SAFE_INTEGER) ||
    !nullableTime(value.createdAt) ||
    !nullableTime(value.updatedAt) ||
    !nullableTime(value.startedAt) ||
    !nullableTime(value.startAt) ||
    !(value.seed === null || integer(value.seed, 0, 0xffffffff)) ||
    !nullableTime(value.expiresAt)
  )
    return false;
  const racing = value.status === "racing" || value.status === "results";
  if (
    racing
      ? !RACE_LAPS_BY_ID.has(value.raceId) ||
        value.laps !== RACE_LAPS_BY_ID.get(value.raceId)
      : value.raceId !== null || value.laps !== null
  )
    return false;
  if (
    value.status === "closed"
      ? value.hostId !== null
      : value.players.length === 0 || value.hostId === null
  )
    return false;
  const ids = new Set(value.players.map((player) => player.id));
  const numbers = new Set(value.players.map((player) => player.number));
  const slots = new Set(value.players.map((player) => player.slot));
  const host = value.players.find((player) => player.id === value.hostId);
  return (
    ids.size === value.players.length &&
    numbers.size === value.players.length &&
    slots.size === value.players.length &&
    (value.status === "closed" || host?.number === 1)
  );
}

export const isRoomSnapshot = validRoom;

function validStatePacket(value) {
  return (
    optionalProgressKeys(value, [
      "type",
      "seq",
      "playerId",
      "at",
      ...motionKeys,
    ]) &&
    integer(value.seq, 0, Number.MAX_SAFE_INTEGER) &&
    identifier(value.playerId) &&
    integer(value.at, 0, Number.MAX_SAFE_INTEGER) &&
    motion(value)
  );
}

function validServerPacket(value) {
  if (!record(value) || typeof value.type !== "string") return false;
  switch (value.type) {
    case "voice":
      return (
        exactKeys(value, ["type", "from", "signal"]) &&
        identifier(value.from) &&
        record(value.signal) &&
        ["offer", "answer", "ice"].includes(value.signal.type) &&
        Object.keys(value.signal).length <= 5
      );
    case "welcome":
      return (
        exactKeys(value, ["type", "seq", "playerId", "serverNow", "room"]) &&
        integer(value.seq, 0, Number.MAX_SAFE_INTEGER) &&
        identifier(value.playerId) &&
        integer(value.serverNow, 0, Number.MAX_SAFE_INTEGER) &&
        validRoom(value.room) &&
        value.seq === value.room.sequence
      );
    case "room":
      return (
        exactKeys(value, ["type", "seq", "room"]) &&
        integer(value.seq, 0, Number.MAX_SAFE_INTEGER) &&
        validRoom(value.room) &&
        value.seq === value.room.sequence
      );
    case "error":
      return (
        exactKeys(value, ["type", "error"]) &&
        typeof value.error === "string" &&
        /^[a-z][a-z0-9_]{0,63}$/.test(value.error)
      );
    case "start":
      return (
        exactKeys(value, ["type", "seq", "room", "startAt", "serverNow"]) &&
        integer(value.seq, 0, Number.MAX_SAFE_INTEGER) &&
        validRoom(value.room) &&
        value.seq === value.room.sequence &&
        value.room.status === "racing" &&
        integer(value.startAt, 0, Number.MAX_SAFE_INTEGER) &&
        value.startAt === value.room.startAt &&
        integer(value.serverNow, 0, Number.MAX_SAFE_INTEGER)
      );
    case "state":
      return validStatePacket(value);
    case "finish":
      return (
        exactKeys(value, ["type", "seq", "playerId", "result"]) &&
        integer(value.seq, 0, Number.MAX_SAFE_INTEGER) &&
        identifier(value.playerId) &&
        validResult(value.result)
      );
    case "parkour":
      return validParkourPacket(value);
    case "results": {
      if (
        !exactKeys(value, ["type", "seq", "rows", "room"]) ||
        !integer(value.seq, 0, Number.MAX_SAFE_INTEGER) ||
        !validRoom(value.room) ||
        value.room.status !== "results" ||
        value.seq !== value.room.sequence ||
        !Array.isArray(value.rows) ||
        value.rows.length !== value.room.players.length ||
        !value.rows.every((row) => validPlayer(row, true))
      )
        return false;
      const ids = new Set(value.rows.map((row) => row.id));
      return (
        ids.size === value.rows.length &&
        value.rows.every((row) =>
          value.room.players.some((player) => player.id === row.id),
        )
      );
    }
    case "playerLeft":
      return (
        exactKeys(value, ["type", "seq", "playerId", "hostId", "room"]) &&
        integer(value.seq, 0, Number.MAX_SAFE_INTEGER) &&
        identifier(value.playerId) &&
        (value.hostId === null || identifier(value.hostId)) &&
        validRoom(value.room) &&
        value.hostId === value.room.hostId &&
        value.seq === value.room.sequence
      );
    default:
      return false;
  }
}

export function encodeClientPacket(type, fields = {}) {
  let packet;
  switch (type) {
    case "voiceSignal":
      if (
        !exactKeys(fields, ["to", "signal"]) ||
        !identifier(fields.to) ||
        !record(fields.signal) ||
        !["offer", "answer", "ice"].includes(fields.signal.type) ||
        Object.keys(fields.signal).length > 5
      )
        return null;
      packet = { type: "voice", ...fields };
      break;
    case "ready":
      if (!exactKeys(fields, ["ready"]) || typeof fields.ready !== "boolean")
        return null;
      packet = { type, ready: fields.ready };
      break;
    case "car":
      if (!exactKeys(fields, ["carId"]) || !CAR_IDS.has(fields.carId))
        return null;
      packet = { type, carId: fields.carId };
      break;
    case "begin":
    case "rematch":
    case "return":
    case "leave":
      if (!exactKeys(fields, [])) return null;
      packet = { type };
      break;
    case "race":
      if (!exactKeys(fields, ["raceId"]) || !RACE_LAPS_BY_ID.has(fields.raceId))
        return null;
      packet = { type, raceId: fields.raceId };
      break;
    case "capabilities":
      if (
        !exactKeys(fields, ["features"]) ||
        !Array.isArray(fields.features) ||
        fields.features.length !== 1 ||
        fields.features[0] !== "parkour"
      )
        return null;
      packet = { type, features: ["parkour"] };
      break;
    case "parkour":
      if (
        !exactKeys(fields, ["courseId"]) ||
        !getParkourCourse(fields.courseId)
      )
        return null;
      packet = { type, courseId: fields.courseId };
      break;
    case "parkourCheckpoint":
      if (!exactKeys(fields, ["index"]) || !integer(fields.index, 0, 31))
        return null;
      packet = { type, index: fields.index };
      break;
    case "parkourForfeit":
    case "parkourReturn":
      if (!exactKeys(fields, [])) return null;
      packet = { type };
      break;
    case "state":
      if (!optionalProgressKeys(fields, motionKeys) || !motion(fields))
        return null;
      packet = { type, ...fields };
      break;
    case "finish":
      if (
        !exactKeys(fields, ["timeMs", "position", "bestLapMs"]) ||
        !finite(fields.timeMs, 0, 86400000) ||
        !integer(fields.position, 1, 4) ||
        !finite(fields.bestLapMs, 0, 86400000)
      )
        return null;
      packet = { type, ...fields };
      break;
    default:
      return null;
  }
  const message = JSON.stringify(packet);
  return encoder.encode(message).length <= MAX_CLIENT_MESSAGE_BYTES
    ? message
    : null;
}

export function decodeServerMessage(data) {
  if (
    typeof data !== "string" ||
    data.length > MAX_SERVER_MESSAGE_BYTES ||
    encoder.encode(data).length > MAX_SERVER_MESSAGE_BYTES
  )
    return null;
  try {
    const packet = JSON.parse(data);
    return validServerPacket(packet) ? packet : null;
  } catch {
    return null;
  }
}

// The Worker emits room and welcome with the same sequence during join. Those
// two handshake packets are the only equal-sequence exception; state and every
// later event must advance the durable room sequence.
export class SequenceGate {
  constructor() {
    this.lastSequence = -1;
    this.handshakeTypes = new Set();
  }

  accept(packet) {
    if (packet?.type === "error") return true;
    if (
      !Number.isSafeInteger(packet?.seq) ||
      packet.seq < 0 ||
      packet.seq < this.lastSequence
    )
      return false;
    if (packet.seq === this.lastSequence) {
      if (
        this.handshakeTypes.size !== 1 ||
        this.handshakeTypes.has(packet.type) ||
        !["room", "welcome"].includes(packet.type) ||
        !["room", "welcome"].includes([...this.handshakeTypes][0])
      )
        return false;
      this.handshakeTypes.add(packet.type);
      return true;
    }
    this.lastSequence = packet.seq;
    this.handshakeTypes.clear();
    if (packet.type === "room" || packet.type === "welcome")
      this.handshakeTypes.add(packet.type);
    return true;
  }
}

const wrapAngle = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const publicSample = (sample) => {
  const value = {
    x: sample.x,
    y: sample.y,
    z: sample.z,
    yaw: sample.yaw,
    speed: sample.speed,
  };
  if (validProgress(sample)) {
    value.lap = sample.lap;
    value.gateIdx = sample.gateIdx;
  }
  return value;
};

// One bounded, timestamp-sorted buffer per remote player. Late unique samples
// are inserted in order; a repeated timestamp replaces that observation rather
// than consuming another slot. Sampling holds the nearest endpoint and never
// extrapolates into an uncertain future.
export class StateBuffer {
  constructor({ delayMs = 100, maxSamples = 120 } = {}) {
    if (!finite(delayMs, 0, 60000) || !integer(maxSamples, 1, 1000))
      throw new TypeError("Invalid interpolation buffer options");
    this.delayMs = delayMs;
    this.maxSamples = maxSamples;
    this.samples = [];
  }

  get size() {
    return this.samples.length;
  }

  add(value) {
    if (
      !record(value) ||
      !optionalProgressKeys(value, ["at", ...motionKeys]) ||
      !integer(value.at, 0, Number.MAX_SAFE_INTEGER) ||
      !motion(value)
    )
      return false;
    const sample = { at: value.at, ...publicSample(value) };
    let low = 0;
    let high = this.samples.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.samples[middle].at < sample.at) low = middle + 1;
      else high = middle;
    }
    if (this.samples[low]?.at === sample.at) this.samples[low] = sample;
    else this.samples.splice(low, 0, sample);
    if (this.samples.length > this.maxSamples)
      this.samples.splice(0, this.samples.length - this.maxSamples);
    return true;
  }

  sample(now = Date.now(), withTimestamp = false) {
    if (!this.samples.length || !finite(now, 0, Number.MAX_SAFE_INTEGER))
      return null;
    const stamp = (value, at) => (withTimestamp ? { ...value, at } : value);
    const target = now - this.delayMs;
    if (target <= this.samples[0].at)
      return stamp(publicSample(this.samples[0]), this.samples[0].at);
    const last = this.samples[this.samples.length - 1];
    if (target >= last.at) return stamp(publicSample(last), last.at);
    let low = 0;
    let high = this.samples.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.samples[middle].at < target) low = middle + 1;
      else high = middle;
    }
    if (this.samples[low]?.at === target)
      return stamp(publicSample(this.samples[low]), target);
    const left = this.samples[low - 1];
    const right = this.samples[low];
    const alpha = (target - left.at) / (right.at - left.at);
    const sampled = {
      x: left.x + (right.x - left.x) * alpha,
      y: left.y + (right.y - left.y) * alpha,
      z: left.z + (right.z - left.z) * alpha,
      yaw: wrapAngle(left.yaw + wrapAngle(right.yaw - left.yaw) * alpha),
      speed: left.speed + (right.speed - left.speed) * alpha,
    };
    const progress = validProgress(right) ? right : left;
    if (validProgress(progress)) {
      sampled.lap = progress.lap;
      sampled.gateIdx = progress.gateIdx;
    }
    return stamp(sampled, right.at);
  }

  clear() {
    this.samples.length = 0;
  }
}
