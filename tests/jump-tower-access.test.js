import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

function normalizeCode(text) {
  return text.replace(/["']/g, "'").replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/,\s*([)\]}])/g, "$1");
}

test("Skyline Tower Jump seals the approach behind the inspection bay", () => {
  const source = normalizeCode(readFileSync(
    resolve(process.cwd(), "src/world/city.js"),
    "utf8",
  ));

  assert.match(source, /_parkourInspectionBay\(/);
  assert.match(source, /tag: 'parkour-inspection-door'/);
  assert.match(source, /tag: 'parkour-entry-wall'/);
  assert.match(source, /tz - S \/ 2/);
});
