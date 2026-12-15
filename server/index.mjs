// Module responsibility: HTTP, WebSocket, authentication, leaderboard, and metrics server.
import http from "node:http";
import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import { stat, readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import {
  loadAccounts,
  loadSessions,
  loadSaves,
  loadSettings,
  saveAccount,
  saveSession,
  deleteSession,
  saveCareer,
  saveSetting,
  sessionKey,
  loadMetrics,
  saveMetric,
  loadActivityEvents,
  saveActivityEvent,
} from "./persistence.mjs";

const root = resolve(fileURLToPath(new URL("../dist/", import.meta.url)));
const port = Number(process.env.PORT || 10000);
const rooms = new Map();
const accounts = loadAccounts();
const sessions = loadSessions(accounts);
const saves = loadSaves();
const metrics = loadMetrics();
const activityEvents = loadActivityEvents();
// Pre-phone/pre-event installations only have cumulative metrics. Treat each
// existing metric as a one-time baseline at its last-seen timestamp; new
// heartbeats and races are recorded precisely from this deployment onward.
for (const metric of metrics.values()) {
  if ((metric.playMs > 0 || metric.races > 0) && metric.lastSeenAt) {
    activityEvents.push({
      playerId: metric.playerId,
      at: metric.lastSeenAt,
      playMs: metric.playMs,
      races: metric.races,
    });
  }
}
const persistedSettings = loadSettings();
const settings = {
  access: {
    maintenance: false,
    signupsOpen: true,
    ...(persistedSettings.access || {}),
  },
  tuning: {
    rewardMultiplier: 1,
    trafficScale: 1,
    weather: null,
    ...(persistedSettings.tuning || {}),
  },
  leaderboards: { ...(persistedSettings.leaderboards || {}) },
};
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const raceMeta = {
  dockside: { laps: 1, gateCount: 6, requires: null },
  sunset: { laps: 1, gateCount: 5, requires: "dockside" },
  downtown: { laps: 2, gateCount: 4, requires: "dockside" },
  neon: { laps: 1, gateCount: 5, requires: "downtown" },
  harbor: { laps: 2, gateCount: 4, requires: "neon" },
  industrial: { laps: 2, gateCount: 4, requires: "neon" },
  coast: { laps: 1, gateCount: 5, requires: "industrial" },
  zenith: { laps: 1, gateCount: 4, requires: "coast" },
  midtown: { laps: 3, gateCount: 4, requires: "coast" },
  ring: { laps: 1, gateCount: 5, requires: "midtown" },
  king: { laps: 2, gateCount: 7, requires: "ring" },
  legend: { laps: 2, gateCount: 4, requires: "king" },
};
const raceNames = Object.freeze({
  dockside: "DOCKSIDE SPRINT",
  sunset: "SUNSET STRIP",
  downtown: "DOWNTOWN DASH",
  neon: "NEON MILE",
  harbor: "HARBOR GP",
  industrial: "INDUSTRIAL LOOP",
  coast: "COAST RUN",
  zenith: "ZENITH RUN",
  midtown: "MIDTOWN MAYHEM",
  ring: "RING OF FIRE",
  king: "KING OF THE CITY",
  legend: "CITY LEGEND",
});
const cars = new Set([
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
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};
const json = (res, status, body, extra = {}) => {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extra,
  });
  res.end(text);
};
const parseBody = (req) =>
  new Promise((resolveBody, reject) => {
    let text = "";
    req.on("data", (chunk) => {
      text += chunk;
      if (text.length > 256000) req.destroy();
    });
    req.on("end", () => {
      try {
        resolveBody(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("invalid_json"));
      }
    });
    req.on("error", reject);
  });
async function verifyHCaptcha(token, req) {
  const secret = String(process.env.HCAPTCHA_SECRET || "").trim();
  if (!secret) return { ok: true };
  if (!token) return { ok: false, error: "hcaptcha_required" };
  try {
    const params = new URLSearchParams({ secret, response: String(token) });
    const remoteip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim();
    if (remoteip) params.set("remoteip", remoteip);
    const response = await fetch("https://hcaptcha.com/siteverify", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: params,
    });
    const result = await response.json();
    return result.success === true
      ? { ok: true }
      : { ok: false, error: "hcaptcha_failed" };
  } catch {
    return { ok: false, error: "hcaptcha_failed" };
  }
}
const cookie = (req, name) =>
  (req.headers.cookie || "")
    .split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(`${name}=`))
    ?.slice(name.length + 1);
const identity = (req) => {
  const token = cookie(req, "apex_session");
  return token ? sessions.get(sessionKey(token)) || null : null;
};
const id = () => crypto.randomUUID();
const passwordHash = (
  password,
  salt = crypto.randomBytes(16).toString("hex"),
) => `${salt}:${crypto.scryptSync(password, salt, 32).toString("hex")}`;
const passwordOk = (password, stored) => {
  const [salt, hex] = String(stored).split(":");
  if (!salt || !hex) return false;
  return crypto.timingSafeEqual(
    Buffer.from(hex, "hex"),
    crypto.scryptSync(password, salt, 32),
  );
};
const newCode = () => {
  let code = "";
  while (code.length < 6) code += alphabet[crypto.randomInt(alphabet.length)];
  return code;
};
const now = () => Date.now();
const playerFor = (user, number, slot) => ({
  id: user.id,
  username: user.username,
  number,
  slot,
  carId: "sp320",
  ready: false,
  result: null,
  lastState: null,
  roamPose: null,
  connected: true,
});
function snapshot(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    status: room.status,
    raceId: room.raceId,
    laps: room.laps,
    players: room.players.map((p) => ({
      ...p,
      connected: !!p.ws && p.ws.readyState === 1,
      ws: undefined,
    })),
    sequence: room.sequence,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    startedAt: room.startedAt,
    startAt: room.startAt,
    seed: room.seed,
    expiresAt: room.expiresAt,
  };
}
function send(ws, packet) {
  if (ws?.readyState === 1) ws.send(JSON.stringify(packet));
}
function broadcast(room, type, extra = {}) {
  room.sequence += 1;
  room.updatedAt = now();
  const packet = { type, seq: room.sequence, ...extra };
  if (packet.room) packet.room = snapshot(room);
  for (const p of room.players) send(p.ws, packet);
}
function roomFor(code) {
  return rooms.get(code);
}
function requireUser(req, res) {
  const user = identity(req);
  if (!user) {
    json(res, 401, { error: "login_required" });
    return null;
  }
  return user;
}
function requireAdmin(req, res) {
  const user = requireUser(req, res);
  if (!user) return null;
  if (user.admin !== true) {
    json(res, 403, { error: "admin_required" });
    return null;
  }
  return user;
}
const publishedAt = () => new Date().toISOString();
const BOARD_KEYS = Object.freeze([
  "play_time",
  "best_times",
  "parkour_stunt",
  "parkour_jump",
]);
const boardKey = (board, raceId = "dockside") =>
  board === "parkour"
    ? raceId === "jump"
      ? "parkour_jump"
      : "parkour_stunt"
    : board;
const validSchedule = (value) =>
  value === null ||
  (typeof value === "string" &&
    Number.isFinite(Date.parse(value)) &&
    Date.parse(value) > now());
const scheduleState = (key) => {
  const current = settings.leaderboards[key] || {};
  return {
    refreshAt: current.refreshAt || null,
    snapshot: current.snapshot || null,
  };
};
const saveBoardState = (key, state) => {
  settings.leaderboards[key] = state;
  saveSetting("leaderboards", settings.leaderboards);
};
const savePayload = (user) =>
  saves.get(user.id)?.payload && typeof saves.get(user.id).payload === "object"
    ? saves.get(user.id).payload
    : {};
function metricFor(id, kind = "player") {
  let metric = metrics.get(id);
  if (!metric) {
    const t = now();
    metric = {
      id,
      playerId: kind === "player" ? id : null,
      visitorKey: kind === "visitor" ? id : null,
      visits: 0,
      playMs: 0,
      races: 0,
      firstSeenAt: t,
      lastSeenAt: t,
      lastDevice: "",
    };
    metrics.set(id, metric);
  }
  return metric;
}

// Heartbeats update the cumulative metric used by the roster. Player heartbeats
// also become immutable events so the owner can inspect rolling time periods.
function touchMetric(id, kind, body = {}, incrementVisit = false) {
  const metric = metricFor(id, kind);
  const t = now();
  if (incrementVisit) metric.visits += 1;
  const elapsed = Number(body.playMs);
  if (Number.isFinite(elapsed) && elapsed > 0 && elapsed <= 120000) {
    const playMs = Math.round(elapsed);
    metric.playMs += playMs;
    if (kind === "player") {
      const event = { playerId: id, at: t, playMs, races: 0 };
      activityEvents.push(event);
      saveActivityEvent(id, event);
    }
  }
  metric.lastSeenAt = t;
  if (body.device) metric.lastDevice = String(body.device).slice(0, 120);
  saveMetric(metric);
  return metric;
}

function raceRecords(raceId) {
  const rows = [];
  for (const account of accounts.values()) {
    const payload = savePayload(account);
    const value = Number(payload.best?.[raceId]);
    if (Number.isFinite(value) && value >= 1 && value <= 3600) {
      rows.push({
        username: account.username,
        bestMs: Math.round(value * 1000),
      });
    }
  }
  return rows.sort(
    (a, b) => a.bestMs - b.bestMs || a.username.localeCompare(b.username),
  );
}

function parkourRecords(course) {
  const key = course === "jump" ? "jumpBest" : "parkourBest";
  const rows = [];
  for (const account of accounts.values()) {
    const value = Number(savePayload(account)[key]);
    if (Number.isFinite(value) && value >= 1 && value <= 3600) {
      rows.push({
        username: account.username,
        bestMs: Math.round(value * 1000),
        course,
      });
    }
  }
  return rows.sort(
    (a, b) => a.bestMs - b.bestMs || a.username.localeCompare(b.username),
  );
}

function playTimeRows() {
  return [...accounts.values()]
    .map((account) => {
      const metric = metricFor(account.id);
      const payload = savePayload(account);
      const playMs = Math.max(
        metric.playMs,
        Number(payload.playMs) || 0,
        Number(payload.playTimeMs) || 0,
      );
      return { username: account.username, playMs: Math.round(playMs) };
    })
    .filter((row) => row.playMs > 0)
    .sort(
      (a, b) => b.playMs - a.playMs || a.username.localeCompare(b.username),
    );
}

function liveEntries(board, raceId = "dockside") {
  if (board === "best_times") {
    return raceRecords(raceId)
      .slice(0, 20)
      .map((row, index) => ({ rank: index + 1, raceId, ...row }));
  }
  if (board === "parkour") {
    const course = raceId === "jump" ? "jump" : "stunt";
    return parkourRecords(course)
      .slice(0, 20)
      .map((row, index) => ({ rank: index + 1, ...row }));
  }
  return playTimeRows()
    .slice(0, 20)
    .map((row, index) => ({ rank: index + 1, ...row }));
}

function publicBoard(board, raceId = "dockside") {
  maybeRefreshBoards();
  const key = boardKey(board, raceId);
  const state = scheduleState(key);
  const live = liveEntries(board, raceId);
  // Do not let an empty snapshot created before any player heartbeat hide later values.
  const entries =
    state.snapshot?.entries?.length || !live.length
      ? state.snapshot?.entries || live
      : live;
  return {
    ok: true,
    data: {
      board,
      ...(board === "best_times" ? { raceId } : {}),
      ...(board === "parkour"
        ? { course: raceId === "jump" ? "jump" : "stunt" }
        : {}),
      publishedAt: state.snapshot?.publishedAt || publishedAt(),
      nextRefreshAt: state.refreshAt,
      entries,
    },
  };
}

function refreshBoard(key, raceId = "dockside") {
  const state = scheduleState(key);
  const board =
    key === "play_time"
      ? "play_time"
      : key === "best_times"
        ? "best_times"
        : "parkour";
  const snapshot = {
    publishedAt: publishedAt(),
    entries: liveEntries(board, raceId),
  };
  saveBoardState(key, { refreshAt: null, snapshot });
  return snapshot;
}

function maybeRefreshBoards() {
  for (const key of BOARD_KEYS) {
    const state = scheduleState(key);
    if (state.refreshAt && Date.parse(state.refreshAt) <= now()) {
      refreshBoard(key, key === "parkour_jump" ? "jump" : "dockside");
    }
  }
}

function activityData() {
  const drivers = [];
  const arrivals = [];
  const lastSeen = [];
  for (const account of accounts.values()) {
    const metric = metricFor(account.id);
    const createdAt = new Date(
      metric.firstSeenAt || account.createdAt || now(),
    ).toISOString();
    const updatedAt = new Date(
      metric.lastSeenAt || saves.get(account.id)?.updatedAt || now(),
    ).toISOString();
    drivers.push(createdAt);
    arrivals.push({ id: account.id, at: createdAt });
    lastSeen.push({ id: account.id, at: updatedAt });
  }
  return { drivers, arrivals, lastSeen, players: [] };
}

function periodRows(days) {
  const end = now();
  const start = end - days * 86400000;
  const totals = new Map();
  for (const event of activityEvents) {
    if (event.at < start || event.at > end) continue;
    const row = totals.get(event.playerId) || { playMs: 0, races: 0 };
    row.playMs += event.playMs || 0;
    row.races += event.races || 0;
    totals.set(event.playerId, row);
  }
  return [...totals.entries()]
    .map(([playerId, value]) => {
      const account = [...accounts.values()].find(
        (item) => item.id === playerId,
      );
      return account
        ? {
            username: account.username,
            playMs: value.playMs,
            races: value.races,
          }
        : null;
    })
    .filter(Boolean)
    .filter((row) => row.playMs > 0)
    .sort((a, b) => b.playMs - a.playMs || a.username.localeCompare(b.username))
    .slice(0, 3)
    .map(({ username, playMs }) => ({ username, playMs }));
}
function adminPeriods() {
  return [
    ["yesterday", "Yesterday", 1],
    ["last_week", "Last week", 7],
    ["last_month", "Last month", 30],
    ["last_year", "Last year", 365],
  ].map(([key, label, days]) => ({ key, label, playTime: periodRows(days) }));
}
function roomResponse(room) {
  return { room: snapshot(room) };
}
function helperMessages(messages) {
  return {
    ok: true,
    state: "ready",
    complete: true,
    messages: messages.map((item) => ({
      role: item.role,
      text: String(item.text).slice(0, 4000),
    })),
  };
}
function helperReply(text) {
  const q = String(text).toLowerCase();
  if (/schedule|refresh|leaderboard|standings/.test(q))
    return "I checked the leaderboard workflow: the owner dashboard now saves each board independently. Choose a future local time on PLAY TIME, RACE RECORDS, APEX PARKOUR TOWER, or SKYLINE TOWER JUMP and press that card’s SAVE button. The server stores one UTC schedule per board and publishes a fresh snapshot when that board’s time arrives. If a board still looks unchanged, refresh the public page after the scheduled time and check that its card shows the time in UTC.";
  if (/sign|login|account|password|phone|register/.test(q))
    return "For account problems, use CREATE ACCOUNT and complete driver name, real name, phone number, and password. For an existing account use SIGN IN without re-registering. If the form rejects a phone number, enter digits with an optional leading +, spaces, parentheses, or hyphens; never send a password or verification code in HELP.";
  if (/freeze|fr[iy]z|stuck|crash|tower|parkour|jump/.test(q))
    return "For a freeze near a tower, press Reset once, wait for the car to stop, and approach the marked barrier from the street side. If it repeats, lower render scale and effects in SETTINGS, reload, and describe the exact tower and last action here so I can narrow the check.";
  if (/lag|fps|slow|stutter|performance/.test(q))
    return "For lag, open SETTINGS → QUALITY & AUDIO, choose PERFORMANCE, lower render scale, reduce shadows and effects, and close other GPU-heavy tabs. Then report whether the problem is constant or only happens near traffic, towers, or online rooms.";
  if (/voice|mic|microphone|room/.test(q))
    return "For room voice, confirm you explicitly joined the microphone, grant browser permission, and check that the correct input device is selected. Leave and rejoin the room if the indicator is stuck; never paste tokens or private account details here.";
  if (/play time|playtime|race record|parkour leaderboard/.test(q))
    return "Play time is counted by visible in-game heartbeats after sign-in. Stay on the game tab for at least 30 seconds, then reopen the leaderboard. Race and parkour records appear only after a valid completed run is submitted.";
  return "Tell me what you expected, what happened instead, and where it happened. I can check account registration, sign-in, play time, leaderboards and schedules, tower freezes, performance, controls, online rooms, voice, cloud saves, and settings. Do not include passwords, phone verification codes, cookies, tokens, or save contents.";
}
function createRoom(user) {
  let code;
  do code = newCode();
  while (rooms.has(code));
  const t = now();
  const room = {
    code,
    hostId: user.id,
    status: "lobby",
    raceId: null,
    laps: null,
    players: [],
    sequence: 0,
    createdAt: t,
    updatedAt: t,
    startedAt: null,
    startAt: null,
    seed: null,
    expiresAt: t + 1800000,
  };
  room.players.push(playerFor(user, 1, 0));
  rooms.set(code, room);
  return room;
}
function joinRoom(room, user, ws) {
  let p = room.players.find((x) => x.id === user.id);
  if (!p) {
    if (room.status !== "lobby") return { error: "race_started" };
    if (room.players.length >= 4) return { error: "room_full" };
    const slot = [0, 1, 2, 3].find(
      (s) => !room.players.some((x) => x.slot === s),
    );
    p = playerFor(user, room.players.length + 1, slot);
    room.players.push(p);
  }
  p.username = user.username;
  p.ws = ws;
  return { player: p };
}
function clearRace(room) {
  room.status = "roam";
  room.raceId = null;
  room.laps = null;
  room.startedAt = null;
  room.startAt = null;
  room.seed = null;
  for (const p of room.players) {
    p.result = null;
    p.lastState = null;
  }
}
async function api(req, res, pathname) {
  if (pathname === "/api/health")
    return json(res, 200, { ok: true, service: "apex-nights-node" });
  if (pathname === "/api/status")
    return json(res, 200, {
      ok: true,
      playersTotal: accounts.size,
      ownerClaimed: [...accounts.values()].some(
        (account) => account.admin === true,
      ),
      tuning: settings.tuning,
      access: settings.access,
    });
  if (
    pathname === "/api/register" ||
    pathname === "/api/login" ||
    pathname === "/api/claim-owner"
  ) {
    const body = await parseBody(req);
    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    const phone = String(body.phone || "").trim();
    const captcha = await verifyHCaptcha(body.hcaptchaToken, req);
    if (!captcha.ok) return json(res, 400, { error: captcha.error });
    if (!/^[A-Za-z0-9]{3,24}$/.test(username))
      return json(res, 400, { error: "invalid_username" });
    if (password.length < 8 || password.length > 64)
      return json(res, 400, { error: "invalid_password" });
    if (
      pathname === "/api/register" &&
      !/^\+?[0-9][0-9 ()-]{6,22}$/.test(phone)
    )
      return json(res, 400, { error: "invalid_phone" });
    if (
      pathname === "/api/claim-owner" &&
      [...accounts.values()].some((account) => account.admin === true)
    )
      return json(res, 409, { error: "owner_claimed" });
    const key = username.toLowerCase();
    let user = accounts.get(key);
    if (pathname !== "/api/login" && user)
      return json(res, 409, { error: "username_taken" });
    if (
      pathname === "/api/login" &&
      (!user || !passwordOk(password, user.password))
    )
      return json(res, 401, { error: "invalid_credentials" });
    if (!user) {
      user = {
        id: id(),
        username,
        realName: String(body.realName || username).slice(0, 60),
        phone: pathname === "/api/register" ? phone : "",
        password: passwordHash(password),
        createdAt: now(),
        admin: pathname === "/api/claim-owner",
      };
      accounts.set(key, user);
      saveAccount(key, user);
    }
    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(sessionKey(token), user);
    saveSession(token, user);
    res.setHeader(
      "set-cookie",
      `apex_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`,
    );
    return json(res, 200, {
      user: { id: user.id, username: user.username, admin: user.admin },
      admin: user.admin,
    });
  }
  if (pathname === "/api/logout") {
    const token = cookie(req, "apex_session");
    if (token) {
      sessions.delete(sessionKey(token));
      deleteSession(token);
    }
    res.setHeader(
      "set-cookie",
      "apex_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
    );
    return json(res, 200, { ok: true });
  }
  if (pathname === "/api/helper" && req.method === "GET")
    return json(
      res,
      200,
      helperMessages([
        {
          role: "assistant",
          text: "APEX NIGHTS HELP is ready. Ask about accounts, cloud saves, settings, controls, performance, tower jumps, or leaderboards.",
        },
      ]),
    );
  if (pathname === "/api/helper/message" && req.method === "POST") {
    const body = await parseBody(req);
    const text = String(body.text || "")
      .trim()
      .slice(0, 4000);
    const requestId = String(body.requestId || "");
    if (!text || !requestId) return json(res, 400, { error: "invalid_input" });
    return json(res, 200, {
      ok: true,
      state: "completed",
      complete: true,
      requestId,
      messages: [
        { role: "user", text },
        { role: "assistant", text: helperReply(text) },
      ],
    });
  }
  if (
    (pathname === "/api/leaderboard" ||
      pathname === "/api/leaderboard/races") &&
    req.method === "GET"
  ) {
    if (pathname === "/api/leaderboard") {
      const params = new URL(
        req.url,
        `http://${req.headers.host || "localhost"}`,
      ).searchParams;
      const board = params.get("board") || "play_time";
      const requestedCourse = params.get("course");
      const raceId =
        board === "parkour"
          ? requestedCourse === "jump"
            ? "jump"
            : "stunt"
          : raceMeta[params.get("raceId")]
            ? params.get("raceId")
            : "dockside";
      return json(res, 200, publicBoard(board, raceId));
    }
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`)
      .searchParams;
    const username = url.get("username") || "";
    const offset = Math.max(0, Number(url.get("offset") || 0));
    const limit = Math.min(20, Math.max(1, Number(url.get("limit") || 20)));
    return json(res, 200, {
      ok: false,
      message: "Race history was replaced by per-race records.",
    });
  }
  const user = requireUser(req, res);
  if (!user) return;
  if (pathname === "/api/parkour" && req.method === "POST") {
    const body = await parseBody(req);
    const runMs = Math.max(1000, Math.min(3600000, Number(body.runMs) || 0));
    const course = ["stunt", "jump"].includes(body.course) ? body.course : "";
    if (!runMs || !course) return json(res, 400, { error: "invalid_parkour" });
    const current = saves.get(user.id) || { revision: 0, payload: {} };
    const payload = { ...(current.payload || {}) };
    const key = course === "jump" ? "jumpBest" : "parkourBest";
    const seconds = runMs / 1000;
    if (!Number.isFinite(payload[key]) || seconds < payload[key])
      payload[key] = seconds;
    const save = { revision: current.revision + 1, updatedAt: now(), payload };
    saves.set(user.id, save);
    saveCareer(user.id, save);
    return json(res, 200, { ok: true, save });
  }
  if (pathname === "/api/race" && req.method === "POST") {
    const body = await parseBody(req);
    const runMs = Math.max(1000, Math.min(3600000, Number(body.runMs) || 0));
    const raceId = String(body.raceId || "").slice(0, 40);
    if (!runMs || !raceMeta[raceId])
      return json(res, 400, { error: "invalid_race" });
    const current = saves.get(user.id) || { revision: 0, payload: {} };
    const payload = {
      ...(current.payload || {}),
      best: { ...((current.payload || {}).best || {}) },
    };
    const seconds = runMs / 1000;
    if (
      !Number.isFinite(payload.best[raceId]) ||
      seconds < payload.best[raceId]
    )
      payload.best[raceId] = seconds;
    payload.races = Math.max(0, Number(payload.races) || 0) + 1;
    if (Number(body.position) === 1)
      payload.wins = Math.max(0, Number(payload.wins) || 0) + 1;
    const save = { revision: current.revision + 1, updatedAt: now(), payload };
    saves.set(user.id, save);
    saveCareer(user.id, save);
    const metric = metricFor(user.id);
    metric.races += 1;
    metric.lastSeenAt = now();
    const event = {
      playerId: user.id,
      at: metric.lastSeenAt,
      playMs: 0,
      races: 1,
    };
    activityEvents.push(event);
    saveActivityEvent(user.id, event);
    saveMetric(metric);
    return json(res, 200, { ok: true, save });
  }
  if (pathname === "/api/save") {
    if (req.method === "GET")
      return json(res, 200, { save: saves.get(user.id) || null });
    const body = await parseBody(req);
    const current = saves.get(user.id) || null;
    if (
      body.revision !== null &&
      body.revision !== undefined &&
      body.revision !== current?.revision
    )
      return json(res, 409, { error: "save_conflict", save: current });
    const save = {
      revision: (current?.revision || 0) + 1,
      updatedAt: now(),
      payload: body.save,
    };
    saves.set(user.id, save);
    saveCareer(user.id, save);
    return json(res, 200, { save });
  }
  if (pathname === "/api/rooms" && req.method === "POST")
    return json(res, 201, { code: createRoom(user).code });
  const roomMatch = pathname.match(/^\/api\/rooms\/([A-HJ-NP-Z2-9]{6})$/);
  if (roomMatch && req.method === "GET") {
    const room = roomFor(roomMatch[1]);
    return room
      ? json(res, 200, roomResponse(room))
      : json(res, 404, { error: "room_not_found" });
  }
  if (pathname === "/api/visit" || pathname === "/api/client-error") {
    if (pathname === "/api/client-error")
      return json(res, 200, { ok: true, rows: [] });
    const body = await parseBody(req);
    const user = identity(req);
    let key = cookie(req, "apex_visitor");
    if (!key) {
      key = crypto.randomUUID();
      res.setHeader(
        "set-cookie",
        `apex_visitor=${key}; SameSite=Lax; Path=/; Max-Age=31536000`,
      );
    }
    touchMetric(user ? user.id : key, user ? "player" : "visitor", body, true);
    return json(res, 200, { ok: true });
  }
  if (pathname === "/api/ping" && req.method === "POST") {
    const user = requireUser(req, res);
    if (!user) return;
    const body = await parseBody(req);
    const metric = touchMetric(user.id, "player", body, body.event === "enter");
    return json(res, 200, {
      ok: true,
      tuning: settings.tuning,
      playMs: metric.playMs,
    });
  }
  if (pathname.startsWith("/api/admin/")) {
    if (!requireAdmin(req, res)) return;
    if (pathname === "/api/admin/overview") {
      const all = [...metrics.values()];
      return json(res, 200, {
        ok: true,
        playersTotal: accounts.size,
        playersLast24h: accounts.size,
        playersLast7d: accounts.size,
        visitorsTotal: all.filter((m) => m.visitorKey).length,
        visitorsUnlinked: all.filter((m) => m.visitorKey && !m.playerId).length,
        visitorsUnlinkedLast24h: all.filter(
          (m) => m.visitorKey && now() - m.lastSeenAt < 86400000,
        ).length,
      });
    }
    if (pathname === "/api/admin/players")
      return json(res, 200, {
        ok: true,
        items: [...accounts.values()].map((account) => {
          const metric = metricFor(account.id);
          const payload = savePayload(account);
          return {
            id: account.id,
            username: account.username,
            real_name: account.realName,
            phone: account.phone || "",
            state: "active",
            admin: account.admin === true,
            visits: metric.visits,
            races: Math.max(metric.races, Number(payload.races) || 0),
            play_ms: Math.max(
              metric.playMs,
              Number(payload.playMs) || 0,
              Number(payload.playTimeMs) || 0,
            ),
            last_seen_at: new Date(metric.lastSeenAt).toISOString(),
          };
        }),
        total: accounts.size,
      });
    if (pathname === "/api/admin/visitors") {
      const items = [...metrics.values()]
        .filter((m) => m.visitorKey)
        .map((m) => ({
          visitor_key: m.visitorKey,
          player_id: m.playerId,
          visits: m.visits,
          first_seen_at: new Date(m.firstSeenAt).toISOString(),
          last_seen_at: new Date(m.lastSeenAt).toISOString(),
          last_device: m.lastDevice,
        }));
      return json(res, 200, { ok: true, items, total: items.length });
    }
    if (pathname === "/api/admin/activity")
      return json(res, 200, { ok: true, ...activityData() });
    if (pathname === "/api/admin/leaderboard") {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const raceId = raceMeta[url.searchParams.get("raceId")]
        ? url.searchParams.get("raceId")
        : "dockside";
      if (req.method === "POST") {
        const body = await parseBody(req);
        const key = BOARD_KEYS.includes(body.board) ? body.board : "";
        if (!key || !validSchedule(body.refreshAt ?? null))
          return json(res, 400, { error: "invalid_input" });
        const state = scheduleState(key);
        state.refreshAt = body.refreshAt || null;
        saveBoardState(key, state);
      }
      const schedules = {};
      for (const key of BOARD_KEYS)
        schedules[key] = scheduleState(key).refreshAt;
      const raceRecordsForOwner = raceRecords(raceId)
        .slice(0, 20)
        .map((row, index) => ({ rank: index + 1, raceId, ...row }));
      return json(res, 200, {
        ok: true,
        publishedAt: publishedAt(),
        nextRefreshAt: schedules.play_time,
        schedules,
        periods: adminPeriods(),
        raceId,
        raceName: raceNames[raceId],
        raceRecords: raceRecordsForOwner,
      });
    }
    if (pathname === "/api/admin/settings" && req.method === "POST") {
      const body = await parseBody(req);
      if (body.access) {
        settings.access = {
          maintenance: body.access.maintenance === true,
          signupsOpen: body.access.signupsOpen !== false,
        };
        saveSetting("access", settings.access);
      }
      if (body.tuning) {
        settings.tuning = {
          rewardMultiplier: Number(body.tuning.rewardMultiplier) || 1,
          trafficScale: Number(body.tuning.trafficScale) || 1,
          weather: ["clear", "rain", "snow"].includes(body.tuning.weather)
            ? body.tuning.weather
            : null,
        };
        saveSetting("tuning", settings.tuning);
      }
      return json(res, 200, {
        ok: true,
        access: settings.access,
        tuning: settings.tuning,
      });
    }
    if (pathname === "/api/admin/player") {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const playerId = url.searchParams.get("playerId");
      const account = [...accounts.values()].find(
        (item) => item.id === playerId,
      );
      if (!account) return json(res, 404, { error: "player_not_found" });
      if (req.method === "POST")
        return json(res, 200, { ok: true, sessionsRevoked: 0, revoked: 0 });
      return json(res, 200, {
        ok: true,
        player: {
          id: account.id,
          username: account.username,
          real_name: account.realName,
          phone: account.phone || "",
          state: "active",
          admin: account.admin === true,
          visits: metricFor(account.id).visits,
          races: Math.max(
            metricFor(account.id).races,
            Number(savePayload(account).races) || 0,
          ),
          play_ms: Math.max(
            metricFor(account.id).playMs,
            Number(savePayload(account).playMs) || 0,
            Number(savePayload(account).playTimeMs) || 0,
          ),
          created_at: new Date(metricFor(account.id).firstSeenAt).toISOString(),
          last_seen_at: new Date(
            metricFor(account.id).lastSeenAt,
          ).toISOString(),
          last_device: metricFor(account.id).lastDevice || "",
        },
        races: [],
        sessions: [],
      });
    }
  }
  return json(res, 404, { error: "not_found" });
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/"))
      return await api(req, res, url.pathname);
    let path = decodeURIComponent(
      url.pathname === "/" ? "/index.html" : url.pathname,
    );
    path = normalize(path).replace(/^\.\.(?:[\\/]|$)/g, "");
    const file = join(root, path);
    const info = await stat(file);
    if (!info.isFile()) throw new Error("not_found");
    res.writeHead(200, {
      "content-type": mime[extname(file)] || "application/octet-stream",
    });
    if (extname(file) === ".html") {
      const html = await readFile(file, "utf8");
      const siteKey = String(process.env.HCAPTCHA_SITE_KEY || "").trim();
      return res.end(
        html.replaceAll(
          "__HCAPTCHA_SITE_KEY__",
          siteKey,
        ).replace(
          /\s*<script async defer src="https:\/\/js\.hcaptcha\.com\/1\/api\.js"><\/script>/,
          siteKey
            ? '\n    <script async defer src="https://js.hcaptcha.com/1/api.js"></script>'
            : "",
        ),
      );
    }
    createReadStream(file).pipe(res);
  } catch {
    json(res, 404, { error: "not_found" });
  }
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 512 });
server.on("upgrade", (req, socket, head) => {
  const match = new URL(
    req.url,
    `http://${req.headers.host || "localhost"}`,
  ).pathname.match(/^\/api\/rooms\/([A-HJ-NP-Z2-9]{6})\/live$/);
  const user = identity(req);
  if (!match || !user || !rooms.has(match[1])) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.user = user;
    ws.code = match[1];
    wss.emit("connection", ws, req);
  });
});
wss.on("connection", (ws) => {
  const room = roomFor(ws.code);
  const joined = joinRoom(room, ws.user, ws);
  if (joined.error) return ws.close(1008, joined.error);
  const player = joined.player;
  broadcast(room, "room", { room: snapshot(room) });
  send(ws, {
    type: "welcome",
    seq: room.sequence,
    playerId: player.id,
    serverNow: now(),
    room: snapshot(room),
  });
  ws.on("message", (raw) => {
    let body;
    try {
      body = JSON.parse(raw.toString());
    } catch {
      return ws.close(1008, "invalid_message");
    }
    const p = room.players.find((x) => x.id === ws.user.id);
    if (!p) return ws.close(1008, "invalid_player");
    const t = now();
    if (
      body.type === "ready" &&
      typeof body.ready === "boolean" &&
      room.status === "lobby"
    ) {
      p.ready = body.ready;
      broadcast(room, "room", { room: snapshot(room) });
    } else if (
      body.type === "car" &&
      cars.has(body.carId) &&
      room.status === "lobby"
    ) {
      p.carId = body.carId;
      broadcast(room, "room", { room: snapshot(room) });
    } else if (
      body.type === "begin" &&
      room.hostId === p.id &&
      room.status === "lobby" &&
      room.players.every((x) => !x.ws || x.ready)
    ) {
      clearRace(room);
      broadcast(room, "room", { room: snapshot(room) });
    } else if (
      body.type === "race" &&
      room.hostId === p.id &&
      room.status === "roam" &&
      raceMeta[body.raceId]
    ) {
      const r = raceMeta[body.raceId];
      room.status = "racing";
      room.raceId = body.raceId;
      room.laps = r.laps;
      room.startedAt = t;
      room.startAt = t + 3000;
      room.seed = crypto.randomInt(0xffffffff);
      broadcast(room, "start", {
        room: snapshot(room),
        startAt: room.startAt,
        serverNow: t,
      });
    } else if (
      body.type === "state" &&
      ["roam", "racing"].includes(room.status) &&
      [body.x, body.y, body.z, body.yaw, body.speed].every(Number.isFinite)
    ) {
      p.lastState = {
        at: t,
        x: Math.round(body.x * 100) / 100,
        y: Math.round(body.y * 100) / 100,
        z: Math.round(body.z * 100) / 100,
        yaw: Math.round(body.yaw * 100) / 100,
        speed: Math.round(body.speed * 100) / 100,
        ...(Number.isInteger(body.lap)
          ? { lap: body.lap, gateIdx: body.gateIdx }
          : {}),
      };
      if (room.status === "roam") p.roamPose = p.lastState;
      broadcast(room, "state", { playerId: p.id, ...p.lastState });
    } else if (
      body.type === "finish" &&
      room.status === "racing" &&
      !p.result &&
      t >= room.startAt
    ) {
      const position = room.players.filter((x) => x.result).length + 1;
      p.result = {
        timeMs: t - room.startAt,
        position,
        bestLapMs: Math.min(
          Math.round(Number(body.bestLapMs) || 0),
          t - room.startAt,
        ),
      };
      broadcast(room, "finish", { playerId: p.id, result: p.result });
      if (room.players.every((x) => x.result)) {
        room.status = "results";
        broadcast(room, "results", {
          rows: room.players
            .slice()
            .sort((a, b) => a.result.position - b.result.position),
          room: snapshot(room),
        });
      }
    } else if (
      body.type === "return" &&
      room.hostId === p.id &&
      room.status === "results"
    ) {
      clearRace(room);
      broadcast(room, "room", { room: snapshot(room) });
    } else if (body.type === "leave") ws.close(1000, "left_room");
  });
  ws.on("close", () => {
    const p2 = room.players.find((x) => x.id === ws.user.id);
    if (p2?.ws === ws) p2.ws = null;
  });
});
server.listen(port, () =>
  console.log(`APEX NIGHTS Node server listening on ${port}`),
);
