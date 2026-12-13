import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../worker/index.mjs';
import {
  ANSWER_MAX_CHARS, HELPER_CLIENT_LIMIT, HELPER_SITE_LIMIT, HELPER_TIMEOUT_MS,
} from '../worker/helper.mjs';

const ORIGIN = 'https://apex-nights.test';
const REQUEST_ID = '11111111-1111-4111-8111-111111111111';
const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const QUESTION = 'How do I improve FPS and enter Apex Tower?';

function requestFor(path, method = 'GET', body, headers = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
}

// Only the two auth_limiter operations used by the helper exist in this mock. Any
// attempt to read accounts, saves, settings, sessions, or persist a chat fails.
class MockD1 {
  rows = new Map();
  queries = [];
  writes = [];
  prepare(sql) {
    this.queries.push(sql);
    return {
      bind: (...bindings) => ({
        first: async () => {
          if (!sql.includes('FROM auth_limiter')) throw new Error(`unexpected read: ${sql}`);
          const row = this.rows.get(bindings[0]);
          return row ? { ...row } : null;
        },
        run: async () => {
          if (!sql.includes('auth_limiter')) throw new Error(`unexpected write: ${sql}`);
          this.writes.push(sql);
          const key = sql.includes('SET window_started_at = ?') ? bindings[1] : bindings[0];
          if (sql.includes('INSERT INTO auth_limiter')) {
            if (this.rows.has(key)) return { success: true, meta: { changes: 0 } };
            this.rows.set(key, { window_started_at: bindings[1], attempt_count: 1 });
            return { success: true, meta: { changes: 1 } };
          }
          const row = this.rows.get(key);
          if (sql.includes('SET window_started_at = ?')) {
            if (!row || row.window_started_at !== bindings[2]) return { success: true, meta: { changes: 0 } };
            row.window_started_at = bindings[0];
            row.attempt_count = 1;
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('SET attempt_count = attempt_count + 1')) {
            if (!row || row.window_started_at !== bindings[1] || row.attempt_count !== bindings[2]) {
              return { success: true, meta: { changes: 0 } };
            }
            row.attempt_count += 1;
            return { success: true, meta: { changes: 1 } };
          }
          throw new Error(`unexpected limiter update: ${sql}`);
        },
      }),
    };
  }
}

const bodyFor = (text = QUESTION) => ({ requestId: REQUEST_ID, text });
const call = (request, db, ai) => worker.fetch(request, {
  PUBLIC_ORIGIN: ORIGIN,
  DB: db,
  ...(ai === undefined ? {} : { AI: ai }),
});
const privateResponse = (response) => {
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
};

describe('synchronous Workers AI helper', () => {
  let db;
  let ai;

  beforeEach(() => {
    db = new MockD1();
    ai = { run: vi.fn(async () => ({ response: 'Use PERFORMANCE mode, then lower render scale.' })) };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('returns a bounded ready contract on GET without calling AI or reading D1', async () => {
    const response = await call(requestFor('/api/helper'), db, ai);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      state: 'ready',
      complete: true,
      messages: [{ role: 'assistant', text: expect.stringMatching(/AI game help is ready/) }],
    });
    expect(ai.run).not.toHaveBeenCalled();
    expect(db.queries).toEqual([]);
    privateResponse(response);
  });

  it('returns a structured private error when the AI binding is missing', async () => {
    for (const [path, method, body] of [
      ['/api/helper', 'GET', undefined],
      ['/api/helper/message', 'POST', bodyFor()],
    ]) {
      const response = await call(requestFor(path, method, body), db);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: 'helper_unavailable' });
      privateResponse(response);
    }
    expect(db.queries).toEqual([]);
  });

  it('ready copy describes gate-only availability and the sensitive-data boundary', async () => {
    const response = await call(requestFor('/api/helper'), db, ai);
    expect(response.status).toBe(200);
    const data = await response.json();
    const ready = data.messages[0].text;
    expect(ready).toMatch(/sign-in and create-account screen/i);
    expect(ready).toMatch(/closes after sign-in/i);
    expect(ready).toMatch(/parkour/i);
    expect(ready).toMatch(/split-screen/i);
    expect(ready).toMatch(/weather/i);
    expect(ready).toMatch(/passwords.*cookies.*tokens.*secrets.*save contents.*personal data/i);
    expect(ai.run).not.toHaveBeenCalled();
    expect(db.queries).toEqual([]);
    privateResponse(response);
  });

  it.each([
    ['account-scoped cloud saves', [
      /one career (?:payload|save) per authenticated player/i,
      /identity.*validated server session/i,
      /newest valid updatedAt/i,
      /local-first/i,
      /debounced/i,
      /offline.*retry|retry.*offline/i,
      /save_conflict/i,
      /without erasing newer progress/i,
      /device (?:graphics, audio, and control )?settings.*local.*excluded from cloud/i,
      /legacy.*claim.*once/i,
      /never.*another account/i,
    ]],
    ['career cars, condition, fuel, upgrades, cosmetics, fleet, and dealer locks', [
      /BAVARIS SP 320/i,
      /condition.*100.*damage/i,
      /damage reduces power and grip/i,
      /limp mode/i,
      /APEX GARAGE.*repairs? for free/i,
      /100 litres/i,
      /\$3\.6 per litre/i,
      /empty fuel.*stalls/i,
      /6 seconds/i,
      /up to \$600/i,
      /ENGINE.{0,40}\b5\b/i,
      /TURBOCHARGER.{0,40}\b4\b/i,
      /GEARBOX.{0,40}\b4\b/i,
      /TYRES.{0,40}\b5\b/i,
      /SUSPENSION.{0,40}\b4\b/i,
      /BRAKES.{0,40}\b4\b/i,
      /WEIGHT REDUCTION.{0,40}\b4\b/i,
      /NITROUS.{0,40}\b3\b/i,
      /METALLIC.*GLOSS.*MATTE/i,
      /wheels.*rear wings.*underglow/i,
      /retained.*(?:per car|each car)/i,
      /purchased cars.*fleet/i,
      /AERO V12 HYPER.{0,30}5 wins/i,
      /MARANELLO VELOCITA 812.{0,30}6 wins/i,
      /AERO APEX R.{0,30}8 wins/i,
      /ZUFFEN ECLIPSE GT.{0,30}8 wins/i,
      /STUTTGAR ROYAL AWD.{0,30}9 wins/i,
      /AERO NIGHTDRIVE X.{0,30}10 wins/i,
      /DETROIT MONARCH X.{0,30}12 wins/i,
    ]],
    ['online entry, authority, race lifecycle, and collisions', [
      /drive through.*open door 1/i,
      /local READY FOR ONLINE gate/i,
      /six-character room codes/i,
      /four players/i,
      /P1.*host/i,
      /every connected driver.*Ready/i,
      /solo host.*Ready.*free roam/i,
      /career-owned cars/i,
      /only.*host.*race.*server.*career save.*completed/i,
      /condition.*100%.*damage.*0/i,
      /teleport.*starting grid/i,
      /server.*countdown/i,
      /pause.*countdown.*racing/i,
      /swept client-predicted collisions/i,
      /official results.*(?:server|all players)/i,
      /host.*return.*free roam/i,
      /no career (?:rewards|payout|unlocks|records)/i,
      /Cancel or a failed connection.*reopens.*returns.*street/i,
    ]],
    ['parkour, local split-screen, online parkour, and dynamic weather', [
      /APEX PARKOUR TOWER/i,
      /SKYLINE TOWER JUMP/i,
      /career.*(?:pay|reward)/i,
      /local split-screen.*up to (?:four|4)/i,
      /sequential parkour.*2 to 4 drivers/i,
      /player-number order/i,
      /only the active car can move/i,
      /gates must be hit in order/i,
      /reset or forfeit is DNF/i,
      /lowest finish time wins/i,
      /online parkour.*same two courses/i,
      /server-run sequential turns/i,
      /split-screen and online parkour.*no career rewards/i,
      /weather changes automatically/i,
      /clear, rain, and snow/i,
      /OVERCAST.*before precipitation/i,
      /rain and snow reduce grip and visibility/i,
      /no player weather selector/i,
      /AUTO cars shift automatically/i,
      /MANUAL cars use Q\/E/i,
      /split-screen uses manual shifting for every car/i,
    ]],
    ['opt-in room voice', [
      /opt-in.*audio-only RealtimeKit/i,
      /server.*(?:authorized|issued|minted).*room.*tokens/i,
      /Mute.*Deafen/i,
      /reconnect.*cleanup/i,
      /no recording.*chat.*transcription/i,
      /game audio.*ducks.*local mic/i,
      /browser echo cancellation/i,
      /not.*promise absolute acoustic-echo elimination/i,
    ]],
    ['published leaderboards and owner summaries', [
      /Play Time.*(?:greatest|highest|most).*first/i,
      /Race Average.*lower.*higher/i,
      /top 20/i,
      /at least three official career races/i,
      /frozen (?:published )?snapshots?/i,
      /public refresh.*published snapshot.*(?:does not|not).*recompute/i,
      /owner.*one-time refresh/i,
      /Today.*Last 7 days.*Last 30 days.*All-time.*owner dashboard/i,
    ]],
    ['HELP privacy, controls, performance, and availability', [
      /only.*(?:current )?(?:bounded )?question.*fixed system prompt/i,
      /no account.*save.*(?:settings|history).*sent to the model/i,
      /never ask for or repeat.*passwords.*cookies.*tokens.*secrets.*save contents.*personal data/i,
      /both Shift keys.*nitrous/i,
      /ADAPTIVE PERFORMANCE.*automatic.*read-only.*not a tuning control/i,
      /HELP.*(?:account gate|sign-in and create-account screen).*closes after sign-in/i,
    ]],
  ])('system prompt covers %s', async (_topic, rules) => {
    const response = await call(requestFor('/api/helper/message', 'POST', bodyFor()), db, ai);
    expect(response.status).toBe(200);
    expect(ai.run).toHaveBeenCalledTimes(1);
    const prompt = ai.run.mock.calls[0][1].messages[0].content;
    expect(prompt.length).toBeLessThan(12_000);
    for (const rule of rules) expect.soft(prompt).toMatch(rule);
  });

  it('sends only the fixed system prompt and bounded question to the small text model', async () => {
    const response = await call(requestFor('/api/helper/message', 'POST', bodyFor()), db, ai);
    expect(response.status).toBe(200);
    expect(ai.run).toHaveBeenCalledTimes(1);
    const [model, input] = ai.run.mock.calls[0];
    expect(model).toBe(MODEL);
    expect(Object.keys(input).sort()).toEqual(['max_tokens', 'messages']);
    expect(input.max_tokens).toBe(384);
    expect(input.messages).toHaveLength(2);
    expect(input.messages[0].role).toBe('system');
    expect(input.messages[1]).toEqual({ role: 'user', content: QUESTION });
    expect(input.tools).toBeUndefined();
    expect(JSON.stringify(input)).not.toContain(REQUEST_ID);
    expect(JSON.stringify(input.messages[1])).not.toMatch(/cookie|password|save|settings|credential/i);
    const prompt = input.messages[0].content;
    for (const phrase of [
      '3 to 24', '2 to 60', 'at least 8', '7 days',
      'password', 'cookies', 'secrets', 'cannot change accounts',
      'PERFORMANCE', 'BALANCED', 'QUALITY', 'RENDER SCALE', 'ADAPTIVE PERFORMANCE',
      'TRAFFIC DENSITY', 'SHADOW DETAIL', 'EFFECTS DETAIL',
      'planted', 'handbrake', 'countersteer', 'nitrous',
      'APEX GARAGE', 'first place', 'speed traps', 'drift zones',
      'APEX TOWER', 'door 1', 'READY FOR ONLINE', 'Create Room', 'Join Code',
      'Cancel', 'failed connection', 'street', 'no career rewards',
    ]) expect(prompt.toLowerCase()).toContain(phrase.toLowerCase());
    expect(await response.json()).toEqual({
      ok: true,
      state: 'completed',
      complete: true,
      requestId: REQUEST_ID,
      messages: [
        { role: 'user', text: QUESTION },
        { role: 'assistant', text: 'Use PERFORMANCE mode, then lower render scale.' },
      ],
    });
    privateResponse(response);
    expect(response.headers.get('set-cookie')).toMatch(/^__Host-apex\.visit=/);
  });

  it('rejects malformed JSON, unknown fields, invalid UUIDs, and unbounded text before AI or D1', async () => {
    const cases = [
      ['{', 400, 'invalid_input'],
      [[], 400, 'invalid_input'],
      [null, 400, 'invalid_input'],
      [{ ...bodyFor(), password: 'do-not-accept' }, 400, 'invalid_input'],
      [{ ...bodyFor(), save: { money: 1 } }, 400, 'invalid_input'],
      [{ ...bodyFor(), history: [] }, 400, 'invalid_input'],
      [{ ...bodyFor(), token: 'do-not-accept' }, 400, 'invalid_input'],
      [{ text: QUESTION }, 400, 'invalid_input'],
      [{ requestId: 'not-a-uuid', text: QUESTION }, 400, 'invalid_input'],
      [bodyFor(''), 400, 'helper_prompt'],
      [bodyFor('   '), 400, 'helper_prompt'],
      [bodyFor(42), 400, 'helper_prompt'],
      [bodyFor('x'.repeat(1201)), 400, 'helper_prompt'],
    ];
    for (const [body, status, error] of cases) {
      const response = await call(requestFor('/api/helper/message', 'POST', body), db, ai);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error });
      privateResponse(response);
    }
    const wrongType = await call(requestFor('/api/helper/message', 'POST', JSON.stringify(bodyFor()), {
      'content-type': 'text/plain',
    }), db, ai);
    expect(wrongType.status).toBe(400);
    expect(ai.run).not.toHaveBeenCalled();
    expect(db.queries).toEqual([]);
  });

  it('bounds streamed JSON by actual bytes rather than Content-Length', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"padding":"'));
        controller.enqueue(new TextEncoder().encode(`${'x'.repeat(9000)}"}`));
        controller.close();
      },
    });
    const request = new Request(`${ORIGIN}/api/helper/message`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        'content-length': '1',
      },
      body: stream,
      duplex: 'half',
    });
    const response = await call(request, db, ai);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: 'payload_too_large' });
    expect(ai.run).not.toHaveBeenCalled();
    expect(db.queries).toEqual([]);
    privateResponse(response);
  });

  it('enforces methods, exact routes, and trusted origins', async () => {
    for (const [path, method, status, error] of [
      ['/api/helper', 'POST', 405, 'method_not_allowed'],
      ['/api/helper/message', 'GET', 405, 'method_not_allowed'],
      ['/api/helper/history', 'GET', 404, 'not_found'],
      ['/api/helper/events', 'GET', 404, 'not_found'],
    ]) {
      const response = await call(requestFor(path, method, method === 'POST' ? {} : undefined), db, ai);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error });
      privateResponse(response);
    }
    for (const headers of [{ origin: 'https://other.example' }, { origin: '' }]) {
      const response = await call(requestFor('/api/helper/message', 'POST', bodyFor(), headers), db, ai);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'origin_forbidden' });
    }
    expect(ai.run).not.toHaveBeenCalled();
    expect(db.queries).toEqual([]);
  });

  it('translates thrown and malformed provider results without leaking provider details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const result of [
      () => { throw new Error('provider-secret-model-detail'); },
      () => Promise.reject(new Error('provider-secret-model-detail')),
      async () => null,
      async () => ({ response: 42 }),
      async () => ({ response: '   ' }),
    ]) {
      ai.run.mockImplementationOnce(result);
      const response = await call(requestFor('/api/helper/message', 'POST', bodyFor()), db, ai);
      expect(response.status).toBe(503);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error: 'helper_unavailable' });
      expect(text).not.toContain('provider-secret-model-detail');
      privateResponse(response);
    }
    expect(log).not.toHaveBeenCalled();
  });

  it('bounds model output by characters', async () => {
    ai.run.mockResolvedValueOnce({ response: 'x'.repeat(ANSWER_MAX_CHARS + 5000) });
    const response = await call(requestFor('/api/helper/message', 'POST', bodyFor()), db, ai);
    expect(response.status, await response.clone().text()).toBe(200);
    const data = await response.json();
    expect(data.messages[1].text).toHaveLength(ANSWER_MAX_CHARS);
  });

  it('times out a stalled provider with a safe private error', async () => {
    ai.run.mockImplementationOnce(() => new Promise(() => {}));
    const response = await call(requestFor('/api/helper/message', 'POST', bodyFor()), db, ai);
    expect(ai.run).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'helper_unavailable' });
    privateResponse(response);
  }, 20_000);

  it('rate-limits one hashed visitor and the site without storing raw identity or chat content', async () => {
    const first = await call(requestFor('/api/helper/message', 'POST', bodyFor()), db, ai);
    const cookie = first.headers.get('set-cookie')?.split(';')[0];
    expect(first.status).toBe(200);
    expect(cookie).toMatch(/^__Host-apex\.visit=/);
    for (let attempt = 1; attempt < HELPER_CLIENT_LIMIT.maxAttempts; attempt += 1) {
      expect((await call(requestFor('/api/helper/message', 'POST', bodyFor(), { cookie }), db, ai)).status).toBe(200);
    }
    const limited = await call(requestFor('/api/helper/message', 'POST', bodyFor(), { cookie }), db, ai);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'helper_rate_limited' });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(ai.run).toHaveBeenCalledTimes(HELPER_CLIENT_LIMIT.maxAttempts);
    expect([...db.rows.keys()].some((key) => /^helper_client:[a-f0-9]{64}$/.test(key))).toBe(true);
    expect(db.rows.has('helper_site:global')).toBe(true);
    expect([...db.rows.keys()].join(' ')).not.toContain(cookie.split('=')[1]);
    expect(db.queries.every((sql) => sql.includes('auth_limiter'))).toBe(true);
    expect(db.queries.join(' ')).not.toContain(QUESTION);
    privateResponse(limited);
  });

  it('uses a hashed connecting IP when present so cookie rotation cannot bypass the client budget', async () => {
    const ip = '203.0.113.42';
    for (let attempt = 0; attempt < HELPER_CLIENT_LIMIT.maxAttempts; attempt += 1) {
      const response = await call(requestFor('/api/helper/message', 'POST', bodyFor(), {
        'cf-connecting-ip': ip,
        cookie: `__Host-apex.visit=${'a'.repeat(43)}`,
      }), db, ai);
      expect(response.status).toBe(200);
    }
    const limited = await call(requestFor('/api/helper/message', 'POST', bodyFor(), {
      'cf-connecting-ip': ip,
      cookie: `__Host-apex.visit=${'b'.repeat(43)}`,
    }), db, ai);
    expect(limited.status).toBe(429);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip));
    const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    expect(db.rows.has(`helper_client:${hash}`)).toBe(true);
    expect([...db.rows.keys()].join(' ')).not.toContain(ip);
  });

  it('does not spend the site-wide budget on an already limited client', async () => {
    const ip = '203.0.113.77';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip));
    const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    db.rows.set(`helper_client:${hash}`, {
      window_started_at: Date.now() - 1000,
      attempt_count: HELPER_CLIENT_LIMIT.maxAttempts,
    });
    const response = await call(requestFor('/api/helper/message', 'POST', bodyFor(), {
      'cf-connecting-ip': ip,
    }), db, ai);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: 'helper_rate_limited' });
    expect(ai.run).not.toHaveBeenCalled();
    expect(db.rows.has('helper_site:global')).toBe(false);
  });

  it('does not write a client limiter row when the site-wide daily budget is exhausted', async () => {
    db.rows.set('helper_site:global', {
      window_started_at: Date.now() - 1000,
      attempt_count: HELPER_SITE_LIMIT.maxAttempts,
    });
    const response = await call(requestFor('/api/helper/message', 'POST', bodyFor()), db, ai);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: 'helper_rate_limited' });
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(ai.run).not.toHaveBeenCalled();
    expect([...db.rows.keys()]).toEqual(['helper_site:global']);
    expect(db.writes).toEqual([]);
    privateResponse(response);
  });

  it('resets an expired client window and enforces the fresh client budget', async () => {
    const ip = '203.0.113.78';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip));
    const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const key = `helper_client:${hash}`;
    db.rows.set(key, {
      window_started_at: Date.now() - HELPER_CLIENT_LIMIT.windowMs - 1000,
      attempt_count: HELPER_CLIENT_LIMIT.maxAttempts,
    });

    const response = await call(requestFor('/api/helper/message', 'POST', bodyFor(), {
      'cf-connecting-ip': ip,
    }), db, ai);
    expect(response.status).toBe(200);
    expect(ai.run).toHaveBeenCalledTimes(1);
    expect(db.rows.get(key).attempt_count).toBe(1);
    expect(db.rows.get(key).window_started_at).toBeGreaterThan(Date.now() - 5000);
    expect(db.rows.get('helper_site:global').attempt_count).toBe(1);
  });

  it('resets an expired site-wide window for a fresh client', async () => {
    db.rows.set('helper_site:global', {
      window_started_at: Date.now() - HELPER_SITE_LIMIT.windowMs - 1000,
      attempt_count: HELPER_SITE_LIMIT.maxAttempts,
    });

    const response = await call(requestFor('/api/helper/message', 'POST', bodyFor()), db, ai);
    expect(response.status).toBe(200);
    expect(ai.run).toHaveBeenCalledTimes(1);
    expect(db.rows.get('helper_site:global').attempt_count).toBe(1);
    expect(db.rows.get('helper_site:global').window_started_at).toBeGreaterThan(Date.now() - 5000);
    expect([...db.rows.keys()].filter((key) => key.startsWith('helper_client:'))).toHaveLength(1);
  });
});
