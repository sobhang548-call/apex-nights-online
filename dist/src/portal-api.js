// The portal's only network surface: same-origin calls to the app Function, one
// shape for success and one product-language message for failure. Raw provider or
// server detail never reaches the screen.

const APP = '/functions/v1/app';

// The published address of this site. The account service only exists on the
// hosted deployment, so a copy opened from disk or a plain local server has no
// Function behind it — and the one useful thing left to say is where the real
// site lives.
export const SITE_URL = 'https://apex-nights-t5mf9ingg79.qoder.website/';
const HOSTED = /(^|\.)qoder\.website$/i.test(window.location.hostname);

export const MESSAGES = {
  invalid_credentials: 'Wrong driver name or password.',
  username_taken: 'That name is already on the grid.',
  invalid_username: 'Names use 3-24 letters, numbers, - or _.',
  invalid_realname: 'That real name is not usable — use up to 60 characters.',
  invalid_password: 'Passwords need at least 8 characters.',
  invalid_input: 'Check the name and password.',
  invalid_event: 'That event is not recognised.',
  invalid_lap: 'That lap time is not usable.',
  rate_limited: 'Too many tries. Wait a minute, then go again.',
  owner_claimed: 'The owner seat is already taken.',
  signups_closed: 'New accounts are closed right now. Sign in with an existing one.',
  account_suspended: 'This account is on hold. Ask the site owner to reopen it.',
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
export async function request(path, body) {
  const init = { method: body ? 'POST' : 'GET', credentials: 'same-origin' };
  if (body) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(`${APP}${path}`, init);
  } catch {
    return { ok: false, code: 'network', message: MESSAGES.network };
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    // A page instead of JSON means the address behind the call is not the app
    // Function: the service is down, or this copy of the site has no service at all.
    const code = HOSTED ? 'service_unavailable' : 'dead_copy';
    return { ok: false, code, message: MESSAGES[code] };
  }
  if (!response.ok) {
    const code = (data && typeof data.error === 'string' && data.error) || 'server';
    return { ok: false, code, message: messageFor(code) };
  }
  if (!data || typeof data !== 'object') return { ok: false, code: 'server', message: MESSAGES.server };
  return { ok: true, data };
}

export function isUser(value) {
  return !!(value && typeof value.id === 'string' && typeof value.username === 'string');
}
