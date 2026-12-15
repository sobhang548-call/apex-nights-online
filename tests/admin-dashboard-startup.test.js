import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function normalizeMarkup(text) {
  return text.replace(/\s+/g, " ");
}

function normalizeCode(text) {
  return text.replace(/["']/g, "'").replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/,\s*([)\]])/g, "$1").replace(/,(\s*})/g, "$1");
}

test("owner dashboard includes the controls required before the login gate is shown", () => {
  const html = normalizeMarkup(readFileSync("admin.html", "utf8"));
  const ids = [
    "leaderboardPublishedAt",
    "leaderboardNextRefreshAt",
    "leaderboardRefreshAt",
    "leaderboardSave",
    "leaderboardCancel",
  ];
  assert.match(html, /<div id="adminSignIn" class="admin-signin">/);
  for (const id of ids) {
    assert.match(html, new RegExp(`id="${id}"`), `admin.html is missing ${id}`);
  }
  assert.match(html, /id="leaderboardRaceSelect"/);
  assert.match(html, /id="leaderboardRaceRecords"/);
  assert.doesNotMatch(html, /RACE AVERAGE/);

  const script = normalizeCode(readFileSync("src/admin.js", "utf8"));
  assert.match(script, /api\/admin\/leaderboard\?raceId=/);
  assert.doesNotMatch(script, /raceAverage/);
  assert.match(
    script,
    /showSignIn\(out\.message \|\| MESSAGES\[out\.code\] \|\| MESSAGES\.server\)/,
    "login failures must render a fallback message",
  );
  assert.match(
    script,
    /catch \{\s*out = \{ ok: false, code: 'network'/,
    "unexpected login errors must be rendered instead of leaving the form stuck",
  );
  assert.match(
    script,
    /if \(statusAttempt === authAttempt && !owner && !busy\)/,
    "late startup status must not overwrite a submitted login result",
  );
  assert.match(
    script,
    /if \(out\?\.ok\)/,
    "malformed login responses must not throw before showing an error",
  );
  assert.match(
    script,
    /finally \{\s*busy = false;\s*setBusy\(false\);/,
    "login button state must reset for every response path",
  );
});
