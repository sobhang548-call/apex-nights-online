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
let mode = 'signin';
let pending = null;
let heartbeat = null;
let player = null;

function say(text, kind) {
  if (!msgEl) return;
  msgEl.textContent = text || '';
  msgEl.classList.toggle('is-bad', kind === 'bad');
  msgEl.classList.toggle('is-good', kind === 'good');
  if (retryEl) retryEl.classList.toggle('hidden', kind !== 'retry');
}

function labelFor(kind) {
  return kind === 'signin' ? 'SIGN IN' : kind === 'join' ? 'CREATE ACCOUNT' : 'CLAIM OWNER SEAT';
}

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
  setBusy(false);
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
  if (!gateEl || !formEl) throw new Error('Account gate markup is missing.');

  formEl.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!pending) return;
    const username = (userEl.value || '').trim();
    const password = passEl.value || '';
    if (!username || !password) {
      say('Enter your name and password.', 'bad');
      return;
    }
    // The password never stays in the field once it has been handed over.
    passEl.value = '';
    deliver({ mode, username, password, realName: (realEl?.value || '').trim() });
  });

  for (const tab of [el('tabSignIn'), el('tabJoin'), el('tabOwner')]) {
    if (tab) tab.addEventListener('click', () => { setMode(tab.dataset.mode); say(''); });
  }
  if (retryEl) retryEl.addEventListener('click', () => deliver({ mode: 'retry' }));
}

// Recorded for everyone, including people who never sign up — that is what the
// owner's dashboard lists as unnamed visitors.
const reportArrival = () => request('/api/visit', {
  screenWidth: Math.round(window.innerWidth),
  screenHeight: Math.round(window.innerHeight),
});

async function authenticate(input) {
  const path = input.mode === 'join' ? '/api/register'
    : input.mode === 'owner' ? '/api/claim-owner' : '/api/login';
  const payload = { username: input.username, password: input.password };
  // Sign-in has no use for the racing-pass name, so it is only ever sent with a
  // new account — the server ignores it everywhere else and stores no field for it.
  if (input.mode !== 'signin') payload.realName = input.realName || '';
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
    say(out.message, 'bad');
  }
}

function hideGate(user) {
  gateEl.classList.add('hidden');
  player = user;
  paintTag(user);
  const loading = el('loading');
  if (loading) loading.classList.remove('hidden');
  startHeartbeat();
}

function paintTag(user) {
  const tag = el('playerTag');
  if (!tag) return;
  tag.classList.remove('hidden');
  tag.title = `Signed in as ${user.username}`;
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
    button.addEventListener('click', () => {
      button.disabled = true;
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
// be read rather than dropped. Tuning deliberately is not re-applied mid-session —
// a traffic pop or a sky jump under a racing car reads as a bug, not as a feature.
const HEARTBEAT_MS = 30_000;
// Everything else — a dropped packet, a busy limiter, a service that did not
// answer — is a bad minute, not a reason to throw a driver out of a race.
const ENDED = new Set(['login_required', 'account_suspended', 'game_closed']);
let beforeEnd = null;
let ending = false;

// The game registers its own save here so a forced sign-out never costs the
// driver the distance they just drove.
export function onSessionEnd(handler) {
  beforeEnd = handler;
}

function endSession() {
  if (ending) return;
  ending = true;
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = null;
  try {
    if (beforeEnd) beforeEnd();
  } catch {
    // A save that fails must not keep a revoked session on the road.
  }
  // The gate never signs anyone in automatically, so a reload lands the driver on
  // the sign-in screen. A held account or a closed grid says so on the next attempt.
  window.location.reload();
}

function readPing(out) {
  if (!out.ok && ENDED.has(out.code)) endSession();
}

function startHeartbeat() {
  if (heartbeat) return;
  heartbeat = setInterval(() => {
    if (document.hidden) return;
    request('/api/ping', { event: 'tick' }).then(readPing);
  }, HEARTBEAT_MS);
  // A tab that was in the background missed every tick while it was hidden, so the
  // first look back at the game is also the first chance to hear it was ended.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || ending) return;
    request('/api/ping', { event: 'tick' }).then(readPing);
  });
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
