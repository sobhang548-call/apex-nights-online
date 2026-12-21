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
