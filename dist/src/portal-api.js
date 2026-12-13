// The portal's only network surface: same-origin calls to the Worker, one shape
// for success and one product-language message for failure. Raw provider or
// server detail never reaches the screen.

// The published address of this site. The account service only exists on the
// hosted deployment, so a copy opened from disk or a plain local server has no
// Worker behind it — and the one useful thing left to say is where the real
// site lives.
export const SITE_URL = 'https://apex-nights-racing.apex-nights.workers.dev/';
const LOCAL_HOSTS = ['', 'localhost', '127.0.0.1', '[::1]'];
const HOSTED = /(^|\.)workers\.dev$/i.test(window.location.hostname)
  || LOCAL_HOSTS.slice(1).includes(window.location.hostname);

export const MESSAGES = {
  helper_unavailable: 'The AI helper is not answering. Please try again later.',
  helper_initializing: 'The AI helper is starting. Reopen help in a moment.',
  helper_prompt: 'Describe your problem in 1 to 1,200 characters.',
  helper_running: 'Your previous question is still being answered. Reopen help to check.',
  helper_busy: 'The AI helper is busy. Try again shortly.',
  helper_rate_limited: 'The AI helper has reached its usage limit. Try later.',
  helper_duplicate: 'This question has already been sent. Reopen help to check.',
  helper_conflict: 'The AI helper needs attention from the site owner.',
  invalid_credentials: 'Wrong driver name or password.',
  username_taken: 'That name is already on the grid.',
  invalid_username: 'Driver names are 3 to 24 letters or numbers.',
  invalid_realname: 'Your real name is required — use 2 to 60 characters.',
  invalid_password: 'Passwords need at least 8 characters.',
  invalid_input: 'Check the name and password.',
  turnstile_required: 'Complete the security check, then try again.',
  turnstile_failed: 'The security check expired or failed. Complete a new one and try again.',
  turnstile_unavailable: 'The security service is not answering. Please try again shortly.',
  invalid_event: 'That event is not recognised.',
  invalid_lap: 'That lap time is not usable.',
  invalid_race: 'That race is not on the online leaderboard.',
  invalid_checkpoint: 'That race checkpoint could not be verified. Try the race again.',
  rate_limited: 'Too many tries. Wait a minute, then go again.',
  owner_claimed: 'The owner seat is already taken.',
  signups_closed: 'New accounts are closed right now. Sign in with an existing one.',
  account_suspended: 'This account is on hold. Ask the site owner to reopen it.',
  existing_account: 'This browser already has an account. Creating one here replaces it.',
  game_closed: 'The grid is closed for maintenance.',
  owner_protected: 'The owner account cannot be changed from the dashboard.',
  invalid_state: 'That account state is not recognised.',
  origin_forbidden: 'Open the site directly to sign in.',
  login_required: 'Your session ended — sign in again.',
  admin_required: 'This area is only for the site owner.',
  database_unavailable: 'The account service is not answering.',
  service_unavailable: 'The account service is not answering.',
  registration_unconfirmed: 'Sign-up did not confirm. Try again.',
  session_unavailable: 'Could not open a session. Try again.',
  logout_unconfirmed: 'Sign-out did not confirm.',
  not_found: 'The portal service is not reachable.',
  invalid_cookie: 'Clear this site’s cookies and reload.',
  method_not_allowed: 'That action is not allowed here. Reload and try again.',
  payload_too_large: 'That form is too large — shorten it and try again.',
  limiter_busy: 'The sign-in queue is full. Try again in a few seconds.',
  limiter_unavailable: 'The sign-in counter is not answering. Try again in a moment.',
  dead_copy: 'This copy of the game is not connected to the accounts service. Play on the live site: ' + SITE_URL,
  network: 'Cannot reach the account service.',
  server: 'The account service returned an unexpected result.',
};

export function messageFor(code) {
  return MESSAGES[code] || MESSAGES.server;
}

// One request, one shape check, never a thrown error for a service failure —
// callers get { ok, data } or { ok, code, message } and decide what to show. The
// code is what separates a dead account from a bad minute: only the caller knows
// whether a failure should end a session or just be reported.
// The method comes from the body: a call that changes something must pass at least
// {} or it arrives as a GET, and every write route on the portal answers POST only.
// `keepalive` is for the one report made while the page is going away: a plain fetch
// is cancelled by the unload, so the tail of a session would never be recorded.
export async function request(path, body, options) {
  const init = { method: body ? 'POST' : 'GET', credentials: 'same-origin' };
  if (options && options.keepalive) init.keepalive = true;
  if (body) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, init);
  } catch {
    return { ok: false, code: 'network', message: MESSAGES.network };
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    // A page instead of JSON means the address behind the call is not the Worker:
    // the service is down, or this copy of the site has no service at all.
    const code = HOSTED ? 'service_unavailable' : 'dead_copy';
    return { ok: false, code, message: MESSAGES[code] };
  }
  if (!response.ok) {
    // The platform gateway answers with { code, message } rather than the Worker's
    // { error }, so reading only `error` turned a backend outage into
    // "an unexpected result" and hid the real cause.
    const raw = (data && typeof data.error === 'string' && data.error)
      || (data && typeof data.code === 'string' && data.code) || '';
    const code = raw.startsWith('sites_gateway_') ? 'service_unavailable' : (raw || 'server');
    // The parsed body travels along because one code is a question rather than a
    // refusal: `existing_account` carries the names the browser already holds.
    return { ok: false, code, message: messageFor(code), data };
  }
  if (!data || typeof data !== 'object') return { ok: false, code: 'server', message: MESSAGES.server };
  return { ok: true, data };
}

export function isUser(value) {
  return !!(value && typeof value.id === 'string' && typeof value.username === 'string');
}
