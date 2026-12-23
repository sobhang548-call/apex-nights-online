import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function unusedPort() {
  const probe = net.createServer();
  await new Promise((resolve) =>
    probe.listen(0, "127.0.0.1", resolve),
  );
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

function seedDatabase(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE accounts (
      username_key TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE,
      username TEXT NOT NULL, real_name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
      password TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL DEFAULT 'active', suspended_browser_key TEXT NOT NULL DEFAULT '',
      browser_key TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY, player_id TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE saves (
      player_id TEXT PRIMARY KEY, revision INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, payload TEXT NOT NULL
    );
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  const token = "leaderboard-test-session";
  const userId = "owner-test-id";
  db.prepare(
    `INSERT INTO accounts
      (username_key, id, username, real_name, password, admin)
      VALUES (?, ?, ?, ?, ?, 1)`,
  ).run("owner", userId, "Owner", "Site Owner", "unused");
  db.prepare(
    "INSERT INTO sessions (token_hash, player_id, expires_at) VALUES (?, ?, ?)",
  ).run(
    createHash("sha256").update(token).digest("hex"),
    userId,
    Date.now() + 60_000,
  );
  const career = {
    playMs: 120_000,
    best: { dockside: 42 },
    raceWins: { dockside: true },
  };
  db.prepare(
    "INSERT INTO saves (player_id, revision, updated_at, payload) VALUES (?, 1, ?, ?)",
  ).run(userId, Date.now(), JSON.stringify(career));
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(
    "leaderboards",
    JSON.stringify({
      play_time: {
        refreshAt: null,
        snapshot: {
          publishedAt: "2026-01-01T00:00:00.000Z",
          entries: [{ rank: 1, username: "PreviousDriver", playMs: 60_000 }],
        },
      },
      best_times: { refreshAt: null, snapshot: null },
      parkour_stunt: {
        refreshAt: null,
        snapshot: {
          publishedAt: "2026-01-01T00:00:00.000Z",
          entries: [
            {
              rank: 1,
              username: "OldTowerDriver",
              bestMs: 45_000,
              course: "stunt",
            },
          ],
        },
      },
      parkour_jump: { refreshAt: null, snapshot: null },
    }),
  );
  db.close();
  return token;
}

test("scheduling one board resets its published records at the scheduled time", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "apex-leaderboard-test-"));
  const dataFile = join(directory, "test.sqlite");
  const token = seedDatabase(dataFile);
  const port = await unusedPort();
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, PORT: String(port), APEX_DATA_FILE: dataFile },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([once(child, "exit"), delay(1500)]);
    }
    await rm(directory, { recursive: true, force: true });
  });

  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null)
      throw new Error(`Test server exited early: ${stderr}`);
    try {
      const response = await fetch(`${origin}/api/health`);
      ready = response.ok;
      if (ready) break;
    } catch {
      await delay(50);
    }
  }
  assert.equal(ready, true, `Test server did not start: ${stderr}`);

  const scheduleAt = new Date(Date.now() + 1200).toISOString();
  const ownerBefore = await fetch(
    `${origin}/api/admin/leaderboard?raceId=dockside`,
    { headers: { cookie: `apex_session=${token}` } },
  ).then((response) => response.json());
  assert.equal(ownerBefore.raceRecords[0].username, "Owner");

  const deniedPublish = await fetch(`${origin}/api/admin/leaderboard`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "publish", board: "play_time" }),
  });
  assert.equal(deniedPublish.status, 401);

  const manualPublish = await fetch(`${origin}/api/admin/leaderboard`, {
    method: "POST",
    headers: {
      cookie: `apex_session=${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ action: "publish", board: "play_time" }),
  }).then((response) => response.json());
  assert.equal(manualPublish.ok, true);
  assert.equal(manualPublish.schedules.play_time, null);
  const publishedBoard = await fetch(
    `${origin}/api/leaderboard?board=play_time`,
  ).then((response) => response.json());
  assert.equal(publishedBoard.data.entries[0].username, "Owner");
  assert.equal(publishedBoard.data.entries[0].playMs, 120_000);
  assert.equal(
    publishedBoard.data.publishedAt,
    manualPublish.publishedAt,
  );
  const ownerAfterManualPublish = await fetch(
    `${origin}/api/admin/leaderboard?raceId=dockside`,
    { headers: { cookie: `apex_session=${token}` } },
  ).then((response) => response.json());
  assert.deepEqual(ownerAfterManualPublish.raceRecords, ownerBefore.raceRecords);

  const scheduled = await fetch(`${origin}/api/admin/leaderboard`, {
    method: "POST",
    headers: {
      cookie: `apex_session=${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ board: "parkour_stunt", refreshAt: scheduleAt }),
  }).then((response) => response.json());
  assert.equal(scheduled.ok, true);
  assert.equal(scheduled.schedules.parkour_stunt, scheduleAt);
  assert.equal(scheduled.schedules.play_time, null);
  assert.equal(scheduled.schedules.best_times, null);
  assert.equal(scheduled.schedules.parkour_jump, null);

  const before = await fetch(
    `${origin}/api/leaderboard?board=parkour&course=stunt`,
  ).then((response) => response.json());
  assert.equal(before.data.entries[0].username, "OldTowerDriver");

  await delay(Math.max(0, Date.parse(scheduleAt) - Date.now() + 100));
  const ownerBeforePublicRead = await fetch(
    `${origin}/api/admin/leaderboard?raceId=dockside`,
    { headers: { cookie: `apex_session=${token}` } },
  ).then((response) => response.json());
  assert.equal(ownerBeforePublicRead.schedules.parkour_stunt, scheduleAt);
  assert.deepEqual(ownerBeforePublicRead.raceRecords, ownerBefore.raceRecords);

  const reset = await fetch(
    `${origin}/api/leaderboard?board=parkour&course=stunt`,
  ).then((response) => response.json());
  assert.deepEqual(reset.data.entries, []);
  assert.ok(Date.parse(reset.data.publishedAt) >= Date.parse(scheduleAt));

  const ownerAfterPublicRead = await fetch(
    `${origin}/api/admin/leaderboard?raceId=dockside`,
    { headers: { cookie: `apex_session=${token}` } },
  ).then((response) => response.json());
  assert.deepEqual(ownerAfterPublicRead.raceRecords, ownerBefore.raceRecords);

  const unchanged = await fetch(
    `${origin}/api/leaderboard?board=play_time`,
  ).then((response) => response.json());
  assert.equal(unchanged.data.entries[0].username, "Owner");

  const db = new DatabaseSync(dataFile);
  const save = JSON.parse(
    db.prepare("SELECT payload FROM saves WHERE player_id = ?").get("owner-test-id")
      .payload,
  );
  assert.deepEqual(save, {
    playMs: 120_000,
    best: { dockside: 42 },
    raceWins: { dockside: true },
  });
  db.close();
});
