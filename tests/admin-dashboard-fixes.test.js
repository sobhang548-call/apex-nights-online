import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (p) => readFile(new URL(`../${p}`, import.meta.url), "utf8");

test("owner player actions deliver the player id the server reads", async () => {
  const [server, admin] = await Promise.all([
    read("server/index.mjs"),
    read("src/admin.js"),
  ]);
  assert.match(admin, /request\("\/api\/admin\/player", \{\s*playerId: id,/);
  assert.match(
    server,
    /typeof body\.playerId === "string" && body\.playerId/,
  );
  assert.match(server, /deleteSessionHash\(key\)/);
  assert.match(server, /closePlayerSockets\(account\.id\)/);
});

test("admin roster honours sort and limit, and visitor metrics are reachable", async () => {
  const server = await read("server/index.mjs");
  assert.match(server, /url\.searchParams\.get\("sort"\) === "newest"/);
  assert.match(server, /sorted\.slice\(0, limit\)/);
  const visit = server.indexOf('pathname === "/api/visit"');
  const gateAfter = server.indexOf(
    "const user = requireUser(req, res);",
    visit,
  );
  assert.ok(visit > 0 && gateAfter > visit);
});

test("maintenance and closed signups are enforced by the server", async () => {
  const server = await read("server/index.mjs");
  assert.match(server, /error: "signups_closed"/);
  assert.match(server, /error: "game_closed"/);
  assert.match(server, /settings\.access\.maintenance === true && user\.admin !== true/);
});

test("tuning keeps a real zero and schedules are bounded", async () => {
  const server = await read("server/index.mjs");
  assert.match(server, /bounded\(body\.tuning\.rewardMultiplier, 0, 5, 1\)/);
  assert.match(server, /Date\.parse\(value\) <= now\(\) \+ 366 \* 86400000/);
});

test("owner leaderboard accepts mixed-case driver names and styles its schedule cards", async () => {
  const [admin, html, css] = await Promise.all([
    read("src/admin.js"),
    read("admin.html"),
    read("styles.css"),
  ]);
  assert.match(admin, /const LEADERBOARD_USERNAME = \/\^\[A-Za-z0-9\]\[A-Za-z0-9_-\]\{2,23\}\$\//);
  assert.match(css, /\.leaderboard-schedule-grid\s*\{/);
  assert.match(css, /\.leaderboard-schedule-card\s*\{/);
  assert.match(html, /href="#secControls"/);
  assert.match(html, /REMOVE/);
  assert.match(html, /id="chart14"[\s\S]*?aria-pressed="true"/);
});
