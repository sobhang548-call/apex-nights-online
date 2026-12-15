// Module responsibility: safe client-error reporting and redaction.
import { request } from "./portal-api.js";

const VERSION = "2.3.0";
const MAX_REPORTS = 5;
const MIN_INTERVAL_MS = 10000;
const FRAME =
  /^(?:src|vendor)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.js:([1-9][0-9]{0,5}):([1-9][0-9]{0,4})$/;
let reports = 0;
let lastReport = 0;

function errorName(error) {
  return typeof error?.name === "string" &&
    /^[A-Za-z][A-Za-z0-9 _-]{0,79}$/.test(error.name)
    ? error.name
    : "Error";
}

function stackFrames(error) {
  if (typeof error?.stack !== "string") return [];
  const frames = [];
  for (const line of error.stack.split("\n").slice(1)) {
    const location = line.match(/(https?:\/\/[^\s)]+):(\d+):(\d+)\)?$/);
    if (!location) continue;
    let url;
    try {
      url = new URL(location[1]);
    } catch {
      continue;
    }
    if (url.origin !== window.location.origin || url.search || url.hash)
      continue;
    const frame = `${url.pathname.slice(1)}:${location[2]}:${location[3]}`;
    const match = FRAME.exec(frame);
    if (!match || Number(match[1]) > 1000000 || Number(match[2]) > 65535)
      continue;
    frames.push(frame);
    if (frames.length === 8) break;
  }
  return frames;
}

function currentScreen() {
  const gate = document.getElementById("authGate");
  return gate && !gate.classList.contains("hidden") ? "gate" : "game";
}

export async function reportClientError(error, screen = currentScreen()) {
  if (reports >= MAX_REPORTS || Date.now() - lastReport < MIN_INTERVAL_MS)
    return false;
  reports += 1;
  lastReport = Date.now();
  try {
    const raw = String(error?.message ?? error).slice(0, 4000);
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(raw),
    );
    const messageHash = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    const body = {
      name: errorName(error),
      messageHash,
      stack: stackFrames(error),
      screen: ["gate", "loading", "game", "menu", "boot"].includes(screen)
        ? screen
        : "game",
      version: VERSION,
    };
    const out = await request("/api/client-error", body, { keepalive: true });
    return out.ok;
  } catch {
    return false;
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("error", (event) => {
    if (event.error) void reportClientError(event.error);
  });
  window.addEventListener("unhandledrejection", (event) => {
    void reportClientError(event.reason);
  });
}
