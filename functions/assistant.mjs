// The gate helper: one bounded conversation between one browser and one Qoder Cloud
// Agent. A visitor can only ever name their own text and an application request id —
// the Cloud Session, Agent definition, model and PAT are resolved here and never leave.
//
// Durable state lives as JSON envelopes in the existing settings table. The provider
// has no transactions, so a lock is taken by a compare-and-set against the value text
// that was just read: a lease holder that stopped running cannot overwrite its
// successor, because the successor has already rewritten that text.
import { CloudAgentsError, createCloudAgentsClient, ensureCloudResources } from './cloud-agents.mjs';
import { encodeSSE, readSSE } from './sse.mjs';
import { AppError, rows } from './http.mjs';

// Host-issued mapping (get_context.runtime.cloudAgents.apiOrigin). Never the website
// hostname, never the Sites management origin, and no documentation example.
const CLOUD_ORIGIN = 'https://api.qoder.com';
// This deployment environment and this site: a redeploy must reuse the Agent and
// Environment it already allocated instead of opening a second pair.
const SITE_SCOPE = 'apex-nights:01a1a137-8480-7c42-97c9-86e59c046f3f';

export const PROMPT_MAX_CHARS = 1200;
const HISTORY_MAX_MESSAGES = 24;
const SCAN_PAGES = 6;
const DRAFT_MAX_CHARS = 20000;
const LEASE_MS = 25000;
const LOCK_WAIT_MS = 5000;
const LOCK_RETRY_MS = 80;
const STREAM_LIFETIME_MS = 40000;
const KEEPALIVE_MS = 10000;

const MODEL_KEY = 'helper:model';
const SYSTEM_PROMPT = [
  'You are the APEX NIGHTS helper, shown on the sign-in and create-account screen.',
  'Help one visitor at a time with this site: signing in, creating an account, the name',
  'and password rules, a lost session, an account on hold, and how to start the game.',
  'The account rules are: a driver name is 3 to 24 characters, letters and numbers only;',
  'a real name is required on a new account, 2 to 60 characters; a password needs at least',
  '8 characters; one browser holds one account, so creating a second replaces the first;',
  'entering the game is what counts as a visit; a suspended account is on hold until the',
  'site owner reopens it, and a hold older than 7 days deletes the account.',
  'Never ask for or repeat a password, a session cookie or any other secret. Never claim',
  'you changed an account: you can only explain, and tell the driver what to do next.',
  "Answer in the visitor's language, in plain text, in at most three short paragraphs.",
].join(' ');

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const iso = (ms) => new Date(ms).toISOString();
const encode = (value) => JSON.stringify(value);

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

let cloudClient = null;

// The client reads the platform Secret on every request, so nothing here holds a token.
export function cloud() {
  if (cloudClient === null) cloudClient = createCloudAgentsClient({ origin: CLOUD_ORIGIN });
  return cloudClient;
}

// A 4xx or a request that never left is proof nothing was written; anything else keeps
// the intent unresolved, because an unknown outcome is not a rejection.
function retryable(error) {
  return error instanceof CloudAgentsError && ['rejected', 'not_sent'].includes(error.outcome);
}

// Provider errors never reach the browser as provider text: the code is chosen here and
// the status is the one the client already decided is safe to show.
function asAppError(error) {
  if (error instanceof AppError) return error;
  if (error instanceof CloudAgentsError) {
    const code = ['ai_not_configured', 'ai_access_denied'].includes(error.code) ? 'helper_unavailable'
      : error.code === 'ai_rate_limited' ? 'helper_rate_limited'
      : error.code === 'ai_initialization_pending' ? 'helper_initializing'
      : error.code === 'ai_conflict' ? 'helper_busy' : 'helper_unavailable';
    return new AppError(code, error.status);
  }
  return new AppError('helper_unavailable', 503);
}

// ── durable envelopes ────────────────────────────────────────────────────────────────

// Absent is a real answer here: a browser that never opened the helper has no record,
// and that is the idle state rather than a storage fault.
async function readEnvelope(db, key, { absentAsNull = false } = {}) {
  const found = rows(await db.from('settings').select('key,value').eq('key', key).limit(1));
  if (found.length === 0) {
    if (absentAsNull) return null;
    throw new AppError('helper_state_missing', 503);
  }
  let envelope;
  try {
    envelope = JSON.parse(found[0].value);
  } catch {
    throw new AppError('helper_state_corrupt', 503);
  }
  const lease = envelope?.lease;
  if (!envelope || !Number.isSafeInteger(envelope.rev) || !lease || typeof lease.owner !== 'string'
    || !Number.isSafeInteger(lease.until)) {
    throw new AppError('helper_state_corrupt', 503);
  }
  return { text: found[0].value, rev: envelope.rev, lease, data: envelope.data ?? null };
}

async function writeEnvelope(db, key, expectText, envelope) {
  const written = rows(await db.from('settings')
    .update({ value: encode(envelope), updated_at: iso(Date.now()) })
    .eq('key', key).eq('value', expectText).select('key'));
  return written.length === 1;
}

export async function withLock(db, key, callback) {
  rows(await db.from('settings').insertIfAbsent({
    key, value: encode({ rev: 0, lease: { owner: '', until: 0 }, data: null }),
  }, { onConflict: 'key' }).select('key'));

  const owner = crypto.randomUUID();
  const deadline = Date.now() + LOCK_WAIT_MS;
  let acquired = null;
  while (acquired === null) {
    const row = await readEnvelope(db, key);
    const heldByOther = row.lease.owner !== '' && row.lease.until > Date.now();
    if (!heldByOther) {
      const next = { rev: row.rev + 1, lease: { owner, until: Date.now() + LEASE_MS }, data: row.data };
      if (await writeEnvelope(db, key, row.text, next)) acquired = true;
    }
    if (acquired === null) {
      if (Date.now() >= deadline) throw new AppError('helper_busy', 503);
      await sleep(LOCK_RETRY_MS);
    }
  }

  // Every touch inside the callback re-checks ownership first, so an expired lease turns
  // the next write into a fenced failure instead of a silent overwrite.
  const fresh = async () => {
    const row = await readEnvelope(db, key);
    if (row.lease.owner !== owner) throw new AppError('helper_fenced', 503);
    return row;
  };
  try {
    return await callback({
      read: async () => (await fresh()).data,
      write: async (data) => {
        const row = await fresh();
        if (!(await writeEnvelope(db, key, row.text, { rev: row.rev + 1, lease: row.lease, data }))) {
          throw new AppError('helper_fenced', 503);
        }
      },
      assertHeld: async () => { await fresh(); },
    });
  } finally {
    const row = await readEnvelope(db, key).catch(() => null);
    if (row !== null && row.lease.owner === owner) {
      await writeEnvelope(db, key, row.text, {
        rev: row.rev + 1, lease: { owner: '', until: 0 }, data: row.data,
      }).catch(() => false);
    }
  }
}

const conversationKey = (principal) => `helper:conv:${principal.digest}`;

// ── the model choice, kept stable across redeploys ───────────────────────────────────

// The cheapest enabled model wins, ties broken by id, and the pick is stored: an Agent
// definition that changed its model would fingerprint differently and allocate a second
// Agent for no reason.
async function selectedModel(client) {
  const listed = await client.request('/api/v1/cloud/models');
  const items = Array.isArray(listed?.data) ? listed.data
    : Array.isArray(listed?.items) ? listed.items : null;
  if (items === null) throw new AppError('helper_unavailable', 503);
  return items
    .filter((item) => item && typeof item.id === 'string' && item.is_enabled !== false)
    .sort((a, b) => (Number(a.price_factor ?? 1) - Number(b.price_factor ?? 1))
      || a.id.localeCompare(b.id))[0]?.id ?? null;
}

async function pinnedModel(db, client) {
  return withLock(db, MODEL_KEY, async (lease) => {
    const stored = await lease.read();
    if (typeof stored === 'string' && stored) return stored;
    const enabled = await selectedModel(client);
    if (enabled === null) throw new AppError('helper_unavailable', 503);
    await lease.write(enabled);
    return enabled;
  });
}

// ── Agent and Environment: allocated once, reused after ──────────────────────────────

async function resourceBinding(db, client) {
  const model = await pinnedModel(db, client);
  return ensureCloudResources({
    client,
    coordinator: { withLock: (key, callback) => withLock(db, `helper:res:${key}`, callback) },
    applicationScope: SITE_SCOPE,
    agent: {
      name: 'APEX NIGHTS helper',
      model,
      system: SYSTEM_PROMPT,
      tools: [],
      metadata: { app: 'apex-nights-helper', purpose: 'support' },
    },
    environment: { name: 'APEX NIGHTS helper environment', config: { type: 'cloud' } },
  });
}

// Pages are followed to the end within a bound; an incomplete scan is never read as
// "this does not exist", which is why the caller is told whether it finished.
async function scanPages(client, path, onItem) {
  const cursors = new Set();
  let page;
  for (let index = 0; index < SCAN_PAGES; index += 1) {
    const listed = await client.request(`${path}${page ? `&page=${encodeURIComponent(page)}` : ''}`);
    if (!Array.isArray(listed?.data)) throw new AppError('helper_unavailable', 503);
    for (const item of listed.data) onItem(item);
    if (!listed.has_more) return true;
    if (typeof listed.next_page !== 'string' || !listed.next_page || cursors.has(listed.next_page)) {
      throw new AppError('helper_unavailable', 503);
    }
    cursors.add(listed.next_page);
    page = listed.next_page;
  }
  return false;
}

// Sessions are found again by the exact metadata the create request carried, never by
// "the newest session", so a lost response can be reconciled without allocating twice.
async function findSession(client, digest) {
  const wanted = { app: 'apex-nights-helper', purpose: 'support', owner: digest };
  const found = [];
  const complete = await scanPages(client, '/api/v1/cloud/sessions?limit=100', (item) => {
    if (!item?.archived_at && Object.entries(wanted).every(([key, value]) => item.metadata?.[key] === value)) {
      found.push(item);
    }
  });
  if (found.length > 1) throw new AppError('helper_conflict', 409);
  if (found.length === 1 && typeof found[0].id === 'string' && /^sess_/.test(found[0].id)) return found[0].id;
  if (!complete) throw new AppError('helper_unavailable', 503);
  return null;
}

export async function openConversation(db, client, principal) {
  return withLock(db, conversationKey(principal), async (lease) => {
    const record = await lease.read();
    if (record?.state === 'ready') return record;
    if (record?.state === 'creating' || record?.state === 'unknown') {
      // Reconcile the outstanding intent before anything else, and never create a
      // second Session just because the first result is unknown.
      const found = await findSession(client, principal.digest);
      await lease.assertHeld();
      if (found === null) throw new AppError('helper_initializing', 202);
      const ready = { ...record, state: 'ready', session_id: found };
      await lease.write(ready);
      return ready;
    }
    const binding = await resourceBinding(db, client);
    await lease.write({ state: 'creating', binding });
    await lease.assertHeld();
    let created;
    try {
      created = await client.request('/api/v1/cloud/sessions', {
        method: 'POST',
        body: {
          ...binding,
          title: 'APEX NIGHTS helper',
          metadata: { app: 'apex-nights-helper', purpose: 'support', owner: principal.digest },
        },
      });
    } catch (error) {
      await lease.write({ state: retryable(error) ? 'rejected' : 'unknown', binding });
      throw asAppError(error);
    }
    if (typeof created?.id !== 'string' || !/^sess_[A-Za-z0-9_-]+$/.test(created.id)) {
      await lease.write({ state: 'unknown', binding });
      throw new AppError('helper_unavailable', 503);
    }
    const ready = {
      state: 'ready', session_id: created.id, binding,
      opened_at: iso(Date.now()), turn: null, last_event_id: null,
    };
    await lease.write(ready);
    return ready;
  });
}

// ── history, projection and the one live turn ────────────────────────────────────────

function projected(event) {
  const role = event?.type === 'user.message' ? 'user'
    : event?.type === 'agent.message' ? 'assistant' : '';
  if (role === '' || typeof event?.id !== 'string') return null;
  const text = (Array.isArray(event.content) ? event.content : [])
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text).join('');
  return text ? { id: event.id, role, text } : null;
}

// The reply is the first assistant message after this turn's own user event, which is
// what ties an answer to a send. Matching on the text alone would not.
function turnReply(events, eventIds) {
  const sent = new Set(eventIds);
  const at = events.findIndex((event) => sent.has(event?.id));
  if (at < 0) return null;
  for (let index = at + 1; index < events.length; index += 1) {
    const message = projected(events[index]);
    if (message?.role === 'assistant') return message;
  }
  return null;
}

function userPrompt(raw) {
  if (typeof raw !== 'string') throw new AppError('invalid_input', 400);
  const text = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim();
  if (!text || [...text].length > PROMPT_MAX_CHARS) throw new AppError('helper_prompt', 400);
  return text;
}

function sentEventIds(result) {
  const list = Array.isArray(result?.events) ? result.events
    : Array.isArray(result?.data) ? result.data : Array.isArray(result) ? result : [];
  return list.map((event) => event?.id).filter((id) => typeof id === 'string' && /^evt_/.test(id));
}

function stateOf(record) {
  const turn = record?.turn;
  if (!turn) return 'idle';
  if (turn.state === 'answered') return 'completed';
  if (turn.state === 'rejected') return 'failed';
  if (turn.state === 'sent') return 'running';
  return 'pending';
}

// Read-side work, always under the conversation lease: settle the turn from history,
// advance the cursor only over a reply that was actually seen, and never re-send.
async function settle(client, lease) {
  const record = await lease.read();
  if (record?.state !== 'ready') throw new AppError('helper_initializing', 202);
  const events = [];
  const complete = await scanPages(client,
    `/api/v1/cloud/sessions/${record.session_id}/events?order=asc&limit=100`, (item) => events.push(item));
  const messages = events.map(projected).filter((item) => item !== null);
  let next = record;
  if (record.turn && record.turn.state !== 'rejected') {
    const reply = turnReply(events, record.turn.event_ids);
    if (reply !== null && record.last_event_id !== reply.id) {
      next = { ...record, turn: { ...record.turn, state: 'answered' }, last_event_id: reply.id };
      await lease.write(next);
    } else if (reply === null && !complete) {
      // The scan ran out of pages, so the absence of a reply proves nothing.
      next = { ...record, turn: { ...record.turn, scan_incomplete: true } };
      await lease.write(next);
    }
  }
  return {
    state: stateOf(next),
    complete,
    messages: messages.slice(-HISTORY_MAX_MESSAGES),
    request_id: next.turn?.request_id ?? '',
  };
}

export async function reconcile(db, client, principal) {
  return withLock(db, conversationKey(principal), (lease) => settle(client, lease));
}

// Only a request id that matches the outstanding turn is accepted, and a duplicate of a
// settled turn returns that turn instead of dispatching the same text twice.
function reusable(record, requestId, fingerprint) {
  const turn = record?.turn;
  if ((record.requests || []).includes(requestId) && turn?.request_id !== requestId) throw new AppError('helper_duplicate', 409);
  if (!turn) return null;
  if (turn.request_id === requestId) {
    if (turn.fingerprint !== fingerprint) throw new AppError('helper_duplicate', 409);
    return turn;
  }
  if (['answered', 'rejected'].includes(turn.state)) return null;
  throw new AppError('helper_running', 409);
}

export async function sendTurn(db, client, principal, requestId, raw) {
  const text = userPrompt(raw);
  const fingerprint = await sha256(text);
  return withLock(db, conversationKey(principal), async (lease) => {
    let record = await lease.read();
    if (record?.state !== 'ready') throw new AppError('helper_initializing', 202);
    if (reusable(record, requestId, fingerprint) === null) {
      if ((record.requests || []).length >= 100) throw new AppError('helper_rate_limited', 429);
      record = { ...record, requests: [...(record.requests || []), requestId] };
      const turn = { request_id: requestId, fingerprint, state: 'pending', started_at: iso(Date.now()), event_ids: [] };
      await lease.write({ ...record, turn });
      await lease.assertHeld();
      let result;
      try {
        result = await client.request(`/api/v1/cloud/sessions/${record.session_id}/events`, {
          method: 'POST',
          body: { events: [{ type: 'user.message', content: [{ type: 'text', text }] }] },
        });
      } catch (error) {
        // 'rejected' means the provider proved the message was not queued, so this same
        // request id may dispatch once more; anything else stays pending until reconciled.
        await lease.write({ ...record, turn: { ...turn, state: retryable(error) ? 'rejected' : 'pending' } });
        throw asAppError(error);
      }
      await lease.write({ ...record, turn: { ...turn, state: 'sent', event_ids: sentEventIds(result) } });
    }
    return settle(client, lease);
  });
}

// The buffered message is the canonical reply, so it is what the cursor and the turn
// state advance over — once, and only while this turn is still the outstanding one.
async function persistReply(db, client, principal, message, requestId) {
  return withLock(db, conversationKey(principal), async (lease) => {
    const record = await lease.read();
    if (record?.turn?.request_id !== requestId) return false;
    const result = await settle(client, lease);
    const updated = await lease.read();
    return result.state === 'completed' && updated.last_event_id === message.id;
  });
}

// ── the projected stream the browser reads ───────────────────────────────────────────

// Only the turn's own draft and its status go out. Thinking, tools, account metadata and
// raw upstream bodies stay with the upstream connection, which is closed in a finally.
export function helperStreamResponse(db, client, principal, signal, headers = {}) {
  const lifetime = new AbortController();
  const stop = () => lifetime.abort();
  if (signal?.aborted) stop();
  else signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, STREAM_LIFETIME_MS);

  const stream = new ReadableStream({
    async start(controller) {
      const drafts = new Map();
      let draftedChars = 0;
      let settled = false;
      const close = (update) => {
        if (settled) return;
        settled = true;
        if (update) controller.enqueue(encodeSSE('helper', update));
        controller.close();
      };
      let upstream = null;
      try {
        const opened = (await readEnvelope(db, conversationKey(principal), { absentAsNull: true }))?.data;
        if (opened?.state !== 'ready' || !opened.turn) {
          close({ state: 'pending' });
          return;
        }
        upstream = await client.openStream(opened.session_id, {
          lastEventId: opened.last_event_id || undefined,
          signal: lifetime.signal,
        });
        const snapshot = await reconcile(db, client, principal);
        if (snapshot.request_id !== opened.turn.request_id) {
          close({ state: 'pending' });
          return;
        }
        if (snapshot.state === 'completed') {
          const reply = snapshot.messages.filter(item => item.role === 'assistant').at(-1);
          close(reply ? { state: 'completed', id: reply.id, text: reply.text } : { state: 'pending' });
          return;
        }
        controller.enqueue(encodeSSE('helper', { state: 'ready' }));
        const frames = readSSE(upstream.body, { maxFrameChars: DRAFT_MAX_CHARS, signal: lifetime.signal })[Symbol.asyncIterator]();
        let pending = frames.next();
        while (!settled) {
          const beat = new Promise((resolve) => { setTimeout(() => resolve('beat'), KEEPALIVE_MS); });
          const race = await Promise.race([pending.then((step) => ({ step })), beat]);
          if (race === 'beat') {
            // A comment frame keeps the connection recognised as alive without
            // pretending it carries progress.
            controller.enqueue(new TextEncoder().encode(': keepalive\n\n'));
            continue;
          }
          const { done, value } = race.step;
          if (done) {
            // End of stream without a reply: pending, not success. The browser
            // reconnects or reads history, and never re-sends the prompt.
            close({ state: 'pending' });
            break;
          }
          pending = frames.next();
          let frame;
          try {
            frame = JSON.parse(value.data);
          } catch {
            throw new AppError('helper_unavailable', 503);
          }
          const kind = typeof frame?.type === 'string' ? frame.type : value.event;
          const id = typeof frame?.event_id === 'string' ? frame.event_id : '';
          if (kind === 'event_delta' && /^evt_/.test(id)) {
            const piece = frame?.delta?.content?.text;
            if (typeof piece === 'string' && draftedChars + piece.length <= DRAFT_MAX_CHARS) {
              draftedChars += piece.length;
              const text = `${drafts.get(id) ?? ''}${piece}`;
              drafts.set(id, text);
              controller.enqueue(encodeSSE('helper', { state: 'drafting', id, text }));
            }
          } else if (kind === 'agent.message') {
            const message = projected(frame);
            if (message !== null) {
              const matched = await persistReply(db, client, principal, message, opened.turn.request_id);
              close(matched ? { state: 'completed', id: message.id, text: message.text } : { state: 'pending' });
            } else {
              close({ state: 'pending' });
            }
            break;
          }
        }
      } catch (error) {
        // An exception must not leave the client holding an empty HTTP 200 stream.
        const code = error instanceof AppError ? error.code : 'helper_unavailable';
        close({ state: ['helper_running', 'helper_busy', 'helper_initializing'].includes(code) ? 'pending' : 'failed' });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        upstream?.close();
      }
    },
    cancel() {
      clearTimeout(timer);
      stop();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'cache-control': 'no-store, no-transform',
      'content-type': 'text/event-stream',
      'x-accel-buffering': 'no',
      ...headers,
    },
  });
}

// ── the principal, and what the screen is allowed to know ────────────────────────────

// A signed-in driver is the player id; otherwise it is the browser's own visitor digest.
// Neither can be supplied by the request body.
export async function helperPrincipal(signed, visit) {
  const source = signed?.state === 'valid' ? `player:${signed.session.playerId}` : `browser:${visit.key}`;
  return { digest: await sha256(source), signedIn: signed?.state === 'valid' };
}

export async function helperStatus(db, client, principal) {
  const envelope = await readEnvelope(db, conversationKey(principal), { absentAsNull: true });
  const record = envelope?.data ?? null;
  if (!record || record.state !== 'ready') {
    return { state: 'idle', complete: true, messages: [], request_id: '', initialized: false };
  }
  const settled = await reconcile(db, client, principal);
  return { ...settled, initialized: true };
}
