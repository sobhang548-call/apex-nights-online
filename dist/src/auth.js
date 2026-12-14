// The account portal. Nothing in the game boots until this app's own session is
// verified, which also keeps the renderer, the city build and the whole post
// chain off the critical path while a driver is still typing their name.
//
// There is no automatic sign-in: a cookie left over from a previous visit is never
// enough on its own. The driver types their name and password every time they
// arrive, and the server checks the session that login produced.
//
// All identity decisions happen server-side against the session digest in the
// database; nothing in this file is a trusted gate on its own.

import { isUser, MESSAGES, request } from './portal-api.js';
import { accountAction, TurnstileGate } from './turnstile.js';
let helperModule;
function mountHelper() {
  document.getElementById('gateHelp')?.addEventListener('click', async () => {
    const button = document.getElementById('gateHelp');
    button.disabled = true;
    try {
      helperModule ||= await import('./helper.js');
      if (!gateEl.classList.contains('hidden')) helperModule.toggleHelper();
    } catch {
      say('Help could not load. Please try again.', 'bad');
    } finally {
      button.disabled = false;
    }
  });
}

const el = (id) => document.getElementById(id);

// The owner's live game control, read from /api/status before anything renders.
// These are the shipped values, so a site with no settings at all plays exactly
// as it did before the control existed.
export const portalTuning = { rewardMultiplier: 1, trafficScale: 1, weather: null };

const DASHBOARD = './admin.html';
// ?testdrive=1 is the only way the owner account gets into the game: the
// dashboard's TEST DRIVE button is what sets it.
const testDrive = new URLSearchParams(window.location.search).get('testdrive') === '1';

let gateEl, formEl, userEl, passEl, msgEl, retryEl, submitEl, submitLabel, countEl, ownerTab, joinTab;
let realField, realEl;
let askEl, askText, askYesEl, askNoEl;
let mode = 'signin';
let challenge = null;
let pending = null;
let heartbeat = null;
let player = null;
let sessionTickAt = 0;
// One account per browser: the names this browser already holds, and the form
// payload waiting behind the ask. The password field is cleared on submit, so the
// held object is the only copy — it lives in memory and never reaches storage.
let linked = [];
let linkedAt = 0;
let held = null;

function say(text, kind) {
  if (!msgEl) return;
  msgEl.textContent = text || '';
  msgEl.classList.toggle('is-bad', kind === 'bad');
  msgEl.classList.toggle('is-good', kind === 'good');
  if (retryEl) retryEl.classList.toggle('hidden', kind !== 'retry');
}

const namesFor = (list, max = 2) => {
  const shown = list.slice(0, max).map((name) => `"${name}"`).join(', ');
  return list.length > max ? `${shown} +${list.length - max} more` : shown;
};

function hideAsk() {
  held = null;
  if (askEl) askEl.classList.add('hidden');
}

function showAsk(accounts, nextName) {
  if (!askEl || !askText) return;
  if (accounts.length === 0) {
    askText.textContent = `This browser already holds an account. Creating "${nextName}" deletes it — `
      + 'laps, play time and history go with it. Continue?';
  } else {
    const many = accounts.length > 1;
    askText.textContent = `This browser already holds ${many ? 'the accounts ' : 'the account '}`
      + `${namesFor(accounts)}. Creating "${nextName}" deletes ${many ? 'them' : 'it'} — laps, `
      + `play time and history go with ${many ? 'them' : 'it'}. Continue?`;
  }
  askEl.classList.remove('hidden');
}

// Read once per tab switch, not once per keystroke: this is the check that lets the
// ask appear before anything is submitted.
async function checkBrowser() {
  if (linked.length > 0 && Date.now() - linkedAt < 60000) return;
  const out = await request('/api/account/browser');
  if (!out.ok) return;
  linked = Array.isArray(out.data.accounts) ? out.data.accounts.filter((name) => typeof name === 'string') : [];
  linkedAt = Date.now();
}

function labelFor(kind) {
  return kind === 'signin' ? 'SIGN IN' : kind === 'join' ? 'CREATE ACCOUNT' : 'CLAIM OWNER SEAT';
}

// A new driver name is letters and digits only, and the field enforces that while
// they type instead of after. Signing in keeps whatever spelling the account was
// created with, including the names that predate the rule.
const alnumOnly = () => {
  if (mode === 'signin' || !userEl || userEl.dataset.clean !== 'alnum') return;
  const kept = userEl.value.replace(/[^A-Za-z0-9]/g, '');
  if (kept !== userEl.value) userEl.value = kept;
};

function setBusy(busy) {
  if (!submitEl) return;
  submitEl.disabled = busy;
  submitLabel.textContent = busy ? 'WORKING…' : labelFor(mode);
}

function setMode(next) {
  mode = next;
  for (const tab of [el('tabSignIn'), el('tabJoin'), el('tabOwner')]) {
    if (!tab) continue;
    const on = tab.dataset.mode === mode;
    tab.classList.toggle('is-on', on);
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
  }
  if (passEl) {
    passEl.autocomplete = mode === 'signin' ? 'current-password' : 'new-password';
    passEl.placeholder = mode === 'signin' ? 'your password' : 'at least 8 characters';
    passEl.value = '';
  }
  // Only a new account can supply a real name, so signing in never shows the slot.
  if (realField) realField.classList.toggle('hidden', mode === 'signin');
  if (realEl && mode === 'signin') realEl.value = '';
  alnumOnly();
  setBusy(false);
  void challenge?.use(accountAction(mode)).catch(() => {});
}

function deliver(payload) {
  const resolve = pending;
  pending = null;
  if (resolve) resolve(payload);
}

function waitSubmit() {
  return new Promise((resolve) => { pending = resolve; });
}

function bind() {
  gateEl = el('authGate');
  formEl = el('gateForm');
  userEl = el('gateUser');
  passEl = el('gatePass');
  msgEl = el('gateMsg');
  retryEl = el('gateRetry');
  submitEl = el('gateSubmit');
  submitLabel = el('gateSubmitLabel');
  countEl = el('gateCount');
  ownerTab = el('tabOwner');
  joinTab = el('tabJoin');
  realField = el('gateRealField');
  realEl = el('gateReal');
  askEl = el('gateAsk');
  askText = el('gateAskText');
  askYesEl = el('gateAskYes');
  askNoEl = el('gateAskNo');
  if (!gateEl || !formEl || !el('gateTurnstile') || !el('turnstileScript')) {
    throw new Error('Account gate markup is missing.');
  }
  challenge = new TurnstileGate({
    container: el('gateTurnstile'),
    script: el('turnstileScript'),
    onError: () => say('The security check could not load. Check your connection and reload.', 'bad'),
  });
  userEl?.addEventListener('input', alnumOnly);

  formEl.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!pending) return;
    const username = (userEl.value || '').trim();
    const password = passEl.value || '';
    if (!username || !password) {
      say('Enter your name and password.', 'bad');
      return;
    }
    // Both of these are checked by the server as well; here they only stop a driver
    // from submitting a form that was already going to be refused.
    if (mode !== 'signin') {
      if (username.length < 3 || username.length > 24) {
        say('Driver names are 3 to 24 characters.', 'bad');
        return;
      }
      const realName = (realEl?.value || '').trim();
      if (realName.length < 2) {
        say('Your real name is required — it is what the roster lists.', 'bad');
        realEl?.focus();
        return;
      }
    }
    if (!challenge?.token) {
      say('Complete the security check, then try again.', 'bad');
      return;
    }
    // The password never stays in the field once it has been handed over.
    passEl.value = '';
    const payload = {
      mode, username, password, realName: (realEl?.value || '').trim(), turnstileToken: challenge.token,
    };
    // A new name on a browser that already holds someone else's account is asked
    // about first, so no driver loses a career by pressing ENTER without reading.
    if ((mode === 'join' || mode === 'owner')
      && linked.some((name) => name.toLowerCase() !== username.toLowerCase())) {
      held = payload;
      showAsk(linked, username);
      return;
    }
    hideAsk();
    deliver(payload);
  });

  for (const tab of [el('tabSignIn'), el('tabJoin'), el('tabOwner')]) {
    if (tab) tab.addEventListener('click', () => {
      setMode(tab.dataset.mode);
      say('');
      hideAsk();
      if (tab.dataset.mode === 'signin') linked = [];
      else checkBrowser();
    });
  }
  if (retryEl) retryEl.addEventListener('click', () => deliver({ mode: 'retry' }));
  if (askYesEl) askYesEl.addEventListener('click', () => {
    if (!held) return;
    if (!challenge?.token) {
      say('Complete the new security check, then choose REPLACE IT again.', 'bad');
      return;
    }
    const payload = { ...held, replaceAccount: true, turnstileToken: challenge.token };
    hideAsk();
    deliver(payload);
  });
  if (askNoEl) askNoEl.addEventListener('click', () => {
    hideAsk();
    say('Nothing was changed. Use the SIGN IN tab to keep playing with that account.', 'bad');
  });
}

// Recorded for everyone, including people who never sign up — that is what the
// owner's dashboard lists as unnamed visitors.
const reportArrival = () => request('/api/visit', {
  screenWidth: Math.round(window.innerWidth),
  screenHeight: Math.round(window.innerHeight),
});

async function authenticate(input) {
  if (!input.turnstileToken) return { ok: false, code: 'turnstile_required', message: MESSAGES.turnstile_required };
  const path = input.mode === 'join' ? '/api/register'
    : input.mode === 'owner' ? '/api/claim-owner' : '/api/login';
  const payload = { username: input.username, password: input.password, turnstileToken: input.turnstileToken };
  // Sign-in has no use for the racing-pass name, so it is only ever sent with a
  // new account — the server ignores it everywhere else and stores no field for it.
  if (input.mode !== 'signin') payload.realName = input.realName || '';
  if (input.replaceAccount === true) payload.replaceAccount = true;
  try {
    const out = await request(path, payload);
    if (!out.ok) return out;
    if (!isUser(out.data.user)) return { ok: false, message: MESSAGES.server };
    // claim-owner answers with a top-level `admin` (did this call win the seat?),
    // login and register answer with `user.admin`.
    const admin = out.data.admin === true || out.data.user.admin === true;
    const user = { id: out.data.user.id, username: out.data.user.username, admin };
    // Claiming the owner seat only counts when the server says the claim was won.
    if (input.mode === 'owner' && !user.admin) return { ok: false, message: MESSAGES.owner_claimed };
    return { ok: true, user };
  } finally {
    // Turnstile tokens are single-use, so every retry needs a fresh callback.
    challenge?.reset();
  }
}

const bounded = (value, min, max, fallback) => (
  typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback);

// Re-checked on every read: the server already clamps these, so the client only
// guards against a shape it has never seen. weather stays null when the site has
// nothing to say, which leaves the game's own default in charge.
function applyTuning(raw) {
  if (!raw || typeof raw !== 'object') return;
  portalTuning.rewardMultiplier = bounded(raw.rewardMultiplier, 0, 5, 1);
  portalTuning.trafficScale = bounded(raw.trafficScale, 0, 2, 1);
  portalTuning.weather = ['clear', 'rain', 'snow'].includes(raw.weather) ? raw.weather : null;
}

const CLOSED = 'The grid is closed for maintenance. Your account still works — try again in a moment.';

// The owner never lands on the start line: sign-in goes to the dashboard, and only
// the dashboard's TEST DRIVE link (?testdrive=1) brings them back here. The
// returned promise is never resolved because this page is on its way out.
function toDashboard() {
  window.location.replace(DASHBOARD);
  return new Promise(() => {});
}

function readAccess(raw) {
  if (!raw || typeof raw !== 'object') return { maintenance: false, signupsOpen: true };
  return { maintenance: raw.maintenance === true, signupsOpen: raw.signupsOpen !== false };
}

export async function gate() {
  bind();
  mountHelper();
  setMode('signin');
  gateEl.classList.remove('hidden');
  // Fire-and-forget: request() never rejects, and the visit counter does not have
  // to be answered before the form is usable — one round trip off the path to the
  // first keystroke.
  reportArrival();

  for (;;) {
    const status = await request('/api/status');
    let access = { maintenance: false, signupsOpen: true };
    if (status.ok) {
      access = readAccess(status.data.access);
      applyTuning(status.data.tuning);
      if (status.data.ownerClaimed === false && ownerTab) {
        ownerTab.hidden = false;
        ownerTab.title = 'First owner: this account gets the admin dashboard.';
      }
      if (joinTab) joinTab.hidden = !access.signupsOpen;
      const total = status.data.playersTotal;
      countEl.textContent = Number.isSafeInteger(total)
        ? `${total.toLocaleString('en-US')} drivers registered`
        : 'Create an account to keep your career.';
      // A live session cookie from an earlier visit is deliberately ignored here:
      // the form below is the only way in.
    } else {
      say(status.message, 'retry');
    }

    const input = await waitSubmit();
    if (input.mode === 'retry') continue;
    setBusy(true);
    const out = await authenticate(input);
    setBusy(false);
    if (out.ok) {
      if (out.user.admin && !testDrive) return toDashboard();
      if (access.maintenance && !out.user.admin) {
        say(CLOSED, 'retry');
        continue;
      }
      say('Welcome to the grid.', 'good');
      hideGate(out.user);
      return out.user;
    }
    if (out.code === 'existing_account') {
      // The server found an account this page had not asked about — a second tab or
      // a stale pre-check. It knows the names, so the ask is rebuilt from its answer
      // and the same payload goes out again only if the driver confirms.
      held = input;
      if (Array.isArray(out.data?.accounts)) linked = out.data.accounts;
      showAsk(linked, input.username);
      continue;
    }
    hideAsk();
    say(out.message, 'bad');
  }
}

function hideGate(user) {
  helperModule?.closeHelper();
  gateEl.classList.add('hidden');
  player = user;
  paintTag(user);
  const loading = el('loading');
  if (loading) loading.classList.remove('hidden');
  if (!user.local) startHeartbeat();
}

function paintTag(user) {
  const tag = el('playerTag');
  if (!tag) return;
  tag.classList.remove('hidden');
  tag.title = user.local ? 'Local development guest profile' : `Signed in as ${user.username}`;
  const name = el('playerName');
  if (name) name.textContent = user.username;
  const role = el('playerRole');
  if (role) {
    const testing = user.admin === true;
    role.classList.toggle('hidden', !testing);
    role.textContent = 'TEST DRIVE';
    role.title = 'Owner account in a test session.';
  }
  // Three entrances to one action, because the screens never overlap: the HUD chip
  // is inside #hud, which the main menu hides, and the pause modal (z-index 40)
  // covers that chip while it is open.
  el('btnPortalSignOut')?.classList.remove('hidden');
  const menu = el('menuDriver');
  if (menu) {
    menu.classList.remove('hidden');
    el('menuDriverName').textContent = user.username;
  }
  wireSignOut();
}

function wireSignOut() {
  for (const id of ['playerSignOut', 'btnPortalSignOut', 'btnMenuSignOut']) {
    const button = el(id);
    if (!button || button.wired) continue;
    button.wired = true;
    button.addEventListener('click', async () => {
      button.disabled = true;
      // The session is closed before it is revoked, so the last stretch of driving
      // is still accepted; afterwards there is no session left to write against.
      reportLeave();
      try { await beforeEnd?.(); } catch { /* local progress is already durable */ }
      // The empty object is what makes this a POST: request() picks the method from
      // the presence of a body, and the portal only ever revokes a session on POST.
      // Reloaded either way — a portal that will not answer must not be able to keep
      // a driver signed in just because the logout call failed.
      request('/api/logout', {}).finally(() => { window.location.reload(); });
    });
  }
}

// A quiet keep-alive. It is what makes the dashboard's ONLINE NOW list true for a
// driver still out in the city, and it is also the only place a running session
// learns that the owner ended it: the server answers a revoked cookie with
// login_required and a held account with account_suspended, so the answer has to
// be read rather than dropped. All three controls are re-applied mid-session, and
// each one moves without interrupting the drive: the purse is read on the next
// payout, traffic thins or fills as cars despawn, and the sky eases in.
const HEARTBEAT_MS = 30_000;
// Everything else — a dropped packet, a busy limiter, a service that did not
// answer — is a bad minute, not a reason to throw a driver out of a race.
const ENDED = new Set(['login_required', 'account_suspended', 'game_closed']);
let beforeEnd = null;
let ending = false;
let tuningWatcher = null;

// The game registers its own save here so a forced sign-out never costs the
// driver the distance they just drove.
export function onSessionEnd(handler) {
  beforeEnd = handler;
}

// Traffic density and the sky live in objects only main.js holds, so it registers
// here and gets the new live values whenever the heartbeat reports a change.
export function onTuningChange(handler) {
  tuningWatcher = typeof handler === 'function' ? handler : null;
}

function endSession() {
  if (ending) return;
  ending = true;
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = null;
  try {
    if (beforeEnd) Promise.resolve(beforeEnd()).catch(() => {});
  } catch {
    // A save that fails must not keep a revoked session on the road.
  }
  // The gate never signs anyone in automatically, so a reload lands the driver on
  // the sign-in screen. A held account or a closed grid says so on the next attempt.
  window.location.reload();
}

// The heartbeat already answers with the owner's tuning, so every control can
// follow a dashboard change without another request. The purse is read again on
// each payout, but traffic density and the sky belong to objects only main.js
// holds, so it is told when those two move.
function applyLiveTuning(raw) {
  if (!raw || typeof raw !== 'object') return;
  const traffic = portalTuning.trafficScale;
  const sky = portalTuning.weather;
  applyTuning(raw);
  if (tuningWatcher && (portalTuning.trafficScale !== traffic || portalTuning.weather !== sky)) {
    tuningWatcher({ ...portalTuning });
  }
}

function readPing(out) {
  if (!out.ok) {
    if (ENDED.has(out.code)) endSession();
    return;
  }
  applyLiveTuning(out.data && out.data.tuning);
}

function startHeartbeat() {
  if (heartbeat) return;
  sessionTickAt = Date.now();
  // Getting past the gate is entering the game, and everything from here to the
  // page going away is the session the server measures.
  request('/api/ping', { event: 'enter', playMs: 0 }).then(readPing);
  heartbeat = setInterval(() => {
    if (document.hidden) return;
    const now = Date.now(); const playMs = document.hidden ? 0 : Math.min(120000, Math.max(0, now - sessionTickAt)); sessionTickAt = now; request('/api/ping', { event: 'tick', playMs }).then(readPing);
  }, HEARTBEAT_MS);
  // A tab that was in the background missed every tick while it was hidden, so the
  // first look back at the game is also the first chance to hear it was ended.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || ending) return;
    const now = Date.now(); const playMs = document.hidden ? 0 : Math.min(120000, Math.max(0, now - sessionTickAt)); sessionTickAt = now; request('/api/ping', { event: 'tick', playMs }).then(readPing);
  });
  window.addEventListener('pagehide', reportLeave, { passive: true });
}

// Leaving the game is usually the tab closing, and a plain fetch is cancelled by the
// unload that starts it, so the last stretch is sent with keepalive. Reloads and
// sign-outs land here too, because they hide the page before they happen.
function reportLeave() {
  if (!player) return;
  const now = Date.now(); const playMs = document.hidden ? 0 : Math.min(120000, Math.max(0, now - sessionTickAt)); sessionTickAt = now; request('/api/ping', { event: 'leave', playMs }, { keepalive: true });
}

export function currentPlayer() {
  return player;
}

export function reportRace(runMs, raceId, position) {
  if (!player) return;
  if (!Number.isSafeInteger(runMs)) return;
  request('/api/ping', {
    event: 'race',
    bestLapMs: Math.max(1000, Math.min(3600000, runMs)),
    raceId: typeof raceId === 'string' ? raceId.slice(0, 40) : '',
    position: Number.isSafeInteger(position) ? Math.max(0, Math.min(64, position)) : 0,
  }).then(readPing);
}
