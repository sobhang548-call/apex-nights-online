import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (p) => readFile(new URL(`../${p}`, import.meta.url), "utf8");

test("a due leaderboard schedule freezes the public snapshot even for small boards", async () => {
  const server = await read("server/index.mjs");
  assert.match(
    server,
    /state\.snapshot && \(snapshotEntries\.length > 0 \|\| live\.length === 0\)/,
  );
  assert.match(server, /const boardTicker = setInterval\(/);
  assert.match(server, /maybeRefreshBoards\(\);/);
});

test("race-record schedules snapshot every race and the header shows the earliest schedule", async () => {
  const [server, admin] = await Promise.all([
    read("server/index.mjs"),
    read("src/admin.js"),
  ]);
  assert.match(server, /snapshot\.races = races;/);
  assert.match(server, /for \(const id of Object\.keys\(raceMeta\)\)/);
  assert.match(server, /const nextRefresh = Object\.values\(schedules\)/);
  assert.match(
    admin,
    /nextRefreshAt: Object\.values\(schedules\)\.filter\(Boolean\)\.sort\(\)\[0\] \|\| null/,
  );
});

test("schedule form explains the midnight date trap and offers quick future presets", async () => {
  const [admin, css] = await Promise.all([
    read("src/admin.js"),
    read("styles.css"),
  ]);
  assert.match(admin, /That time has already passed/);
  assert.match(admin, /leaderboard-quick-btn/);
  assert.match(admin, /\["\+1H", 3600000\]/);
  assert.match(admin, /\["\+5H", 5 \* 3600000\]/);
  assert.match(css, /\.leaderboard-quick-btn\s*\{/);
});

test("saving a schedule reloads owner data after releasing the write lock", async () => {
  const admin = await read("src/admin.js");
  const start = admin.indexOf("async function writeLeaderboardSchedule(");
  const end = admin.indexOf("\nfunction saveLeaderboardCard(", start);
  const write = admin.slice(start, end);
  assert.match(write, /finally\s*\{\s*leaderboardWriteBusy = false;[\s\S]*?if \(saved[\s\S]*?void refreshLeaderboards\(\);/);
});
