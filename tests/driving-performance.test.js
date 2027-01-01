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
    /nearParkourTower\s*\?\s*Math\.max\(\s*4\s*,\s*shadowInterval\(/s,
  );
  assert.match(main, /game\.player\.pos\.x - APEX_TOWER\.x/);
  assert.match(main, /!\(nearParkourTower && moving\)/);
  assert.match(
    game,
    /const cadence = 1 \/ 30;/,
  );
  assert.doesNotMatch(game, /const cadence = fastest < 8 \? 1 \/ 30 : dt;/);
  assert.match(
    game,
    /if \(!presentation\) return;/,
  );
  assert.match(
    game,
    /this\._updateTrafficAtDrivingCadence\(\s*dt,\s*this\.player,\s*this\.sky\.night,\s*null,\s*present,\s*\)/,
  );
  assert.match(
    main,
    /game\.camera\.update\(rawDt, viewCar\(p, pose\), racing \? null : input\);/,
  );
  assert.match(main, /camera: game\.state !== "play",/);
  assert.match(main, /if \(!driving\) \{\s*if \(bufferTarget !== canvasPixelRatio\)/s);
  assert.doesNotMatch(
    main,
    /if \(!driving && bufferTarget !== canvasPixelRatio\) \{\s*applyRes\(\);\s*\} else \{\s*applyBuffer\(bufferTarget\);\s*postLevel = adaptiveQuality\.level;/s,
  );
  assert.match(vehicle, /this\._collisionVel = \{ x: 0, z: 0 \};/);
  assert.match(vehicle, /for \(const off of this\._collisionOffsets\)/);
  assert.doesNotMatch(
    vehicle,
    /for \(const off of \[this\.dims\.length \* 0\.3, -this\.dims\.length \* 0\.3\]\)/,
  );
});

test("night lighting work uses a local landmark index and relaxed shadow cadence", async () => {
  const [city, adaptive] = await Promise.all([
    read("src/world/city.js"),
    read("src/adaptive-quality.js"),
  ]);
  assert.match(city, /this\._glowGrid = new Map\(\)/);
  assert.match(city, /for \(let ix = cx - 3; ix <= cx \+ 3; ix\+\+\)/);
  assert.doesNotMatch(
    city,
    /for \(let i = 0; i < spots\.length; i\+\+\) \{\s*const e = spots\[i\];/,
  );
  assert.match(adaptive, /night >= 0\.7\s*\?\s*1/);
});

test("runtime traffic increases are staged across ticks instead of built in one frame", async () => {
  const traffic = await read("src/game/traffic.js");
  assert.match(
    traffic,
    /this\._spawnPending = Math\.max\(0, this\.count - this\.cars\.length\);/,
  );
  assert.match(traffic, /this\._spawnCars\(1\);/);
  assert.match(traffic, /this\._topUpCars\(\);/);
  assert.doesNotMatch(
    traffic,
    /if \(this\.cars\.length < this\.count\) this\._spawnCars\(\);/,
  );
});

test("display pixel budget is composed with the adaptive render scale", async () => {
  const main = await read("src/main.js");
  assert.match(
    main,
    /return budgetPixelRatio\(raw, adaptiveQuality\.profile\.renderScale, cap\);/,
  );
  assert.match(main, /import \{ budgetPixelRatio, msaaSamples \} from "\.\/adaptive-quality\.js";/);
});
