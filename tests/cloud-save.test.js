import test from "node:test";
import assert from "node:assert/strict";
import { ProgressSync } from "../src/cloud-save.js";

const career = (money, updatedAt) => ({
  v: 1,
  money,
  active: "sp320",
  owned: { sp320: {} },
  completed: [],
  best: {},
  wins: 0,
  races: 0,
  visitedGarage: false,
  timeOfDay: 18,
  position: { x: 0, z: 0, yaw: 0 },
  trapBest: {},
  driftBest: {},
  speedRecord: 0,
  parkourBest: 0,
  jumpBest: 0,
  createdAt: 100,
  updatedAt,
});

function fixture({
  local = career(1000, 200),
  cloud = null,
  failWrites = 0,
  onRemoteRestore = null,
  createLocal = () => ({
    ...career(8500, Date.now()),
    settings: { quality: "medium" },
  }),
} = {}) {
  let stored =
    local === null ? null : { ...local, settings: { quality: "ultra" } };
  let server = cloud
    ? { payload: cloud, revision: 3, updatedAt: cloud.updatedAt }
    : null;
  let failures = failWrites;
  const calls = [];
  const timers = [];
  const request = async (path, body) => {
    calls.push({ path, body });
    if (path === "/api/save" && !body)
      return { ok: true, data: { save: server } };
    if (failures > 0) {
      failures--;
      return { ok: false, code: "network" };
    }
    if ((server?.revision ?? null) !== body.revision)
      return { ok: false, code: "save_conflict", data: { save: server } };
    server = {
      payload: body.save,
      revision: (server?.revision ?? 0) + 1,
      updatedAt: body.save.updatedAt,
    };
    return { ok: true, data: { save: server } };
  };
  const sync = new ProgressSync({
    request,
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    schedule: (fn) => timers.push(fn),
    createLocal,
    onRemoteRestore,
  });
  return {
    sync,
    calls,
    timers,
    get stored() {
      return stored;
    },
    get server() {
      return server;
    },
    setServer(value) {
      server = value;
    },
    runTimers: async () => {
      while (timers.length) await timers.shift()();
    },
  };
}

test("flush reports whether the latest career is confirmed in the cloud", async () => {
  const f = fixture({ failWrites: 1 });
  f.sync.revision = 3;
  f.sync.ready = true;
  f.sync.dirty = true;
  assert.equal(await f.sync.flush(), false);
  assert.equal(f.server, null);
  assert.equal(await f.runTimers(), undefined);
  assert.equal(f.server.payload.money, 1000);
  assert.equal(await f.sync.flush(), true);
});

test("a clean flush is already confirmed without another request", async () => {
  const f = fixture();
  f.sync.ready = true;
  assert.equal(await f.sync.flush(), true);
  assert.equal(f.calls.length, 0);
});

test("initial restore picks the newest career and preserves local settings", async () => {
  const f = fixture({
    cloud: { ...career(9000, 300), settings: { quality: "low" } },
  });
  await f.sync.initialize();
  assert.equal(f.stored.money, 9000);
  assert.equal(f.stored.settings.quality, "ultra");
  assert.equal(f.sync.revision, 3);
  assert.equal(
    f.calls.some((call) => call.body && "settings" in call.body.save),
    false,
  );
});

test("initial restore uploads a newer local career", async () => {
  const f = fixture({ local: career(10000, 400), cloud: career(9000, 300) });
  await f.sync.initialize();
  await f.runTimers();
  assert.equal(f.server.payload.money, 10000);
  assert.equal(f.server.revision, 4);
});

test("offline restore remains local and queued writes retry", async () => {
  const f = fixture({ failWrites: 2, cloud: career(9000, 300) });
  f.sync.initialize = async () => {};
  f.sync.revision = 3;
  f.sync.ready = true;
  f.stored.money = 1200;
  f.stored.updatedAt = 500;
  f.sync.changed(f.stored);
  await f.runTimers();
  assert.equal(f.stored.money, 1200);
  assert.equal(f.server.payload.money, 1200);
  assert.equal(
    f.calls.filter((call) => call.path === "/api/save" && call.body).length,
    3,
  );
});

test("revision conflict reconciles newest progress without changing settings", async () => {
  const f = fixture({ local: career(1000, 200), cloud: career(9000, 300) });
  await f.sync.initialize();
  f.stored.money = 5000;
  f.stored.updatedAt = 400;
  f.sync.revision = 2;
  f.sync.changed(f.stored);
  await f.runTimers();
  assert.equal(f.stored.money, 5000);
  assert.equal(f.stored.settings.quality, "ultra");
  assert.equal(f.server.payload.money, 5000);
  assert.equal(f.sync.revision, 4);
});

test("newer conflicting cloud progress replaces local progress", async () => {
  const f = fixture({ local: career(1000, 200), cloud: career(9000, 300) });
  await f.sync.initialize();
  f.stored.money = 5000;
  f.stored.updatedAt = 400;
  f.sync.revision = 2;
  f.setServer({ payload: career(12000, 500), revision: 3, updatedAt: 500 });
  f.sync.changed(f.stored);
  await f.runTimers();
  assert.equal(f.stored.money, 12000);
  assert.equal(f.stored.settings.quality, "ultra");
  assert.equal(f.sync.revision, 3);
  assert.equal(f.timers.length, 0);
});

test("a fresh device restores cloud progress without uploading a synthetic career", async () => {
  const f = fixture({ local: null, cloud: career(99000, 300) });
  await f.sync.initialize();
  await f.runTimers();
  assert.equal(f.stored.money, 99000);
  assert.equal(f.stored.settings.quality, "medium");
  assert.equal(f.calls.filter((call) => call.body).length, 0);
  assert.equal(f.server.payload.money, 99000);
});

test("a failed fresh restore reads again before uploading and keeps an untouched career local", async () => {
  let stored = null;
  let reads = 0;
  const timers = [];
  const writes = [];
  const sync = new ProgressSync({
    request: async (path, body) => {
      if (body) {
        writes.push(body);
        return {
          ok: true,
          data: { save: { payload: body.save, revision: 1 } },
        };
      }
      reads++;
      return reads === 1
        ? { ok: false, code: "network" }
        : {
            ok: true,
            data: { save: { payload: career(99000, 300), revision: 3 } },
          };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    createLocal: () => ({
      ...career(8500, Date.now()),
      settings: { quality: "medium" },
    }),
    schedule: (fn) => timers.push(fn),
  });
  await sync.initialize();
  assert.equal(stored.money, 8500);
  assert.equal(writes.length, 0);
  await timers.shift()();
  assert.equal(stored.money, 99000);
  assert.equal(writes.length, 0);
  assert.equal(sync.dirty, false);
});

test("runtime changes do not turn a synthetic offline career into cloud progress", async () => {
  let stored = null;
  let reads = 0;
  const timers = [];
  const writes = [];
  const sync = new ProgressSync({
    request: async (_path, body) => {
      if (body) {
        writes.push(body);
        return {
          ok: true,
          data: { save: { payload: body.save, revision: 4 } },
        };
      }
      reads++;
      return reads === 1
        ? { ok: false, code: "network" }
        : {
            ok: true,
            data: { save: { payload: career(99000, 300), revision: 3 } },
          };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    createLocal: () => ({
      ...career(8500, Date.now()),
      settings: { quality: "medium" },
    }),
    schedule: (fn) => timers.push(fn),
  });
  await sync.initialize();
  stored.timeOfDay = 12;
  stored.position = { x: 40, z: 50, yaw: 1 };
  stored.owned.sp320.fuel = 90;
  sync.changed();
  await timers.shift()();
  assert.equal(stored.money, 99000);
  assert.equal(writes.length, 0);
});

test("a failed fresh restore merges genuine offline progress into a newer cloud career", async () => {
  const now = Date.now();
  let stored = null;
  let reads = 0;
  const timers = [];
  const writes = [];
  const cloud = { ...career(99000, now - 1000), createdAt: now - 5000 };
  const sync = new ProgressSync({
    request: async (path, body) => {
      if (body) {
        writes.push(body);
        return {
          ok: true,
          data: { save: { payload: body.save, revision: 4 } },
        };
      }
      reads++;
      return reads === 1
        ? { ok: false, code: "network" }
        : { ok: true, data: { save: { payload: cloud, revision: 3 } } };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    createLocal: () => ({
      ...career(8500, now),
      settings: { quality: "medium" },
    }),
    schedule: (fn) => timers.push(fn),
  });
  await sync.initialize();
  stored.money += 1000;
  stored.updatedAt = now + 100;
  sync.changed();
  await timers.shift()();
  assert.equal(stored.money, 100000);
  assert.equal(stored.createdAt, cloud.createdAt);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].save.money, 100000);
  assert.ok(writes[0].save.updatedAt > cloud.updatedAt);
});

test("a deferred cloud restore requests runtime rehydration", async () => {
  let stored = null;
  let reads = 0;
  let restores = 0;
  const timers = [];
  const cloud = career(99000, Date.now() + 1000);
  const sync = new ProgressSync({
    request: async () => {
      reads++;
      return reads === 1
        ? { ok: false, code: "network" }
        : { ok: true, data: { save: { payload: cloud, revision: 3 } } };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    createLocal: () => ({
      ...career(8500, Date.now()),
      settings: { quality: "medium" },
    }),
    onRemoteRestore: () => {
      restores++;
    },
    schedule: (fn) => timers.push(fn),
  });
  await sync.initialize();
  await timers.shift()();
  assert.equal(stored.money, 99000);
  assert.equal(restores, 1);
});

test("a failed cloud persistence is surfaced without marking the restore uploaded", async () => {
  let stored = { ...career(1000, 200), settings: {} };
  const sync = new ProgressSync({
    request: async () => ({
      ok: true,
      data: { save: { payload: career(9000, 300), revision: 3 } },
    }),
    loadLocal: () => stored,
    persistLocal: () => false,
    schedule: () => {},
  });
  await sync.initialize();
  assert.equal(sync.persistenceFailed, true);
  assert.equal(sync.dirty, false);
});

test("equal timestamps prefer cloud progress over divergent local progress", async () => {
  const f = fixture({ local: career(1000, 300), cloud: career(9000, 300) });
  await f.sync.initialize();
  assert.equal(f.stored.money, 9000);
  assert.equal(f.sync.dirty, false);
});

test("a remote conflict winner requests runtime rehydration instead of autosaving stale state", async () => {
  let restores = 0;
  const f = fixture({
    local: career(1000, 200),
    cloud: career(9000, 300),
    onRemoteRestore: () => {
      restores++;
    },
  });
  await f.sync.initialize();
  f.stored.money = 5000;
  f.stored.updatedAt = 400;
  f.sync.revision = 2;
  f.setServer({ payload: career(12000, 500), revision: 3, updatedAt: 500 });
  f.sync.changed(f.stored);
  await f.runTimers();
  assert.equal(f.stored.money, 12000);
  assert.equal(restores, 1);
});

test("terminal save errors stop retrying while transient errors back off", async () => {
  let calls = 0;
  const delays = [];
  const timers = [];
  let stored = { ...career(1000, 200), settings: {} };
  const sync = new ProgressSync({
    request: async () => {
      calls++;
      return { ok: false, code: "invalid_save" };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    schedule: (fn, delay) => {
      delays.push(delay);
      timers.push(fn);
    },
  });
  sync.revision = 1;
  sync.ready = true;
  sync.changed(stored);
  await timers.shift()();
  assert.equal(calls, 1);
  assert.equal(sync.terminalError, "invalid_save");
  assert.equal(timers.length, 0);

  let transientCalls = 0;
  const transientTimers = [];
  const transient = new ProgressSync({
    request: async () => {
      transientCalls++;
      return { ok: false, code: "network" };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    schedule: (fn, delay) => {
      delays.push(delay);
      transientTimers.push(fn);
    },
  });
  transient.revision = 1;
  transient.ready = true;
  transient.changed(stored);
  await transientTimers.shift()();
  await transientTimers.shift()();
  assert.equal(transientCalls, 2);
  assert.deepEqual(delays.filter(Number.isFinite).slice(-2), [5000, 10000]);
});

async function fRun(timers) {
  while (timers.length) await timers.shift()();
}

test("a conflict with a missing row retries creation at a null revision", async () => {
  let row = null;
  let calls = 0;
  let stored = { ...career(1000, 200), settings: {} };
  const timers = [];
  const sync = new ProgressSync({
    request: async (_path, body) => {
      calls++;
      if (calls === 1)
        return { ok: false, code: "save_conflict", data: { save: null } };
      assert.equal(body.revision, null);
      row = { payload: body.save, revision: 1 };
      return { ok: true, data: { save: row } };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    schedule: (fn) => timers.push(fn),
  });
  sync.revision = 4;
  sync.ready = true;
  sync.changed(stored);
  await timers.shift()();
  if (timers.length) await timers.shift()();
  assert.equal(row.payload.money, 1000);
  assert.equal(sync.revision, 1);
});

test("progress replaced during a conflicting POST is retained and retried", async () => {
  let stored = { ...career(1000, 200), settings: { quality: "ultra" } };
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const timers = [];
  const bodies = [];
  const sync = new ProgressSync({
    request: async (_path, body) => {
      if (!body)
        return {
          ok: true,
          data: { save: { payload: career(9000, 300), revision: 3 } },
        };
      bodies.push(body);
      if (bodies.length === 1) {
        await pending;
        return {
          ok: false,
          code: "save_conflict",
          data: { save: { payload: career(12000, 500), revision: 4 } },
        };
      }
      return { ok: true, data: { save: { payload: body.save, revision: 5 } } };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    schedule: (fn) => timers.push(fn),
  });
  await sync.initialize();
  stored = { ...career(5000, 400), settings: { quality: "ultra" } };
  sync.revision = 2;
  sync.changed();
  const flushing = timers.shift()();
  stored = { ...career(7000, 600), settings: { quality: "ultra" } };
  sync.changed();
  release();
  await flushing;
  assert.equal(stored.money, 7000);
  await timers.shift()();
  assert.equal(bodies[1].save.money, 7000);
  assert.equal(sync.revision, 5);
});

test("progress changed during a conflicting POST survives a newer cloud timestamp", async () => {
  let stored = { ...career(5000, 400), settings: { quality: "ultra" } };
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const timers = [];
  const bodies = [];
  const sync = new ProgressSync({
    request: async (_path, body) => {
      if (!body)
        return {
          ok: true,
          data: { save: { payload: career(9000, 300), revision: 3 } },
        };
      bodies.push(body);
      if (bodies.length === 1) {
        await pending;
        return {
          ok: false,
          code: "save_conflict",
          data: { save: { payload: career(12000, 8000), revision: 4 } },
        };
      }
      return { ok: true, data: { save: { payload: body.save, revision: 5 } } };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    schedule: (fn) => timers.push(fn),
  });
  await sync.initialize();
  stored = { ...career(5000, 400), settings: { quality: "ultra" } };
  sync.revision = 2;
  sync.changed();
  const flushing = timers.shift()();
  stored = { ...career(7000, 600), settings: { quality: "ultra" } };
  sync.changed();
  release();
  await flushing;
  assert.equal(stored.money, 7000);
  assert.ok(stored.updatedAt > 8000);
  await timers.shift()();
  assert.equal(bodies[1].save.money, 7000);
  assert.equal(sync.revision, 5);
});

test("runtime-only changes during a conflicting POST do not outrank cloud progress", async () => {
  let stored = { ...career(5000, 400), settings: { quality: "ultra" } };
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const timers = [];
  const bodies = [];
  let restores = 0;
  const sync = new ProgressSync({
    request: async (_path, body) => {
      if (!body)
        return {
          ok: true,
          data: { save: { payload: career(9000, 300), revision: 3 } },
        };
      bodies.push(body);
      if (bodies.length === 1) {
        await pending;
        return {
          ok: false,
          code: "save_conflict",
          data: { save: { payload: career(12000, 8000), revision: 4 } },
        };
      }
      return { ok: true, data: { save: { payload: body.save, revision: 5 } } };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    onRemoteRestore: () => {
      restores++;
    },
    schedule: (fn) => timers.push(fn),
  });
  await sync.initialize();
  stored = { ...career(5000, 400), settings: { quality: "ultra" } };
  sync.revision = 2;
  sync.changed();
  const flushing = timers.shift()();
  stored.timeOfDay = 12;
  stored.position = { x: 40, z: 50, yaw: 1 };
  stored.owned.sp320.fuel = 90;
  stored.updatedAt = 9000;
  sync.changed();
  release();
  await flushing;
  assert.equal(stored.money, 12000);
  assert.equal(stored.settings.quality, "ultra");
  assert.equal(bodies.length, 1);
  assert.equal(restores, 1);
  assert.equal(sync.dirty, false);
});

test("a missing account service is terminal instead of retrying forever", async () => {
  const timers = [];
  const sync = new ProgressSync({
    request: async () => ({ ok: false, code: "not_found" }),
    loadLocal: () => null,
    persistLocal: () => true,
    createLocal: () => career(8500, 100),
    schedule: (fn) => timers.push(fn),
  });
  await sync.initialize();
  assert.equal(sync.terminalError, "not_found");
  assert.equal(sync.ready, false);
  assert.equal(timers.length, 0);
});

test("stop waits for an in-flight restore read", async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let calls = 0;
  let stored = null;
  const timers = [];
  const sync = new ProgressSync({
    request: async () => {
      calls++;
      if (calls === 1) return { ok: false, code: "network" };
      await pending;
      return {
        ok: true,
        data: { save: { payload: career(99000, 300), revision: 3 } },
      };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    createLocal: () => ({ ...career(8500, 100), settings: {} }),
    schedule: (fn) => timers.push(fn),
  });
  await sync.initialize();
  const reading = timers.shift()();
  const stopping = sync.stop();
  release();
  await Promise.all([reading, stopping]);
  assert.equal(calls, 2);
  assert.equal(stored.money, 8500);
  assert.equal(sync.needsRead, true);
});

test("the default retry scheduler honors exponential delays", async () => {
  const originalSetTimeout = globalThis.setTimeout;
  const scheduled = [];
  globalThis.setTimeout = (fn, delay) => {
    scheduled.push({ fn, delay });
    return scheduled.length;
  };
  try {
    let stored = { ...career(1000, 200), settings: {} };
    const sync = new ProgressSync({
      request: async () => ({ ok: false, code: "network" }),
      loadLocal: () => stored,
      persistLocal: (save) => {
        stored = save;
      },
    });
    sync.revision = 1;
    sync.ready = true;
    sync.changed(stored);
    const initial = scheduled.shift();
    await initial.fn();
    const firstRetry = scheduled.shift();
    await firstRetry.fn();
    const secondRetry = scheduled.shift();
    assert.deepEqual(
      [initial.delay, firstRetry.delay, secondRetry.delay],
      [1500, 5000, 10000],
    );
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
});

test("server-normalized timestamps are persisted without another upload", async () => {
  let stored = { ...career(1000, 200), settings: { quality: "ultra" } };
  const timers = [];
  let writes = 0;
  const sync = new ProgressSync({
    request: async (_path, body) => {
      if (!body) return { ok: true, data: { save: null } };
      writes++;
      return {
        ok: true,
        data: {
          save: { payload: { ...body.save, updatedAt: 9000 }, revision: 1 },
        },
      };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    schedule: (fn) => timers.push(fn),
  });
  await sync.initialize();
  await timers.shift()();
  assert.equal(stored.updatedAt, 9000);
  assert.equal(stored.settings.quality, "ultra");
  assert.equal(writes, 1);
  assert.equal(sync.dirty, false);
  assert.equal(timers.length, 0);
});

test("progress written during an upload is retained and queued above server time", async () => {
  let stored = { ...career(1000, 200), settings: { quality: "ultra" } };
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const timers = [];
  const bodies = [];
  const sync = new ProgressSync({
    request: async (_path, body) => {
      if (!body) return { ok: true, data: { save: null } };
      bodies.push(body);
      if (bodies.length === 1) {
        await pending;
        return {
          ok: true,
          data: {
            save: { payload: { ...body.save, updatedAt: 9000 }, revision: 1 },
          },
        };
      }
      return { ok: true, data: { save: { payload: body.save, revision: 2 } } };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    schedule: (fn) => timers.push(fn),
  });
  await sync.initialize();
  const flushing = timers.shift()();
  stored.money = 5000;
  stored.updatedAt = 5000;
  sync.changed();
  release();
  await flushing;
  assert.equal(stored.money, 5000);
  assert.ok(stored.updatedAt > 9000);
  await timers.shift()();
  assert.equal(bodies[1].save.money, 5000);
  assert.equal(sync.dirty, false);
});

test("stop waits for an in-flight write and prevents later retries", async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let stored = { ...career(1000, 200), settings: {} };
  let calls = 0;
  const sync = new ProgressSync({
    request: async () => {
      calls++;
      await pending;
      return { ok: false, code: "network" };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    schedule: () => {},
  });
  sync.revision = 1;
  sync.ready = true;
  sync.changed(stored);
  const flushing = sync.flush();
  const stopping = sync.stop();
  release();
  await Promise.all([flushing, stopping]);
  sync.changed(stored);
  assert.equal(calls, 1);
});

test("reset waits for an old upload and confirms the replacement in the cloud", async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let stored = { ...career(1000, 200), settings: { quality: "ultra" } };
  const bodies = [];
  const timers = [];
  const sync = new ProgressSync({
    request: async (_path, body) => {
      bodies.push(body);
      if (bodies.length === 1) {
        await pending;
        return {
          ok: true,
          data: { save: { payload: body.save, revision: 1 } },
        };
      }
      return {
        ok: true,
        data: {
          save: { payload: { ...body.save, updatedAt: 9000 }, revision: 2 },
        },
      };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    createLocal: () => ({
      ...career(8500, 100),
      settings: { quality: "medium" },
    }),
    schedule: (fn) => timers.push(fn),
  });
  sync.revision = 1;
  sync.ready = true;
  sync.changed(stored);
  const flushing = sync.flush();
  const resetting = sync.reset();
  release();
  await flushing;
  assert.equal(await resetting, true);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].revision, 1);
  assert.equal(bodies[1].save.money, 8500);
  assert.ok(bodies[1].save.updatedAt > 200);
  assert.equal(stored.money, 8500);
  assert.equal(stored.settings.quality, "ultra");
  assert.equal(stored.updatedAt, 9000);
  assert.equal(sync.dirty, false);
  assert.equal(timers.length, 1);
  await timers.shift()();
  assert.equal(bodies.length, 2);
});

test("a failed reset preserves local progress and resumes autosync", async () => {
  let stored = { ...career(7000, 600), settings: { quality: "ultra" } };
  const timers = [];
  const sync = new ProgressSync({
    request: async () => ({ ok: false, code: "network" }),
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    createLocal: () => ({ ...career(8500, 100), settings: {} }),
    schedule: (fn) => timers.push(fn),
  });
  sync.revision = 3;
  sync.ready = true;
  sync.dirty = true;
  assert.equal(await sync.reset(), false);
  assert.equal(stored.money, 7000);
  assert.equal(sync.dirty, true);
  assert.equal(sync.stopped, false);
  assert.equal(timers.length, 1);
});

test("reset does not overwrite a newer conflicting cloud career", async () => {
  let stored = { ...career(7000, 600), settings: {} };
  let calls = 0;
  const sync = new ProgressSync({
    request: async () => {
      calls++;
      return {
        ok: false,
        code: "save_conflict",
        data: {
          save: { payload: career(12000, Date.now() + 60000), revision: 8 },
        },
      };
    },
    loadLocal: () => stored,
    persistLocal: (save) => {
      stored = save;
    },
    createLocal: () => ({ ...career(8500, 100), settings: {} }),
    schedule: () => {},
  });
  sync.revision = 3;
  sync.ready = true;
  assert.equal(await sync.reset(), false);
  assert.equal(calls, 1);
  assert.equal(stored.money, 7000);
});
