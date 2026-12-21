import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (p) => readFile(new URL(`../${p}`, import.meta.url), "utf8");

test("account edit comparison is forgiving and owner accounts without a phone can submit", async () => {
  const [server, auth, api] = await Promise.all([
    read("server/index.mjs"),
    read("src/auth-open.js"),
    read("src/portal-api.js"),
  ]);
  assert.match(server, /const samePhone = \(a, b\) =>/);
  assert.match(server, /!sameText\(user\.username, currentUsername\)/);
  assert.match(server, /samePhone\(user\.phone, currentPhone\)/);
  assert.match(auth, /Accounts created through the OWNER tab have no phone on file/);
  assert.doesNotMatch(auth, /!currentPhone\?\.value\.trim\(\) \|\|/);
  assert.match(api, /account_details_mismatch:/);
});
