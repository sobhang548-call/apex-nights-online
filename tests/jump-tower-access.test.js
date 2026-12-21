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

test("inspection funnel keeps a wall when the bay is wider than the tower side", () => {
  const source = normalizeCode(readFileSync(
    resolve(process.cwd(), "src/world/city.js"),
    "utf8",
  ));

  // The Stunt bay starts west of the tower, so its wall pair arrives reversed.
  assert.match(source, /const minX = Math\.min\(a, b\);/);
  assert.match(source, /const maxX = Math\.max\(a, b\);/);
});

test("Skyline crown is cut back over the final arrival flight and guarded", () => {
  const source = normalizeCode(readFileSync(
    resolve(process.cwd(), "src/world/city.js"),
    "utf8",
  ));

  assert.match(source, /minZ: bz - ch2,\s*maxZ: bz \+ out2,\s*y: TOP2\s*}/);
  assert.match(source, /new THREE\.PlaneGeometry\(out2 \* 2, out2 \+ ch2\)/);
  assert.match(source, /y1: TOP2 - 0\.3,/);
  assert.match(
    source,
    /roofWall\(bx - ch2, bx \+ out2, bz - ch2 - 0\.5, bz - ch2, TOP2\)/,
  );
});
