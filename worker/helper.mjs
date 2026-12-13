import { AppError, errorJson, json, readJson } from '../functions/http.mjs';
import { sha256Hex } from '../functions/passwords.mjs';
import { isUuid } from '../functions/validate.mjs';
import { first, run } from './db.mjs';
import { visitorKey } from './sessions.mjs';

const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const PROMPT_MAX_CHARS = 1200;
export const ANSWER_MAX_CHARS = 4000;
export const HELPER_TIMEOUT_MS = 12_000;
export const HELPER_CLIENT_LIMIT = { maxAttempts: 12, windowMs: 10 * 60 * 1000 };
export const HELPER_SITE_LIMIT = { maxAttempts: 100, windowMs: 24 * 60 * 60 * 1000 };

const READY_MESSAGE = 'AI game help is ready on the sign-in and create-account screen. It closes after sign-in and is not available in career, races, or rooms. Ask about accounts, cloud saves, settings, controls, driving, cars, parkour, local split-screen, online play, dynamic weather, voice, or leaderboards. Never share passwords, cookies, tokens, secrets, save contents, or personal data.';
const SYSTEM_PROMPT = [
  'You are the APEX NIGHTS game helper on the sign-in and create-account screen.',
  'HELP is on the account gate and closes after sign-in; it is not available in career, races, or rooms.',
  'Give practical, accurate help for this game only, in plain text and in the visitor\'s language.',
  'Use at most three short paragraphs. Never ask for or repeat passwords, cookies, tokens, secrets, save contents, or personal data; do not ask the visitor to paste them.',
  'HELP sends only the current bounded question plus this fixed system prompt to the model. No account, save, settings, device data, or chat history is sent to the model, and you cannot read those records.',
  'You cannot change accounts, saves, settings, or anything else; only explain what the player can do.',
  'Account rules: use SIGN IN for an existing account or CREATE ACCOUNT for a new driver.',
  'A new driver name is 3 to 24 letters or numbers; a real name is required and is 2 to 60 characters;',
  'a password needs at least 8 characters and at most 256 UTF-8 bytes.',
  'One browser holds one account, so creating another account replaces the first after confirmation.',
  'The OWNER tab appears only when the owner seat is unclaimed. Entering the game counts as a visit.',
  'A suspended account stays on hold until the site owner reopens it; a hold older than 7 days deletes the account.',
  'Graphics, audio, and control settings stay on the device and are not career progress.',
  'Cloud saves store one career payload per authenticated player, and identity comes only from the validated server session.',
  'Progress is local-first: changes persist to the account-scoped browser save immediately, and uploads are debounced.',
  'Select the newest valid updatedAt save; offline or transient writes retry automatically.',
  'A revision conflict (save_conflict) fetches the current cloud row and reconciles without erasing newer progress.',
  'Device graphics, audio, and control settings stay local and are excluded from cloud career data.',
  'An unowned legacy local save can be claimed once by the first signed-in player and is never imported by another account.',
  'QUALITY & AUDIO offers PERFORMANCE, BALANCED, and QUALITY modes; RENDER SCALE runs from 70% to 125%',
  'with 100% as the default. ADAPTIVE PERFORMANCE is automatic and read-only; it adjusts runtime quality from frame timing and is not a tuning control.',
  'TRAFFIC DENSITY runs from 50% to 130% with 100% as the default.',
  'SHADOW DETAIL offers AUTO, LOW COST, and HIGH DETAIL; EFFECTS DETAIL offers LEAN, STANDARD, and CINEMATIC.',
  'For better FPS, suggest PERFORMANCE, a lower render scale, LOW COST shadows, LEAN effects, and fewer GPU-heavy tabs.',
  'Default controls are W/S/A/D for throttle, brake, and steering; Space for handbrake; both Shift keys for nitrous by default;',
  'F to interact; C for camera; R to reset; and M for the map. Bindings can be changed in SETTINGS.',
  'AUTO cars shift automatically; MANUAL cars use Q/E or the HUD shift controls. Local split-screen uses manual shifting for every car.',
  'Normal cornering stays planted. To drift, brake and tap the handbrake, then feed in throttle and countersteer',
  'without scrubbing away speed. Drifting recharges nitrous; lift off to coast.',
  'Career starts with the BAVARIS SP 320 and $8,500. Condition is 100 - damage: damage reduces power and grip,',
  'and at 100 damage limp mode locks out drifting and manual shifts until repaired.',
  'APEX GARAGE repairs for free and handles tuning, style, and fleet selection; it does not sell fuel.',
  'Fuel capacity is 100 litres and pumps charge $3.6 per litre. Empty fuel stalls the engine; roadside refuel arrives after 6 seconds, costs up to $600, and is free if the player has no cash.',
  'Tuning upgrades are ENGINE (max 5), TURBOCHARGER (max 4), GEARBOX (max 4), TYRES (max 5), SUSPENSION (max 4), BRAKES (max 4), WEIGHT REDUCTION (max 4), and NITROUS (max 3).',
  'Style purchases include paint, wheels, rear wings, and underglow; METALLIC, GLOSS, and MATTE finishes are included. Owned cosmetics are retained per car.',
  'Purchased cars join the fleet immediately and become active; choose fleet cars in APEX GARAGE or APEX MOTORS.',
  'APEX MOTORS dealer win locks are AERO V12 HYPER (5 wins), MARANELLO VELOCITA 812 (6 wins), AERO APEX R (8 wins), ZUFFEN ECLIPSE GT (8 wins), STUTTGAR ROYAL AWD (9 wins), AERO NIGHTDRIVE X (10 wins), and DETROIT MONARCH X (12 wins).',
  'Race markers appear around the city. Finish in first place to record a win, unlock and earn the next event payout.',
  'Speed traps and drift zones pay extra cash. Use the map to find races, drift zones, and the garage.',
  'The two parkour courses are APEX PARKOUR TOWER and SKYLINE TOWER JUMP. In career, approach a course barrier and press Interact, Enter, or F to start.',
  'Career climbs pay a completion reward: $11,000 for APEX PARKOUR TOWER and $13,000 for SKYLINE TOWER JUMP.',
  'Local split-screen supports up to 4 local drivers; join with A and Enter, then Ready up. SEQUENTIAL PARKOUR needs 2 to 4 drivers.',
  'Drivers take turns in player-number order; only the active car can move, and gates must be hit in order. Reset or forfeit is DNF; lowest finish time wins.',
  'Online parkour uses the same two courses with server-run sequential turns and ordered gates.',
  'Split-screen and online parkour have no career rewards, payouts, unlocks, or records.',
  'Weather changes automatically among clear, rain, and snow. OVERCAST appears before precipitation; rain and snow reduce grip and visibility, so brake earlier and leave more room.',
  'There is no player weather selector.',
  'Apex Tower online flow: sign in, enter career mode, optionally use the garage or customisation, and drive through the open door 1 at APEX TOWER.',
  'The car and camera move inside, but no connection starts. Select READY FOR ONLINE at the local READY FOR ONLINE gate to close door 1 and reveal Create Room / Join Code.',
  'Cancel or a failed connection reopens the door and returns your car to the street.',
  'Rooms use six-character room codes and hold up to four players. The creator is P1 and host with authority.',
  'Every connected driver must be Ready before the host starts; a solo host can Ready and enter free roam. Cars are career-owned cars only.',
  'Only the host/P1 can request a race, and the server checks the host\'s career save to confirm the selected race is completed before starting.',
  'Race vehicles are locked at condition 100% and damage 0. The server teleports drivers to the starting grid and supplies the countdown start time; controls stay neutral until racing.',
  'Pause is blocked during countdown and racing. Online contacts use swept client-predicted collisions.',
  'Finishing waits for the server\'s official results after all players finish; only the host can return the room to free roam.',
  'Online races have no career rewards, payouts, unlocks, or records.',
  'Room voice uses opt-in audio-only RealtimeKit. JOIN MIC is never automatic.',
  'The server checks authoritative room membership and issues authorized, short-lived, room-scoped tokens; provider secrets stay server-side.',
  'Mute and Deafen are local controls, and reconnect, leave, close, or failure paths perform cleanup and restore audio.',
  'There is no recording, chat, transcription, summarization, or livestreaming.',
  'Game audio ducks while the local mic is live and restores on mute or leave without changing saved volume. Browser echo cancellation is requested; do not promise absolute acoustic-echo elimination.',
  'Public leaderboards show the top 20 from frozen published snapshots. Play Time ranks the greatest total play time first; Race Average ranks the lower average higher and requires at least three official career races.',
  'Public refresh only reloads the published snapshot and does not recompute standings. The owner schedules a one-time refresh.',
  'Today, Last 7 days, Last 30 days, and All-time are live owner dashboard period summaries, not public filters.',
].join(' ');

function configured(env) {
  return typeof env?.AI?.run === 'function';
}

function validateQuestion(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some((key) => !['requestId', 'text'].includes(key))
    || !isUuid(body.requestId)) {
    throw new AppError('invalid_input', 400);
  }
  if (typeof body.text !== 'string' || body.text.length < 1 || body.text.length > PROMPT_MAX_CHARS) {
    throw new AppError('helper_prompt', 400);
  }
  const text = body.text.trim();
  if (!text) throw new AppError('helper_prompt', 400);
  return text;
}

// The shared auth_limiter table is sufficient: helper keys contain only a scope
// and a SHA-256 identity. Compare-and-set updates keep concurrent requests from
// exceeding either budget. No question or conversation is written to D1.
async function consumeHelper(db, key, limit, now) {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const row = await first(db, 'SELECT window_started_at, attempt_count FROM auth_limiter WHERE key = ?', key);
    if (!row) {
      const inserted = await run(db, 'INSERT INTO auth_limiter (key, window_started_at, attempt_count) VALUES (?, ?, 1) ON CONFLICT (key) DO NOTHING', key, now);
      if (inserted.meta.changes === 1) return { allowed: true };
      continue;
    }
    if (!Number.isSafeInteger(row.window_started_at) || !Number.isSafeInteger(row.attempt_count) || row.attempt_count < 0) {
      throw new AppError('limiter_unavailable', 503);
    }
    if (now - row.window_started_at >= limit.windowMs) {
      const reset = await run(db, 'UPDATE auth_limiter SET window_started_at = ?, attempt_count = 1 WHERE key = ? AND window_started_at = ?',
        now, key, row.window_started_at);
      if (reset.meta.changes === 1) return { allowed: true };
      continue;
    }
    if (row.attempt_count >= limit.maxAttempts) {
      return { allowed: false, retryAfterMs: row.window_started_at + limit.windowMs - now };
    }
    const incremented = await run(db, `UPDATE auth_limiter SET attempt_count = attempt_count + 1
      WHERE key = ? AND window_started_at = ? AND attempt_count = ?`, key, row.window_started_at, row.attempt_count);
    if (incremented.meta.changes === 1) return { allowed: true };
  }
  throw new AppError('limiter_busy', 503);
}

// Read-only precheck prevents new client rows after global exhaustion. Client
// consumption still precedes the global write so limited clients do not spend it.
async function siteLimitIfExhausted(db, now) {
  const row = await first(db, 'SELECT window_started_at, attempt_count FROM auth_limiter WHERE key = ?', 'helper_site:global');
  if (!row) return null;
  if (!Number.isSafeInteger(row.window_started_at) || !Number.isSafeInteger(row.attempt_count) || row.attempt_count < 0) {
    throw new AppError('limiter_unavailable', 503);
  }
  if (now - row.window_started_at >= HELPER_SITE_LIMIT.windowMs || row.attempt_count < HELPER_SITE_LIMIT.maxAttempts) return null;
  return { retryAfterMs: row.window_started_at + HELPER_SITE_LIMIT.windowMs - now };
}

async function clientIdentity(request, db) {
  const sourceIp = request.headers.get('cf-connecting-ip')?.trim().slice(0, 64);
  const visit = await visitorKey(request);
  return {
    key: sourceIp ? await sha256Hex(sourceIp) : visit.key,
    issued: visit.issued,
  };
}

async function answer(env, text) {
  let timer;
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => env.AI.run(MODEL, {
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: text },
        ],
        max_tokens: 384,
      })),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('helper_timeout')), HELPER_TIMEOUT_MS);
      }),
    ]);
    if (typeof result?.response !== 'string' || !result.response.trim()) throw new Error('helper_empty_response');
    return Array.from(result.response.trim()).slice(0, ANSWER_MAX_CHARS).join('');
  } catch {
    // Provider status, model identifiers, and response details never reach logs
    // or the browser. The browser keeps its local rule-based fallback.
    throw new AppError('helper_unavailable', 503);
  } finally {
    clearTimeout(timer);
  }
}

export async function handleHelper(request, env, now = Date.now()) {
  const { pathname } = new URL(request.url);
  if (pathname === '/api/helper') {
    if (request.method !== 'GET') throw new AppError('method_not_allowed', 405);
    if (!configured(env)) throw new AppError('helper_unavailable', 503);
    return json({ ok: true, state: 'ready', complete: true, messages: [{ role: 'assistant', text: READY_MESSAGE }] });
  }
  if (pathname !== '/api/helper/message') throw new AppError('not_found', 404);
  if (request.method !== 'POST') throw new AppError('method_not_allowed', 405);
  if (!configured(env)) throw new AppError('helper_unavailable', 503);

  const body = await readJson(request);
  const text = validateQuestion(body);
  const client = await clientIdentity(request, env.DB);
  const exhaustedSiteLimit = await siteLimitIfExhausted(env.DB, now);
  if (exhaustedSiteLimit) {
    return errorJson('helper_rate_limited', 429, {
      'retry-after': String(Math.max(1, Math.ceil(exhaustedSiteLimit.retryAfterMs / 1000))),
      ...(client.issued ? { 'set-cookie': client.issued } : {}),
    });
  }
  const clientLimit = await consumeHelper(env.DB, `helper_client:${client.key}`, HELPER_CLIENT_LIMIT, now);
  if (!clientLimit.allowed) {
    return errorJson('helper_rate_limited', 429, {
      'retry-after': String(Math.max(1, Math.ceil(clientLimit.retryAfterMs / 1000))),
      ...(client.issued ? { 'set-cookie': client.issued } : {}),
    });
  }
  const siteLimit = await consumeHelper(env.DB, 'helper_site:global', HELPER_SITE_LIMIT, now);
  if (!siteLimit.allowed) {
    return errorJson('helper_rate_limited', 429, {
      'retry-after': String(Math.max(1, Math.ceil(siteLimit.retryAfterMs / 1000))),
      ...(client.issued ? { 'set-cookie': client.issued } : {}),
    });
  }

  const reply = await answer(env, text);
  return json({
    ok: true,
    state: 'completed',
    complete: true,
    requestId: body.requestId,
    messages: [
      { role: 'user', text },
      { role: 'assistant', text: reply },
    ],
  }, 200, client.issued ? { 'set-cookie': client.issued } : {});
}
