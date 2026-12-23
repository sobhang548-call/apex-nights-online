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

test("owner leaderboard loads once and stays outside dashboard polling and schedule writes", async () => {
  const [admin, server] = await Promise.all([
    read("src/admin.js"),
    read("server/index.mjs"),
  ]);
  const dashboardRefresh = admin.match(
    /async function refresh\(\) \{([\s\S]*?)\n\}/,
  )?.[1];
  const showDashboard = admin.match(
    /function showDashboard\(user\) \{([\s\S]*?)\n\}/,
  )?.[1];
  const writeStart = admin.indexOf("async function writeLeaderboardSchedule(");
  const writeEnd = admin.indexOf("\nfunction saveLeaderboardCard(", writeStart);
  const writeSchedule = admin.slice(writeStart, writeEnd);
  const ownerRoute = server.match(
    /if \(pathname === "\/api\/admin\/leaderboard"\) \{([\s\S]*?)\n    if \(pathname === "\/api\/admin\/settings"/,
  )?.[1];

  assert.ok(dashboardRefresh && showDashboard && ownerRoute);
  assert.doesNotMatch(dashboardRefresh, /refreshLeaderboards/);
  assert.match(showDashboard, /void refreshLeaderboards\(\);\s*refresh\(\);/);
  assert.doesNotMatch(
    writeSchedule,
    /refreshLeaderboards|renderLeaderboardPeriods|renderLeaderboardRace/,
  );
  assert.doesNotMatch(ownerRoute, /maybeRefreshBoards\(\)/);
});
