import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const rawMain = await readFile(new URL("../src/main.js", import.meta.url), "utf8");
const main = normalizeCode(rawMain);
const simulationLoop = rawMain.match(
  /while \(simAcc \+ 1e-9 >= SIM_STEP && simSteps < SIM_MAX\) \{([\s\S]*?)\n    \}/,
)?.[1];

function assertOrdered(source, snippets) {
  let previous = -1;
  for (const snippet of snippets) {
    const index = source.indexOf(normalizeCode(snippet));
    assert.ok(
      index > previous,
      `expected "${snippet}" after the preceding step`,
    );
    previous = index;
  }
}

function normalizeCode(text) {
  return text.replace(/["']/g, "'");
}

test("main loop checks the tower crossing after every fixed simulation step", () => {
  assert.ok(simulationLoop, "fixed-step simulation loop must be present");
  assertOrdered(simulationLoop, [
    "game.update(SIM_STEP, { presentation: present, presentationDt })",
    "crossedTowerEntry(towerPrevX, towerPrevZ, towerPos.x, towerPos.z)",
    "towerPrevX = towerPos.x",
    "towerPrevZ = towerPos.z",
  ]);
});

test("main loop seats the car and camera inside before opening the local ready gate", () => {
  assertOrdered(main, [
    "const pose = getTowerEntryPose()",
    "const returnPose =",
    "towerPlayer.setPose(pose.x, pose.z, pose.yaw)",
    "game.camera.snap(towerPlayer)",
    "game.openTowerGate(returnPose)",
  ]);
  const crossing = rawMain.slice(
    rawMain.indexOf("!towerEntryLatched"),
    rawMain.indexOf("shouldRearmTowerEntry", rawMain.indexOf("!towerEntryLatched")),
  );
  assert.ok(crossing, "tower crossing branch must exist");
  assert.doesNotMatch(
    crossing,
    /world\.setTowerEntryOpen\(false\)/,
    "door 1 must stay open until the player presses Ready",
  );
  assert.doesNotMatch(
    crossing,
    /game\.openOnlineLobby\(/,
    "room controls must not appear before the local ready gate",
  );
});

test("main loop follows the current career vehicle after online car replacement", () => {
  assert.match(main, /let towerPrevX = game\.player\.pos\.x;/);
  assert.match(main, /let towerPrevZ = game\.player\.pos\.z;/);
  assert.match(main, /let towerPrevYaw = game\.player\.yaw;/);
  assertOrdered(simulationLoop, [
    "const towerPlayer = game.player;",
    "const towerPos = towerPlayer.pos;",
    "yaw: towerPrevYaw",
    "towerPlayer.setPose(pose.x, pose.z, pose.yaw)",
    "game.camera.snap(towerPlayer)",
    "towerPrevYaw = towerPlayer.yaw",
  ]);
  const towerBlock = simulationLoop.slice(
    simulationLoop.indexOf("const towerPlayer = game.player;"),
    simulationLoop.indexOf("towerPrevX = towerPos.x;"),
  );
  assert.ok(towerBlock, "tower tracking block must exist");
  assert.doesNotMatch(
    towerBlock,
    /\bplayer\.(?:pos|yaw|setPose)\b/,
    "tower tracking must not keep using the disposed boot-time vehicle",
  );
});

test("main loop rearms the tower latch through the full approach rectangle", () => {
  assert.ok(
    /shouldRearmTowerEntry\(towerEntryLatched, towerPos\.x, towerPos\.z\)/.test(
      main,
    ),
    "main loop must use the bounded approach rectangle helper",
  );
  assert.ok(
    !/towerEntryLatched && towerPos\.z > TOWER_ENTRY\.maxZ/.test(main),
    "main loop must not rearm from the south z boundary alone",
  );
});

test("cancelling inside the approach rearms the one-shot entry latch", () => {
  assert.match(
    main,
    /if \(game\._towerEntryRearm\) \{\s*towerEntryLatched = false;\s*game\._towerEntryRearm = false;\s*\}/,
  );
});
