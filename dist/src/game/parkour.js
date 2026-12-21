// Module responsibility: parkour course definitions and local challenge state.
export const PARKOUR_COUNTDOWN_MS = 3000;
export const PARKOUR_INTERMISSION_MS = 2500;

const freezeCourse = (course) =>
  Object.freeze({
    ...course,
    start: Object.freeze({ ...course.start }),
    staging: Object.freeze(
      course.staging.map((pose) => Object.freeze({ ...pose })),
    ),
    gates: Object.freeze(
      course.gates.map((gate) => Object.freeze({ ...gate })),
    ),
    finish: Object.freeze({ ...course.finish }),
  });

const stuntFlights = [
  { x: -186, z: 800 },
  { x: -160, z: 826 },
  { x: -134, z: 800 },
  { x: -160, z: 774 },
];
const stuntGates = [];
for (let lap = 0; lap < 4; lap++) {
  for (let index = 0; index < stuntFlights.length; index++) {
    const flight = stuntFlights[index];
    stuntGates.push({
      x: flight.x,
      y: 5 * (lap * 4 + index + 0.5),
      z: flight.z,
    });
  }
}
const stuntFinish = { x: -160, y: 80, z: 800 };
stuntGates.push(stuntFinish);

const jumpFinish = { x: 334, y: 122.5, z: 357 };
const jumpGates = [
  { x: 317.5, y: 10, z: 306 },
  { x: 317.5, y: 12, z: 355 },
  { x: 317.5, y: 14.5, z: 373.5 },
  { x: 350.5, y: 22.5, z: 340.5 },
  { x: 350.5, y: 34.5, z: 373.5 },
  { x: 317.5, y: 46.5, z: 373.5 },
  { x: 317.5, y: 58.5, z: 340.5 },
  { x: 319.5, y: 62.5, z: 371.5 },
  { x: 348.5, y: 86.5, z: 342.5 },
  { x: 348.5, y: 98.5, z: 371.5 },
  { x: 348.5, y: 114.5, z: 371.5 },
  jumpFinish,
];

const staging = (start) =>
  Object.freeze(
    Array.from({ length: 4 }, (_, index) =>
      Object.freeze({
        x: start.x + (index - 1.5) * 5.5,
        y: start.y,
        z: start.z,
        yaw: 0,
      }),
    ),
  );

export const PARKOUR_COURSES = Object.freeze([
  freezeCourse({
    id: "stunt",
    name: "APEX PARKOUR TOWER",
    limitMs: 90000,
    gateRadius: 14,
    start: { x: -186, y: 0, z: 748, yaw: 0 },
    staging: staging({ x: -186, y: 0, z: 748 }),
    gates: stuntGates,
    finish: stuntFinish,
  }),
  freezeCourse({
    id: "jump",
    name: "SKYLINE TOWER JUMP",
    limitMs: 130000,
    gateRadius: 12,
    start: { x: 317.5, y: 0, z: 265.5, yaw: 0 },
    staging: staging({ x: 317.5, y: 0, z: 265.5 }),
    gates: jumpGates,
    finish: jumpFinish,
  }),
]);

export const PARKOUR_BY_ID = Object.freeze(
  Object.fromEntries(PARKOUR_COURSES.map((course) => [course.id, course])),
);

export function getParkourCourse(value) {
  return Object.prototype.hasOwnProperty.call(PARKOUR_BY_ID, value)
    ? PARKOUR_BY_ID[value]
    : null;
}

// Checkpoint acceptance used by every mode. Ordinary gates are a 3D sphere.
// The FINAL gate is the finish deck: a full sphere would reach one radius below
// the floor and award the win from the spiral underneath the crown, so the
// horizontal radius is kept but the car must actually be at deck height (a
// small suspension drop and a short hop are allowed).
export function parkourGateReached(course, index, x, y, z, radius) {
  const gate = course?.gates?.[index];
  if (!gate) return false;
  const dx = x - gate.x;
  const dz = z - gate.z;
  const dy = y - gate.y;
  if (index === course.gates.length - 1) {
    return (
      dx * dx + dz * dz <= radius * radius && dy >= -0.25 && dy <= 1.5
    );
  }
  return dx * dx + dy * dy + dz * dz <= radius * radius;
}

export function createParkourEvent(
  courseId,
  participants,
  now,
  { unlimited = false } = {},
) {
  const course = getParkourCourse(courseId);
  if (!course || !Number.isSafeInteger(now) || now < 0)
    throw new TypeError("Invalid parkour event");
  const ordered = [...participants].sort((a, b) => a.number - b.number);
  if (!ordered.length || ordered.length > 4)
    throw new TypeError("Invalid parkour participants");
  return {
    courseId,
    unlimited: unlimited === true,
    phase: "countdown",
    activeIndex: 0,
    countdownEndsAt: now + PARKOUR_COUNTDOWN_MS,
    turnStartedAt: null,
    deadlineAt: null,
    nextTurnAt: null,
    attempts: ordered.map(({ id, number }) => ({
      playerId: id,
      number,
      status: "pending",
      checkpoint: 0,
      timeMs: null,
      reason: null,
    })),
  };
}

export function parkourActiveAttempt(event) {
  return event.attempts[event.activeIndex] || null;
}

function startCountdown(event, now) {
  event.phase = "countdown";
  event.countdownEndsAt = now + PARKOUR_COUNTDOWN_MS;
  event.turnStartedAt = null;
  event.deadlineAt = null;
  event.nextTurnAt = null;
}

function startTurn(event) {
  const course = PARKOUR_BY_ID[event.courseId];
  const attempt = parkourActiveAttempt(event);
  event.phase = "running";
  event.turnStartedAt = event.countdownEndsAt;
  event.deadlineAt = event.unlimited
    ? null
    : event.turnStartedAt + course.limitMs;
  attempt.status = "running";
  attempt.reason = null;
}

export function finishParkourAttempt(event, playerId, reason, now) {
  const attempt = parkourActiveAttempt(event);
  if (
    !attempt ||
    attempt.playerId !== playerId ||
    !["countdown", "running"].includes(event.phase)
  )
    return false;
  const finished = reason === "finished";
  if (finished && event.phase !== "running") return false;
  if (event.phase === "countdown") startTurn(event);
  attempt.status = finished ? "finished" : "dnf";
  attempt.reason = finished ? "finished" : reason;
  attempt.timeMs = finished
    ? Math.max(
        0,
        (event.deadlineAt === null ? now : Math.min(now, event.deadlineAt)) -
          event.turnStartedAt,
      )
    : null;
  event.phase = "intermission";
  event.nextTurnAt = now + PARKOUR_INTERMISSION_MS;
  return true;
}

export function recordParkourCheckpoint(event, playerId, index, now) {
  const attempt = parkourActiveAttempt(event);
  if (
    !attempt ||
    attempt.playerId !== playerId ||
    event.phase !== "running" ||
    !Number.isSafeInteger(index) ||
    index !== attempt.checkpoint ||
    now < event.turnStartedAt ||
    (event.deadlineAt !== null && now >= event.deadlineAt)
  )
    return false;
  const course = PARKOUR_BY_ID[event.courseId];
  attempt.checkpoint++;
  if (attempt.checkpoint === course.gates.length)
    finishParkourAttempt(event, playerId, "finished", now);
  return true;
}

export function tickParkour(event, now) {
  if (!Number.isSafeInteger(now) || now < 0) return false;
  if (event.phase === "countdown" && now >= event.countdownEndsAt) {
    startTurn(event);
    return true;
  }
  if (
    event.phase === "running" &&
    event.deadlineAt !== null &&
    now >= event.deadlineAt
  ) {
    finishParkourAttempt(
      event,
      parkourActiveAttempt(event).playerId,
      "timeout",
      event.deadlineAt,
    );
    return true;
  }
  if (event.phase === "intermission" && now >= event.nextTurnAt) {
    let nextIndex = event.activeIndex + 1;
    while (
      nextIndex < event.attempts.length &&
      event.attempts[nextIndex].status === "dnf"
    )
      nextIndex += 1;
    if (nextIndex >= event.attempts.length) {
      event.phase = "results";
      event.activeIndex = event.attempts.length;
      event.nextTurnAt = null;
    } else {
      event.activeIndex = nextIndex;
      startCountdown(event, now);
    }
    return true;
  }
  return false;
}

export function rankParkourAttempts(event) {
  return [...event.attempts].sort((a, b) => {
    if (a.status === "finished" && b.status !== "finished") return -1;
    if (a.status !== "finished" && b.status === "finished") return 1;
    if (
      a.status === "finished" &&
      b.status === "finished" &&
      a.timeMs !== b.timeMs
    )
      return a.timeMs - b.timeMs;
    return a.number - b.number;
  });
}
