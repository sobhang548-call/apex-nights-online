// Module responsibility: browser authentication gate and session lifecycle callbacks.
import { isUser, MESSAGES, request } from "./portal-api.js";
import { toggleHelper } from "./helper.js";

export const portalTuning = {
  rewardMultiplier: 1,
  trafficScale: 1,
  weather: null,
};
export let player = null;
let mode = "signin";
let heartbeatTimer = null;
let heartbeatLastAt = 0;
// Keep the dashboard and public play-time board responsive without increasing
// the amount of data recorded: the server still bounds every heartbeat delta.
const HEARTBEAT_MS = 10_000;
const MAX_HEARTBEAT_MS = 120_000;

const $ = (id) => document.getElementById(id);
const captchaToken = () => {
  const widget = $("gateHcaptcha");
  return widget?.dataset.sitekey &&
    widget.dataset.sitekey !== "__HCAPTCHA_SITE_KEY__"
    ? globalThis.hcaptcha?.getResponse?.(widget) || ""
    : "";
};
const bounded = (value, min, max, fallback) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(Math.max(value, min), max)
    : fallback;

function applyTuning(raw) {
  if (!raw || typeof raw !== "object") return;
  portalTuning.rewardMultiplier = bounded(raw.rewardMultiplier, 0, 5, 1);
  portalTuning.trafficScale = bounded(raw.trafficScale, 0, 2, 1);
  portalTuning.weather = ["clear", "rain", "snow"].includes(raw.weather)
    ? raw.weather
    : null;
}

function setMessage(text, kind = "") {
  const node = $("gateMsg");
  if (!node) return;
  node.textContent = text || "";
  node.classList.toggle("is-bad", kind === "bad");
  node.classList.toggle("is-good", kind === "good");
}

function setMode(next) {
  mode = next;
  for (const tab of [$("tabSignIn"), $("tabJoin"), $("tabEdit"), $("tabOwner")]) {
    if (!tab) continue;
    const selected = tab.dataset.mode === mode;
    tab.classList.toggle("is-on", selected);
    tab.setAttribute("aria-selected", selected ? "true" : "false");
  }
  $("gateRealField")?.classList.toggle("hidden", !["join", "owner"].includes(mode));
  $("gateNewUserField")?.classList.toggle("hidden", mode !== "edit");
  $("gatePhoneField")?.classList.toggle("hidden", mode !== "join");
  $("gateEditIntro")?.classList.toggle("hidden", mode !== "edit");
  $("gateCurrentRealField")?.classList.toggle("hidden", mode !== "edit");
  $("gateCurrentPhoneField")?.classList.toggle("hidden", mode !== "edit");
  $("gateNewPhoneField")?.classList.toggle("hidden", mode !== "edit");
  const label = $("gateSubmitLabel");
  if (label)
    label.textContent =
      mode === "signin"
        ? "SIGN IN"
        : mode === "join"
          ? "CREATE ACCOUNT"
          : mode === "edit"
            ? "SAVE ACCOUNT"
            : "CLAIM OWNER SEAT";
}

function heartbeatPayload(event = "heartbeat") {
  const now = Date.now();
  const playMs =
    heartbeatLastAt > 0 && document.visibilityState !== "hidden"
      ? Math.min(MAX_HEARTBEAT_MS, Math.max(0, now - heartbeatLastAt))
      : 0;
  heartbeatLastAt = now;
  return { event, playMs, device: navigator.userAgent.slice(0, 120) };
}

function sendHeartbeat(event = "heartbeat", options) {
  if (!player) return;
  void request("/api/ping", heartbeatPayload(event), options);
}

function startHeartbeat() {
  if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
  heartbeatLastAt = Date.now();
  sendHeartbeat("enter");
  heartbeatTimer = setInterval(() => {
    if (document.visibilityState !== "hidden") sendHeartbeat();
    else heartbeatLastAt = Date.now();
  }, HEARTBEAT_MS);
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState !== "hidden") heartbeatLastAt = Date.now();
    },
    { passive: true },
  );
  globalThis.addEventListener?.(
    "pagehide",
    () => sendHeartbeat("leave", { keepalive: true }),
    { once: true },
  );
}

async function authenticate(input) {
  const path =
    input.mode === "join"
      ? "/api/register"
      : input.mode === "owner"
        ? "/api/claim-owner"
        : input.mode === "edit"
          ? "/api/update-account"
          : "/api/login";
  const body = input.mode === "edit"
    ? { currentUsername: input.currentUsername, currentRealName: input.currentRealName, currentPhone: input.currentPhone, password: input.password, username: input.username, phone: input.phone }
    : { username: input.username, password: input.password };
  const token = captchaToken();
  if (token) body.hcaptchaToken = token;
  if (input.mode !== "signin" && input.mode !== "edit") body.realName = input.realName;
  if (input.mode === "join") body.phone = input.phone;
  const out = await request(path, body);
  try {
    globalThis.hcaptcha?.reset?.();
  } catch {
    // A captcha widget that is unavailable must not strand the account gate.
  }
  if (!out.ok) return out;
  if (!isUser(out.data.user)) return { ok: false, message: MESSAGES.server };
  const admin = out.data.admin === true || out.data.user.admin === true;
  if (input.mode === "owner" && !admin)
    return { ok: false, message: MESSAGES.owner_claimed };
  return {
    ok: true,
    user: { id: out.data.user.id, username: out.data.user.username, admin },
  };
}

export async function gate() {
  const gate = $("authGate");
  const form = $("gateForm");
  const submit = $("gateSubmit");
  const label = $("gateSubmitLabel");
  const user = $("gateUser");
  const newUser = $("gateNewUser");
  const pass = $("gatePass");
  const real = $("gateReal");
  const phone = $("gatePhone");
  const currentReal = $("gateCurrentReal");
  const currentPhone = $("gateCurrentPhone");
  const newPhone = $("gateNewPhone");
  const count = $("gateCount");
  if (!gate || !form || !user || !pass)
    throw new Error("Open account gate markup is missing.");
  $("gateHelp")?.addEventListener("click", () => toggleHelper());

  gate.classList.remove("hidden");
  const captcha = $("gateHcaptcha");
  if (
    !captcha?.dataset.sitekey ||
    captcha.dataset.sitekey === "__HCAPTCHA_SITE_KEY__"
  )
    captcha?.classList.add("hidden");
  setMode("signin");
  const statusPromise = request("/api/status");
  // Record this page open for the owner's visitor board. Anonymous opens count
  // as visitors; a signed-in session counts to that player.
  void request("/api/visit", {});

  for (const tab of [$("tabSignIn"), $("tabJoin"), $("tabEdit"), $("tabOwner")]) {
    tab?.addEventListener("click", () => {
      setMode(tab.dataset.mode);
      setMessage("");
    });
  }

  const authPromise = new Promise((resolve) => {
    form.addEventListener(
      "submit",
      async (event) => {
        event.preventDefault();
        const username = user.value.trim();
        const password = pass.value;
        const realName = real?.value.trim() || "";
        const phoneNumber = phone?.value.trim() || "";
        if (!username || !password)
          return setMessage("Enter your name and password.", "bad");
        if (
          mode !== "signin" && mode !== "edit" &&
          (username.length < 3 || username.length > 24 || realName.length < 2)
        ) {
          return setMessage("Enter a valid driver name and real name.", "bad");
        }
        if (mode === "edit") {
          const nextPhone = newPhone?.value.trim() || "";
          // Accounts created through the OWNER tab have no phone on file, so
          // the current-phone field may be left empty for them. The server
          // compares whatever is entered against the stored value.
          if (!currentReal?.value.trim() || !/^\+?[0-9][0-9 ()-]{6,22}$/.test(nextPhone))
            return setMessage("Enter your current real name and a valid new phone number.", "bad");
        }
        if (mode === "join" && !/^\+?[0-9][0-9 ()-]{6,22}$/.test(phoneNumber)) {
          return setMessage(
            "Enter a valid phone number, including the country code when possible.",
            "bad",
          );
        }
        submit.disabled = true;
        if (label) label.textContent = "WORKING…";
        let out;
        try {
          out = await authenticate({
            mode,
            username: mode === "edit" ? newUser.value.trim() : username,
            password,
            realName,
            phone: mode === "edit" ? newPhone.value.trim() : phoneNumber,
            currentUsername: user.value.trim(),
            currentRealName: currentReal?.value.trim() || "",
            currentPhone: currentPhone?.value.trim() || "",
          });
        } catch {
          out = { ok: false, code: "network", message: MESSAGES.network };
        } finally {
          pass.value = "";
          submit.disabled = false;
          setMode(mode);
        }
        if (!out?.ok)
          return setMessage(
            out?.message || MESSAGES[out?.code] || MESSAGES.server,
            "bad",
          );
        if (mode === "edit") {
          setMessage("Account information updated. Sign in with the new driver name.", "good");
          form.reset();
          setMode("signin");
          return;
        }
        player = out.user;
        startHeartbeat();
        gate.classList.add("hidden");
        $("loading")?.classList.remove("hidden");
        setMessage("Welcome to the grid.", "good");
        resolve(player);
      },
      { once: false },
    );
  });
  const status = await statusPromise;
  if (status.ok) {
    applyTuning(status.data.tuning);
    if (count)
      count.textContent = Number.isSafeInteger(status.data.playersTotal)
        ? `${status.data.playersTotal.toLocaleString("en-US")} drivers registered`
        : "Create an account to keep your career.";
    if ($("tabJoin"))
      $("tabJoin").hidden = status.data.access?.signupsOpen === false;
    if ($("tabOwner"))
      $("tabOwner").hidden = status.data.ownerClaimed !== false;
  }
  return authPromise;
}

export function onSessionEnd() {}
export function onTuningChange() {}
export function currentPlayer() {
  return player;
}
export function reportRace(runMs, raceId, position) {
  if (!player || !Number.isSafeInteger(runMs) || typeof raceId !== "string")
    return;
  void request("/api/race", {
    runMs: Math.max(1000, Math.min(3600000, runMs)),
    raceId: raceId.slice(0, 40),
    position: Number.isSafeInteger(position)
      ? Math.max(0, Math.min(64, position))
      : 0,
  });
}

export function reportParkour(runMs, course) {
  if (!player || !Number.isFinite(runMs) || !["stunt", "jump"].includes(course))
    return;
  void request("/api/parkour", {
    runMs: Math.max(1000, Math.min(3600000, Math.round(runMs * 1000))),
    course,
  });
}
