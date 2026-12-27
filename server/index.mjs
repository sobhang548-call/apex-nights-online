// Module responsibility: HTTP, WebSocket, authentication, leaderboard, and metrics server.
import http from "node:http";
import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import { createGzip, gzipSync } from "node:zlib";
import { stat, readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WebSocketServer } from "ws";
import {
  loadAccounts,
  loadSessions,
  loadSaves,
  loadSettings,
  saveAccount,
  deleteAccount,
  saveSession,
  deleteSession,
  deleteSessionHash,
  saveCareer,
  saveSetting,
  sessionKey,
  loadMetrics,
  saveMetric,
  loadActivityEvents,
  saveActivityEvent,
} from "./persistence.mjs";
import {
  getParkourCourse,
  createParkourEvent,
  tickParkour,
  parkourActiveAttempt,
  recordParkourCheckpoint,
  finishParkourAttempt,
  parkourGateReached,
  rankParkourAttempts,
} from "../src/game/parkour.js";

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
const scryptAsync = promisify(crypto.scrypt);
const withTimeout = async (promise, timeoutMs, fallback) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolveTimeout) => {
        timer = setTimeout(() => resolveTimeout(fallback), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
const raceMeta = {
  dockside: { laps: 1, gateCount: 6, requires: null },
  sunset: { laps: 1, gateCount: 5, requires: "dockside" },
  downtown: { laps: 2, gateCount: 4, requires: "sunset" },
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
// Text the game can wait for over a slow link without losing anything when it
// is compressed. The page pulls dozens of source modules, so the raw bytes
// were a large share of the time between opening the address and driving.
const compressible = new Set([".html", ".js", ".css", ".svg", ".json"]);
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
    const response = await withTimeout(
      fetch("https://hcaptcha.com/siteverify", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: params,
      }),
      8000,
      null,
    );
    if (!response) return { ok: false, error: "hcaptcha_failed" };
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
const appendCookie = (res, value) => {
  const current = res.getHeader("set-cookie");
  res.setHeader(
    "set-cookie",
    current ? [...(Array.isArray(current) ? current : [current]), value] : [value],
  );
};
const browserKey = (req, res) => {
  const existing = cookie(req, "apex_visitor");
  if (existing) return existing;
  const value = crypto.randomUUID();
  appendCookie(res, `apex_visitor=${value}; SameSite=Lax; Path=/; Max-Age=31536000`);
  return value;
};
const identity = (req) => {
  const token = cookie(req, "apex_session");
  return token ? sessions.get(sessionKey(token)) || null : null;
};
const id = () => crypto.randomUUID();
const passwordHash = async (
  password,
  salt = crypto.randomBytes(16).toString("hex"),
) => `${salt}:${(await scryptAsync(password, salt, 32)).toString("hex")}`;
const passwordOk = async (password, stored) => {
  const [salt, hex] = String(stored).split(":");
  if (!salt || !hex) return false;
  const expected = Buffer.from(hex, "hex");
  if (expected.length !== 32) return false;
  return crypto.timingSafeEqual(
    expected,
    await scryptAsync(password, salt, 32),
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
// Signing a player out, suspending them, or a 401 from a heartbeat must also
// close any live room socket: the WebSocket is authorised once at upgrade and
// would otherwise keep sending and receiving after the session was revoked.
function closePlayerSockets(userId) {
  for (const room of rooms.values()) {
    for (const p of room.players) {
      if (p.id === userId && p.ws) {
        try {
          p.ws.close(1008, "session_ended");
        } catch {
          // The socket may already be closing; the close handler clears it.
        }
      }
    }
  }
}
function realtimeConfig() {
  const accountId = String(
    process.env.REALTIMEKIT_ACCOUNT_ID ||
      process.env.CLOUDFLARE_ACCOUNT_ID ||
      process.env.CF_ACCOUNT_ID ||
      "",
  ).trim();
  const appId = String(
    process.env.REALTIMEKIT_APP_ID || process.env.CF_REALTIMEKIT_APP_ID || "",
  ).trim();
  const apiToken = String(
    process.env.REALTIMEKIT_API_TOKEN ||
      process.env.CLOUDFLARE_API_TOKEN ||
      process.env.CF_API_TOKEN ||
      "",
  ).trim();
  const preset = String(
    process.env.REALTIMEKIT_PRESET_NAME || "group_call_host",
  ).trim();
  return accountId && appId && apiToken
    ? { accountId, appId, apiToken, preset }
    : null;
}
async function realtimeRequest(path, config, body) {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/realtime/kit/${config.appId}${path}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("realtime_invalid_response");
  }
  if (!response.ok || data?.success === false)
    throw new Error("realtime_request_failed");
  return data?.result || data;
}
async function ensureVoiceMeeting(room, config) {
  if (room.voiceMeetingId) return room.voiceMeetingId;
  if (!room.voiceMeetingPromise) {
    room.voiceMeetingPromise = realtimeRequest("/meetings", config, {
      title: `APEX NIGHTS room ${room.code}`,
    })
      .then((result) => {
        const meetingId = String(result?.id || result?.meeting_id || "").trim();
        if (!meetingId) throw new Error("realtime_invalid_response");
        room.voiceMeetingId = meetingId;
        return meetingId;
      })
      .finally(() => {
        room.voiceMeetingPromise = null;
      });
  }
  return room.voiceMeetingPromise;
}
async function issueVoiceToken(room, user) {
  const config = realtimeConfig();
  if (!config) return { ok: false, error: "voice_unavailable" };
  try {
    const meetingId = await ensureVoiceMeeting(room, config);
    const expiresOn = new Date(now() + 15 * 60 * 1000).toISOString();
    const result = await realtimeRequest(
      `/meetings/${encodeURIComponent(meetingId)}/participants`,
      config,
      {
        name: String(user.username || "Driver").slice(0, 60),
        preset_name: config.preset,
        custom_participant_id: user.id,
        token: { expires_on: expiresOn },
      },
    );
    const authToken = String(result?.authToken || result?.token || "").trim();
    if (!authToken) return { ok: false, error: "voice_unavailable" };
    return { ok: true, authToken, expiresAt: expiresOn };
  } catch {
    return { ok: false, error: "voice_unavailable" };
  }
}
function requireUser(req, res) {
  const user = identity(req);
  if (!user) {
    json(res, 401, { error: "login_required" });
    return null;
  }
  if (user.state === "suspended") {
    const token = cookie(req, "apex_session");
    if (token) {
      sessions.delete(sessionKey(token));
      deleteSession(token);
    }
    json(res, 403, { error: "account_suspended" });
    return null;
  }
  // Maintenance closes the grid for drivers. The owner and the dashboard keep
  // working so the switch can be turned back off.
  if (settings.access.maintenance === true && user.admin !== true) {
    json(res, 403, { error: "game_closed" });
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
    Date.parse(value) > now() &&
    Date.parse(value) <= now() + 366 * 86400000);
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
    const wonRace =
      payload.raceWins?.[raceId] === true ||
      (Array.isArray(payload.completed) && payload.completed.includes(raceId));
    if (!wonRace) continue;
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
      .slice(0, 10)
      .map((row, index) => ({ rank: index + 1, raceId, ...row }));
  }
  if (board === "parkour") {
    const course = raceId === "jump" ? "jump" : "stunt";
    return parkourRecords(course)
      .slice(0, 10)
      .map((row, index) => ({ rank: index + 1, ...row }));
  }
  return playTimeRows()
    .slice(0, 10)
    .map((row, index) => ({ rank: index + 1, ...row }));
}

function publicBoard(board, raceId = "dockside") {
  maybeRefreshBoards();
  const key = boardKey(board, raceId);
  const state = scheduleState(key);
  const live = liveEntries(board, raceId);
  // A race-records snapshot stores every race separately; fall back to the
  // legacy single list only for dockside snapshots made before that change.
  let snapshotEntries = state.snapshot?.entries?.slice(0, 10) || [];
  if (board === "best_times" && state.snapshot?.races) {
    snapshotEntries = (state.snapshot.races[raceId] || []).slice(0, 10);
  }
  // A published snapshot is the frozen public board, even when it holds fewer
  // than ten entries. The old >=10 threshold meant small boards never froze at
  // all - the schedule ran, but live data kept replacing the published list.
  // Only a snapshot that captured nothing falls back to live.
  const entries =
    state.snapshot && (snapshotEntries.length > 0 || live.length === 0)
      ? snapshotEntries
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
  // The race-records schedule covers every race board. Snapshot each race so
  // one shared list (previously dockside's) cannot leak into the others.
  if (key === "best_times") {
    const races = {};
    for (const id of Object.keys(raceMeta))
      races[id] = liveEntries("best_times", id);
    snapshot.races = races;
  }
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
    .slice(0, 10)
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
function helperMessages(messages, state = "ready") {
  return {
    ok: true,
    state,
    complete: true,
    messages: messages.slice(-12).map((item) => ({
      role: item.role,
      text: String(item.text).slice(0, 4000),
    })),
  };
}
function helperReply(text, history = []) {
  const raw = String(text).trim();
  const q = raw.toLowerCase();
  const previous = [...history]
    .reverse()
    .find((item) => item?.role === "user" && typeof item.text === "string")
    ?.text;
  const followUp = /^(what about|and|how about|why|then|that|it|where|which|can i|what do i do)/.test(q);
  const topic = followUp && previous ? `${previous} ${raw}` : raw;
  const topicQ = topic.toLowerCase();
  if (/who are you|what can you do|help with|know about|chatbot/.test(q))
    return "I’m the APEX NIGHTS game chatbot. I can explain the controls, cars, upgrades, fuel and damage, races, towers, weather, cloud saves, accounts, settings, performance, local split-screen, online rooms, voice, and all four leaderboard types. Ask a follow-up in normal language and I’ll keep the last few messages in this chat; I cannot see private account data or change your game for you.";
  if (/^\s*(thanks|thank you|ok|okay|got it)\b/.test(q))
    return "You’re welcome. If the problem continues, tell me what you were doing, what you expected, and what happened instead, and I’ll continue from this conversation.";
  if (/schedule|refresh|leaderboard|standings/.test(topicQ))
    return "I’m following the leaderboard question. The public boards are frozen snapshots: PLAY TIME ranks total visible play time, RACE RECORDS has a race selector, and TOWER PARKOUR keeps APEX PARKOUR TOWER and SKYLINE TOWER JUMP separate. The owner schedules each board independently with its own SAVE button; after the UTC time arrives, use REFRESH on the public board. The owner’s Yesterday, Last week, Last month, and Last year panels are rolling summaries, not public filters.";
  if (/sign|login|account|password|phone|register|owner/.test(topicQ))
    return "For a new driver, choose CREATE ACCOUNT and enter a driver name, real name, reachable phone number, and an 8–64 character password. For an existing driver, choose SIGN IN; do not register again. A browser keeps one account cache, while cloud career data is separated by the authenticated account. Never put a password, verification code, cookie, token, save data, or personal information in this chat.";
  if (/freeze|fr[iy]z|stuck|crash|tower|parkour|jump/.test(topicQ))
    return "For a tower problem, approach the matching inspection bay from the street side, stop for the vehicle check, and use Interact (F, Enter, or the HUD prompt) after the door opens. If the car locks up, press Reset once and reload before trying again. APEX PARKOUR TOWER has 17 ordered gates and a 90-second limit; SKYLINE TOWER JUMP has 12 ordered gates and a 130-second limit. Career runs reward $20,000 and $25,000 respectively; local split-screen and online parkour use turn-based ordered gates and do not create career rewards or records.";
  if (/lag|fps|slow|stutter|performance|graphics|quality|render scale|shadow/.test(topicQ))
    return "For performance, open SETTINGS → QUALITY & AUDIO. Use PERFORMANCE or BALANCED, lower RENDER SCALE, choose LOW COST shadows and lean effects, and close GPU-heavy tabs. Adaptive Performance adjusts runtime quality automatically. If the screen says SOFTWARE RENDERING, restarting the browser with hardware acceleration enabled is the biggest improvement; report whether lag happens everywhere or only near traffic, towers, or rooms.";
  if (/voice|mic|microphone|mute|deafen|room/.test(topicQ))
    return "Online room voice is optional audio-only voice. Join the microphone explicitly, grant browser permission, then use MUTE or DEAFEN; the game does not record, transcribe, livestream, or create chat history. If voice gets stuck, leave and rejoin the room, and never paste a token or private account detail here.";
  if (/play time|playtime|race record|best time|parkour leaderboard/.test(topicQ))
    return "Play time is counted while the signed-in game tab is visible and sends a heartbeat about every 10 seconds. Race records appear after a valid completed race; parkour records are tracked separately for the two towers. Public boards show their latest published snapshot, while the owner dashboard shows live period totals and can schedule each public board independently.";
  if (/cloud|save|sync|offline|revision|conflict|legacy|another device|autosave/.test(topicQ))
    return "Career progress saves locally first under the signed-in account and uploads in the background. The newest valid save timestamp wins; offline writes retry, and a save conflict is reconciled without erasing newer progress. Graphics, audio, and control preferences stay on the current device. An unclaimed legacy save can be adopted once by the first signed-in driver and is never copied into another account.";
  if (/parkour|tower|split-screen|local multi/.test(topicQ))
    return "There are two tower courses: APEX PARKOUR TOWER and SKYLINE TOWER JUMP. Career tower runs use the marked inspection bay, vehicle check, and Interact; local split-screen supports up to four drivers and the parkour event takes turns in player-number order. Gates must be hit in order, Reset or Forfeit is a DNF, and the lowest completed time wins. Local and online parkour do not pay career rewards or write public records.";
  if (/online|multiplayer|create room|join code|ready|host|p1|countdown|teleport|collision/.test(topicQ))
    return "To play online, enter the APEX TOWER gate, choose READY FOR ONLINE, then Create Room or enter a six-character Join Code. Rooms support up to four drivers; the creator is host/P1, every driver must Ready, and only the host selects a race. The server controls the start countdown and official results. Canceling or a failed connection returns the car to the street; online races have no career payouts or unlocks.";
  if (/weather|overcast|rain|snow|wet road|visibility/.test(topicQ))
    return "Weather cycles between clear, rain, and snow, with overcast before rain or snow. Wet and snowy roads reduce grip and visibility, so brake earlier and steer smoothly. Weather is controlled by the game or owner tuning; there is no player weather selector.";
  if (/control|key|keyboard|controller|gamepad|bind|playstation|ps4|ps5|dualshock|dualsense/.test(topicQ))
    return "Default driving uses W/S/A/D, Space for handbrake, Shift for nitrous, F or Enter to interact, C for camera, R for reset, and M for the map. Q/E shift manual cars; AUTO cars shift automatically. Open SETTINGS → KEYBOARD or CONTROLLER to rebind controls. PS4 and PS5 pads use the browser Gamepad API: connect before loading, press a button to wake it, then check the controller panel.";
  if (/drift|handbrake|nitro|nos|corner|coast|brake/.test(topicQ))
    return "Brake before a corner, tap handbrake to rotate, then countersteer and feed in throttle to hold a drift. Drifting and wheelspin recharge nitrous; lifting off lets the car coast instead of hard-braking. Collisions can break the drift chain, so use clean inputs and repair damage when condition falls.";
  if (/car|fuel|repair|damage|upgrade|tuning|cosmetic|fleet|dealer|motors|manual|automatic|buy|unlock/.test(topicQ))
    return "The starter BAVARIS SP 320 begins your career. APEX GARAGE handles free repairs, upgrades, paint, wheels, wings, underglow, fleet selection, and manual/automatic setup; APEX MOTORS sells additional cars as win locks open. Damage reduces power and grip, condition reaches limp mode at severe damage, and fuel can be refilled at pumps or through the roadside service. Ask for a specific car, upgrade, or tuning explanation and I’ll break it down.";
  if (/city|district|downtown|dockside|sunset|airport|airfield|landmark|fuel station|gas station|navigation|beacon|marker color|apex tower|garage|speed trap|drift zone/.test(topicQ))
    return "The city guide covers Dockside and the Coastline, Sunset District, Downtown, Midtown, Northgate, Foundry, West End, and the Ring Highway. Career races progress Dockside Sprint → Sunset Strip → Downtown Dash → Neon Mile → Harbor GP → Industrial Loop → Coast Run → Zenith Run → Midtown Mayhem → Ring of Fire → King of the City → City Legend. After each prerequisite win, the next race is amber on the map. APEX GARAGE handles repairs, tuning, cosmetics, fleet selection, and fuel; APEX MOTORS is the dealer. The map also marks fuel stations, extra garages, both parkour towers, speed traps, drift zones, airports/airfields, and landmarks. Press M, select a marker, and follow the cyan navigation beacon: amber is available, green is won, grey is locked, and cyan is a free-roam challenge.";
  if (/race|map|traffic|speed trap|drift zone|cash|reward|unlock/.test(topicQ))
    return "Use M or the map to find race markers, the garage, speed traps, drift zones, towers, and landmarks. Completing a race unlocks the next event in this chain: Dockside Sprint → Sunset Strip → Downtown Dash → Neon Mile → Harbor GP → Industrial Loop → Coast Run → Zenith Run → Midtown Mayhem → Ring of Fire → King of the City → City Legend. First place records the public result and earns the main payout, while other finishes do not create a public leaderboard record. Speed traps and drift zones also pay. Race controls lock during countdown and official results arrive after the server confirms the finish.";
  return "I’m here with you. Tell me what you were trying to do, what you expected, what happened instead, and where it happened. I can answer questions about every game system—driving, cars, races, towers, saving, online play, voice, accounts, settings, performance, weather, and leaderboards—and I’ll ask a focused follow-up instead of sending you to a tutorial. Never include passwords, verification codes, cookies, tokens, save contents, or personal data.";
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
    parkour: null,
    parkourSignature: "",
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
  room.parkour = null;
  room.parkourSignature = "";
  for (const p of room.players) {
    p.result = null;
    p.lastState = null;
  }
}
function parkourSignature(event) {
  if (!event) return "none";
  return `${event.phase}:${event.activeIndex}:${event.attempts.map((a) => `${a.status}:${a.checkpoint}:${a.timeMs ?? ""}`).join(",")}`;
}
function broadcastParkour(room) {
  const event = room.parkour;
  if (!event) return;
  const extra = { event };
  if (event.phase === "results")
    extra.ranking = rankParkourAttempts(event).map((attempt) => attempt.playerId);
  broadcast(room, "parkour", extra);
  room.parkourSignature = parkourSignature(event);
}
function tickRoomParkour(room, at = now()) {
  if (!room.parkour) return false;
  const event = room.parkour;
  const before = parkourSignature(event);
  tickParkour(event, at);
  const active = parkourActiveAttempt(event);
  if (event.phase === "running" && active) {
    const player = room.players.find((item) => item.id === active.playerId);
    if (!player?.ws) finishParkourAttempt(event, active.playerId, "disconnect", at);
  }
  const after = parkourSignature(event);
  if (after !== before || after !== room.parkourSignature) {
    broadcastParkour(room);
    return true;
  }
  return false;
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
      voice: { configured: Boolean(realtimeConfig()) },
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
    const visitorKey = browserKey(req, res);
    const captcha = await verifyHCaptcha(body.hcaptchaToken, req);
    if (!captcha.ok) return json(res, 400, { error: captcha.error });
    if (
      pathname === "/api/register" &&
      settings.access.signupsOpen === false
    )
      return json(res, 403, { error: "signups_closed" });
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
    if (
      [...accounts.values()].some(
        (account) =>
          account.state === "suspended" &&
          account.suspendedBrowserKey === visitorKey,
      )
    )
      return json(res, 403, { error: "account_suspended" });
    const key = username.toLowerCase();
    let user = accounts.get(key);
    if (pathname !== "/api/login" && user)
      return json(res, 409, { error: "username_taken" });
    if (
      pathname === "/api/login" &&
      (!user ||
        user.state === "suspended" ||
        !(await passwordOk(password, user.password)))
    )
      return json(res, user?.state === "suspended" ? 403 : 401, {
        error: user?.state === "suspended" ? "account_suspended" : "invalid_credentials",
      });
    // Maintenance closes the grid for drivers but the owner keeps access so the
    // dashboard can switch it back off.
    if (
      pathname === "/api/login" &&
      settings.access.maintenance === true &&
      user?.admin !== true
    )
      return json(res, 403, { error: "game_closed" });
    if (!user) {
      user = {
        id: id(),
        username,
        realName: String(body.realName || username).slice(0, 60),
        phone: pathname === "/api/register" ? phone : "",
        password: await passwordHash(password),
        createdAt: now(),
        admin: pathname === "/api/claim-owner",
        state: "active",
        suspendedBrowserKey: "",
        browserKey: visitorKey,
      };
      accounts.set(key, user);
      saveAccount(key, user);
    }
    user.browserKey = visitorKey;
    saveAccount(key, user);
    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(sessionKey(token), user);
    saveSession(token, user);
    appendCookie(
      res,
      `apex_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`,
    );
    return json(res, 200, {
      user: { id: user.id, username: user.username, admin: user.admin },
      admin: user.admin,
    });
  }
  if (pathname === "/api/update-account" && req.method === "POST") {
    const body = await parseBody(req);
    const currentUsername = String(body.currentUsername || "").trim();
    const currentRealName = String(body.currentRealName || "").trim();
    const currentPhone = String(body.currentPhone || "").trim();
    const password = String(body.password || "");
    const nextUsername = String(body.username || "").trim();
    const nextPhone = String(body.phone || "").trim();
    const user = accounts.get(currentUsername.toLowerCase());
    if (!user || user.state === "suspended" || !(await passwordOk(password, user.password)))
      return json(res, 401, { error: "invalid_credentials" });
    // Compare the "current details" forgivingly: the name lookup is already
    // case-insensitive, real-name spacing/case should not matter, and phone
    // numbers should match on digits (people type spaces/dashes differently).
    // Accounts created through the OWNER tab have no phone on file at all.
    const sameText = (a, b) =>
      String(a || "")
        .trim()
        .replace(/\s+/g, " ")
        .toLowerCase() ===
      String(b || "")
        .trim()
        .replace(/\s+/g, " ")
        .toLowerCase();
    const samePhone = (a, b) =>
      String(a || "").replace(/\D/g, "") ===
      String(b || "").replace(/\D/g, "");
    if (
      !sameText(user.username, currentUsername) ||
      !sameText(user.realName, currentRealName) ||
      !samePhone(user.phone, currentPhone)
    )
      return json(res, 401, { error: "account_details_mismatch" });
    if (!/^[A-Za-z0-9]{3,24}$/.test(nextUsername))
      return json(res, 400, { error: "invalid_username" });
    if (!/^\+?[0-9][0-9 ()-]{6,22}$/.test(nextPhone))
      return json(res, 400, { error: "invalid_phone" });
    const oldKey = user.username.toLowerCase();
    const nextKey = nextUsername.toLowerCase();
    const existing = accounts.get(nextKey);
    if (existing && existing.id !== user.id)
      return json(res, 409, { error: "username_taken" });
    accounts.delete(oldKey);
    user.username = nextUsername;
    user.phone = nextPhone;
    accounts.set(nextKey, user);
    if (oldKey !== nextKey) deleteAccount(oldKey);
    saveAccount(nextKey, user);
    for (const room of rooms.values()) {
      const player = room.players.find((item) => item.id === user.id);
      if (player) {
        player.username = user.username;
        broadcast(room, "room", { room });
      }
    }
    return json(res, 200, { user: { id: user.id, username: user.username, admin: user.admin } });
  }
  if (pathname === "/api/logout") {
    const token = cookie(req, "apex_session");
    if (token) {
      sessions.delete(sessionKey(token));
      deleteSession(token);
    }
    appendCookie(
      res,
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
          text: "The APEX NIGHTS game chatbot is ready. Ask questions in your own words and ask follow-ups about accounts, saving, controls, cars, races, towers, parkour, local split-screen, online rooms, voice, performance, settings, weather, or leaderboards. I remember the last few messages in this chat.",
        },
      ]),
    );
  if (pathname === "/api/helper/message" && req.method === "POST") {
    const body = await parseBody(req);
    const text = String(body.text || "")
      .trim()
      .slice(0, 4000);
    const requestId = String(body.requestId || "");
    const history = Array.isArray(body.history)
      ? body.history
          .filter(
            (item) =>
              item &&
              ["user", "assistant"].includes(item.role) &&
              typeof item.text === "string",
          )
          .slice(-8)
          .map((item) => ({ role: item.role, text: item.text.slice(0, 1200) }))
      : [];
    if (!text || !requestId) return json(res, 400, { error: "invalid_input" });
    const messages = [
      ...history,
      { role: "user", text },
      { role: "assistant", text: helperReply(text, history) },
    ];
    return json(res, 200, {
      ok: true,
      state: "completed",
      complete: true,
      requestId,
      messages: messages.slice(-12),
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
  // Visitor counting must work before sign-in: the gate screen is exactly when
  // an anonymous visitor's first page view happens. This used to sit below the
  // requireUser gate, so no visitor metric was ever created.
  if (pathname === "/api/visit" || pathname === "/api/client-error") {
    if (pathname === "/api/client-error")
      return json(res, 200, { ok: true, rows: [] });
    const body = await parseBody(req);
    const visitor = identity(req);
    const key = browserKey(req, res);
    touchMetric(
      visitor ? visitor.id : key,
      visitor ? "player" : "visitor",
      body,
      true,
    );
    return json(res, 200, { ok: true });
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
    payload.races = Math.max(0, Number(payload.races) || 0) + 1;
    if (Number(body.position) === 1) {
      if (
        !Number.isFinite(payload.best[raceId]) ||
        seconds < payload.best[raceId]
      )
        payload.best[raceId] = seconds;
      payload.raceWins = { ...(payload.raceWins || {}), [raceId]: true };
      payload.wins = Math.max(0, Number(payload.wins) || 0) + 1;
    }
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
  const voiceMatch = pathname.match(/^\/api\/rooms\/([A-HJ-NP-Z2-9]{6})\/voice$/);
  if (voiceMatch && req.method === "POST") {
    const room = roomFor(voiceMatch[1]);
    if (!room) return json(res, 404, { error: "room_closed" });
    if (!room.players.some((player) => player.id === user.id))
      return json(res, 403, { error: "voice_forbidden" });
    const result = await issueVoiceToken(room, user);
    return result.ok
      ? json(res, 200, result)
      : json(res, 503, { error: result.error });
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
      const seenWithin = (ms) => {
        const cutoff = now() - ms;
        let count = 0;
        for (const account of accounts.values()) {
          const seen = metrics.get(account.id)?.lastSeenAt;
          if (seen && seen >= cutoff) count++;
        }
        return count;
      };
      return json(res, 200, {
        ok: true,
        playersTotal: accounts.size,
        playersLast24h: seenWithin(86400000),
        playersLast7d: seenWithin(7 * 86400000),
        visitorsTotal: all.filter((m) => m.visitorKey).length,
        visitorsUnlinked: all.filter((m) => m.visitorKey && !m.playerId).length,
        visitorsUnlinkedLast24h: all.filter(
          (m) => m.visitorKey && now() - m.lastSeenAt < 86400000,
        ).length,
      });
    }
    if (pathname === "/api/admin/players") {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const sortBy =
        url.searchParams.get("sort") === "newest" ? "newest" : "last_seen";
      const requested = Number(url.searchParams.get("limit"));
      const limit = Number.isFinite(requested)
        ? Math.min(200, Math.max(1, Math.trunc(requested)))
        : 200;
      const seenAt = (account) =>
        metrics.get(account.id)?.lastSeenAt ?? account.createdAt ?? 0;
      const sorted = [...accounts.values()].sort(
        (a, b) =>
          (sortBy === "newest"
            ? (b.createdAt ?? 0) - (a.createdAt ?? 0)
            : seenAt(b) - seenAt(a)) ||
          String(a.username).localeCompare(String(b.username)),
      );
      return json(res, 200, {
        ok: true,
        items: sorted.slice(0, limit).map((account) => {
          // Read-only: do not fabricate a metric/timestamp by opening the
          // dashboard for an account that has never played.
          const metric = metrics.get(account.id);
          const payload = savePayload(account);
          return {
            id: account.id,
            username: account.username,
            real_name: account.realName,
            phone: account.phone || "",
            state: account.state === "suspended" ? "suspended" : "active",
            admin: account.admin === true,
            visits: metric?.visits ?? 0,
            races: Math.max(metric?.races ?? 0, Number(payload.races) || 0),
            play_ms: Math.max(
              metric?.playMs ?? 0,
              Number(payload.playMs) || 0,
              Number(payload.playTimeMs) || 0,
            ),
            last_seen_at: new Date(
              metric?.lastSeenAt ?? account.createdAt ?? now(),
            ).toISOString(),
          };
        }),
        total: accounts.size,
      });
    }
    if (pathname === "/api/admin/visitors") {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const requested = Number(url.searchParams.get("limit"));
      const limit = Number.isFinite(requested)
        ? Math.min(200, Math.max(1, Math.trunc(requested)))
        : 200;
      const all = [...metrics.values()].filter((m) => m.visitorKey);
      const items = all.slice(0, limit).map((m) => ({
        visitor_key: m.visitorKey,
        player_id: m.playerId,
        visits: m.visits,
        first_seen_at: new Date(m.firstSeenAt).toISOString(),
        last_seen_at: new Date(m.lastSeenAt).toISOString(),
        last_device: m.lastDevice,
      }));
      return json(res, 200, { ok: true, items, total: all.length });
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
        if (!key) return json(res, 400, { error: "invalid_input" });
        if (body.action === "publish") {
          refreshBoard(key, key === "parkour_jump" ? "jump" : "dockside");
        } else {
          if (
            (body.action !== undefined && body.action !== "schedule") ||
            !validSchedule(body.refreshAt ?? null)
          )
            return json(res, 400, { error: "invalid_input" });
          const state = scheduleState(key);
          state.refreshAt = body.refreshAt || null;
          saveBoardState(key, state);
        }
      }
      const schedules = {};
      for (const key of BOARD_KEYS)
        schedules[key] = scheduleState(key).refreshAt;
      const publishedStamps = BOARD_KEYS.map(
        (key) => scheduleState(key).snapshot?.publishedAt,
      ).filter(Boolean);
      const lastPublished = publishedStamps.sort().at(-1) || null;
      const raceRecordsForOwner = raceRecords(raceId)
        .slice(0, 10)
        .map((row, index) => ({ rank: index + 1, raceId, ...row }));
      // The header "next refresh" is the earliest pending schedule across all
      // boards, not just Play Time's.
      const nextRefresh = Object.values(schedules)
        .filter(Boolean)
        .sort()[0] || null;
      return json(res, 200, {
        ok: true,
        publishedAt: lastPublished,
        nextRefreshAt: nextRefresh,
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
        // Number(...) || 1 turned a deliberate 0 into 1. Clamp to the same
        // ranges the dashboard inputs advertise and keep a real zero.
        const bounded = (value, min, max, fallback) => {
          const n = Number(value);
          return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
        };
        settings.tuning = {
          rewardMultiplier: bounded(body.tuning.rewardMultiplier, 0, 5, 1),
          trafficScale: bounded(body.tuning.trafficScale, 0, 2, 1),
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
      // The dashboard POSTs the player id in the JSON body; older direct calls
      // put it in the query string. Accept either so the row actions work.
      const body = req.method === "POST" ? await parseBody(req) : null;
      const playerId =
        (body && typeof body.playerId === "string" && body.playerId) ||
        url.searchParams.get("playerId");
      const account = [...accounts.values()].find(
        (item) => item.id === playerId,
      );
      if (!account) return json(res, 404, { error: "player_not_found" });
      if (req.method === "POST") {
        const action = body.action;
        if (!["suspend", "reinstate", "signout"].includes(action))
          return json(res, 400, { error: "invalid_state" });
        if (account.admin === true)
          return json(res, 403, { error: "owner_protected" });
        let sessionsRevoked = 0;
        for (const [key, sessionUser] of sessions) {
          if (sessionUser.id !== account.id) continue;
          sessions.delete(key);
          deleteSessionHash(key);
          sessionsRevoked++;
        }
        if (sessionsRevoked > 0) closePlayerSockets(account.id);
        if (action === "suspend") {
          account.state = "suspended";
          account.suspendedBrowserKey = account.browserKey || "";
        } else if (action === "reinstate") {
          account.state = "active";
          account.suspendedBrowserKey = "";
        }
        saveAccount(account.username.toLowerCase(), account);
        return json(res, 200, {
          ok: true,
          state: account.state,
          sessionsRevoked,
          revoked: sessionsRevoked,
        });
      }
      return json(res, 200, {
        ok: true,
        player: {
          id: account.id,
          username: account.username,
          real_name: account.realName,
          phone: account.phone || "",
          state: account.state === "suspended" ? "suspended" : "active",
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
    const ext = extname(file);
    const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    const acceptsGzip = /\bgzip\b/.test(
      String(req.headers["accept-encoding"] || ""),
    );
    const compress = compressible.has(ext);
    const headers = {
      "content-type": mime[ext] || "application/octet-stream",
      etag,
      // The browser keeps the file but asks once per load: an unchanged file
      // answers 304 with no body, and a new deploy is seen at once.
      "cache-control": "no-cache",
    };
    if (compress) headers.vary = "Accept-Encoding";
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    if (ext === ".html") {
      let html = await readFile(file, "utf8");
      const siteKey = String(process.env.HCAPTCHA_SITE_KEY || "").trim();
      html = html
        .replaceAll(
          "__HCAPTCHA_SITE_KEY__",
          siteKey,
        )
        .replace(
          /\s*<script async defer src="https:\/\/js\.hcaptcha\.com\/1\/api\.js"><\/script>/,
          siteKey
            ? '\n    <script async defer src="https://js.hcaptcha.com/1/api.js"></script>'
            : "",
        );
      if (acceptsGzip) {
        headers["content-encoding"] = "gzip";
        res.writeHead(200, headers);
        return res.end(gzipSync(html));
      }
      res.writeHead(200, headers);
      return res.end(html);
    }
    const stream = createReadStream(file);
    stream.on("error", () => res.destroy());
    if (compress && acceptsGzip) {
      headers["content-encoding"] = "gzip";
      res.writeHead(200, headers);
      stream.pipe(createGzip()).pipe(res);
      return;
    }
    res.writeHead(200, headers);
    stream.pipe(res);
  } catch {
    json(res, 404, { error: "not_found" });
  }
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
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
      body.type === "voice" &&
      typeof body.to === "string" &&
      body.to !== p.id &&
      body.to.length <= 96 &&
      body.signal &&
      ["offer", "answer", "ice"].includes(body.signal.type) &&
      Object.keys(body.signal).length <= 5 &&
      JSON.stringify(body.signal).length <= 60000
    ) {
      const target = room.players.find((x) => x.id === body.to && x.ws);
      if (target) send(target.ws, { type: "voice", from: p.id, signal: body.signal });
    } else if (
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
      body.type === "parkour" &&
      room.hostId === p.id &&
      room.status === "roam" &&
      !room.parkour &&
      getParkourCourse(body.courseId) &&
      room.players.length >= 2 &&
      room.players.every((x) => x.ws)
    ) {
      room.parkour = createParkourEvent(
        body.courseId,
        room.players.map((item) => ({ id: item.id, number: item.number })),
        t,
        { unlimited: true },
      );
      room.parkourSignature = "";
      broadcastParkour(room);
    } else if (
      body.type === "parkourCheckpoint" &&
      room.parkour &&
      room.parkour.phase === "running" &&
      parkourActiveAttempt(room.parkour)?.playerId === p.id &&
      Number.isSafeInteger(body.index)
    ) {
      tickRoomParkour(room, t);
      const event = room.parkour;
      const active = parkourActiveAttempt(event);
      const course = getParkourCourse(event.courseId);
      const gate = course?.gates[body.index];
      const state = p.lastState;
      if (
        active?.playerId === p.id &&
        gate &&
        state &&
        parkourGateReached(
          course,
          body.index,
          state.x,
          state.y,
          state.z,
          course.gateRadius,
        )
      ) {
        recordParkourCheckpoint(event, p.id, body.index, t);
        tickRoomParkour(room, t);
        if (event.phase === "results") broadcastParkour(room);
        else if (room.parkourSignature !== parkourSignature(event))
          broadcastParkour(room);
      }
    } else if (
      body.type === "parkourForfeit" &&
      room.parkour &&
      ["countdown", "running"].includes(room.parkour.phase) &&
      parkourActiveAttempt(room.parkour)?.playerId === p.id
    ) {
      finishParkourAttempt(room.parkour, p.id, "forfeit", t);
      tickRoomParkour(room, t);
      broadcastParkour(room);
    } else if (
      body.type === "parkourReturn" &&
      room.hostId === p.id &&
      room.parkour?.phase === "results"
    ) {
      room.parkour = null;
      room.parkourSignature = "";
      broadcast(room, "parkour", { event: null });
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
const parkourTicker = setInterval(() => {
  for (const room of rooms.values()) tickRoomParkour(room);
}, 100);
parkourTicker.unref?.();
// Scheduled leaderboard refreshes must fire on time even when nobody is
// reading a board. maybeRefreshBoards() is also called on reads; this ticker
// is what makes a due schedule actually settle in the background.
const boardTicker = setInterval(() => {
  try {
    maybeRefreshBoards();
  } catch (error) {
    // A failed board refresh must not take the server down; retry next tick.
    console.error("Scheduled leaderboard refresh failed", error);
  }
}, 30000);
boardTicker.unref?.();
server.listen(port, () =>
  console.log(`APEX NIGHTS Node server listening on ${port}`),
);
