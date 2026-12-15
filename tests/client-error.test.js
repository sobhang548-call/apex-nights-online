import test from "node:test";
import assert from "node:assert/strict";

const oldWindow = globalThis.window;
const oldDocument = globalThis.document;
const oldFetch = globalThis.fetch;

function fixture() {
  const listeners = new Map();
  const calls = [];
  globalThis.window = {
    location: {
      origin: "https://apex-nights.test",
      hostname: "apex-nights.test",
      search: "",
    },
    addEventListener(type, listener) {
      const list = listeners.get(type) || [];
      list.push(listener);
      listeners.set(type, list);
    },
  };
  globalThis.document = {
    getElementById(id) {
      if (id !== "authGate") return null;
      return { classList: { contains: () => false } };
    },
  };
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return Response.json({ ok: true });
  };
  return { listeners, calls };
}

test.after(() => {
  globalThis.window = oldWindow;
  globalThis.document = oldDocument;
  globalThis.fetch = oldFetch;
});

test("browser errors upload a hash and same-origin frames, never the raw message or credentials", async () => {
  const f = fixture();
  const { reportClientError } = await import(
    `../src/client-error.js?case=${Date.now()}`
  );
  const error = new TypeError(
    "Driver password=secret https://apex-nights.test/?token=private",
  );
  error.stack =
    "TypeError: private\n" +
    "    at boot (https://apex-nights.test/src/main.js:93:18)\n" +
    "    at leak (https://other.example/src/secret.js:1:2)\n" +
    "    at query (https://apex-nights.test/src/main.js?token=private:4:5)";
  await reportClientError(error);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, "/api/client-error");
  assert.equal(f.calls[0].init.keepalive, true);
  const body = f.calls[0].body;
  assert.deepEqual(body, {
    name: "TypeError",
    messageHash: body.messageHash,
    stack: ["src/main.js:93:18"],
    screen: "gate",
    version: "2.3.0",
  });
  assert.match(body.messageHash, /^[a-f0-9]{64}$/);
  const uploaded = JSON.stringify(body);
  for (const forbidden of [
    "Driver",
    "password",
    "secret",
    "token",
    "private",
    "other.example",
    "http",
  ]) {
    assert.equal(uploaded.includes(forbidden), false, forbidden);
  }
});

test("browser error reporting is capped and never rejects into the game loop", async () => {
  const f = fixture();
  let attempts = 0;
  globalThis.fetch = async () => {
    attempts += 1;
    throw new Error("offline");
  };
  const { reportClientError } = await import(
    `../src/client-error.js?case=${Date.now()}-cap`
  );
  const results = await Promise.all(
    Array.from({ length: 8 }, () =>
      reportClientError(new Error("same failure")),
    ),
  );
  assert.ok(results.every((result) => result === false));
  assert.equal(attempts, 1);
  assert.equal(f.calls.length, 0);
});

test("installed browser listeners report unhandled errors and rejections", async () => {
  const f = fixture();
  await import(`../src/client-error.js?case=${Date.now()}-listeners`);
  assert.equal(f.listeners.get("error").length, 1);
  assert.equal(f.listeners.get("unhandledrejection").length, 1);
  f.listeners.get("error")[0]({ error: new Error("window failure") });
  f.listeners.get("unhandledrejection")[0]({
    reason: new Error("promise failure"),
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(f.calls.length, 1);
});
