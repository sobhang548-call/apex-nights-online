import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("driving keeps real time and sheds only background work at crawl speed", async () => {
  const [main, game, vehicle] = await Promise.all([
    read("src/main.js"),
    read("src/game/game.js"),
    read("src/car/vehicle.js"),
  ]);

  assert.match(main, /const SIM_MAX = 12;/);
  assert.match(
    main,
    /nearSkylineTower\s*\?\s*Math\.max\(\s*4\s*,\s*shadowInterval\(/s,
  );
  assert.match(
    game,
    /const cadence = fastest < 8 \? 1 \/ 30 : dt;/,
  );
  assert.match(
    game,
    /this\._updateTrafficAtDrivingCadence\(dt, this\.player, this\.sky\.night\)/,
  );
  assert.match(vehicle, /this\._collisionVel = \{ x: 0, z: 0 \};/);
  assert.match(vehicle, /for \(const off of this\._collisionOffsets\)/);
  assert.doesNotMatch(
    vehicle,
    /for \(const off of \[this\.dims\.length \* 0\.3, -this\.dims\.length \* 0\.3\]\)/,
  );
});
