import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

function normalizeMarkup(text) {
  return text.replace(/\s+/g, " ");
}

const read = (name) => readFile(new URL(`../${name}`, import.meta.url), "utf8");

test("owner dashboard removes the online-now widget and its polling client", async () => {
  const [html, source] = await Promise.all([
    read("admin.html").then(normalizeMarkup),
    read("src/admin.js"),
  ]);
  assert.doesNotMatch(
    html,
    /ONLINE NOW|(?:id|href)="#?secLive"|id="online(?:Body|Empty|Note)"/,
  );
  assert.doesNotMatch(
    source,
    /\/api\/admin\/live|refreshLive|onlineBody|onlineEmpty|onlineNote|liveTimer|liveBusy/,
  );
  assert.match(html, /id="ctlMaintenance"/);
  assert.match(html, /id="playersBody"/);
});

test("settings tutorial explains the tower ready flow and current performance controls", async () => {
  const html = await read("index.html").then(normalizeMarkup);
  const guide =
    html.match(/<section id="guideScreen"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(guide, /APEX TOWER/i);
  assert.match(guide, /READY FOR ONLINE/);
  assert.match(guide, /door 1/i);
  assert.match(guide, /PERFORMANCE|BALANCED|QUALITY/);
  assert.match(guide, /ADAPTIVE PERFORMANCE/);
  assert.match(guide, /SHADOW DETAIL/);
  assert.match(guide, /EFFECTS DETAIL/);
});
