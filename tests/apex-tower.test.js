import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as tower from "../src/world/apex-tower.js";
import {
  APEX_TOWER,
  APEX_TOWER_DOORS,
  createTowerWallColliders,
  createTowerDoorCollider,
  createTowerDoorController,
  createTowerInteriorColliders,
  syncTowerDoorCollider,
  shouldReopenTowerEntry,
  isTowerEntry,
  crossedTowerEntry,
  getTowerSpawn,
} from "../src/world/apex-tower.js";

const groundColliders = (colliders) =>
  colliders.filter((c) => c.y0 < 1.5 && c.y1 > 0);
const blocks = (colliders, x, z) =>
  groundColliders(colliders).some(
    (c) => x >= c.minX && x <= c.maxX && z >= c.minZ && z <= c.maxZ,
  );

test("Apex Tower defines four ten-metre doors on its south face", () => {
  assert.equal(APEX_TOWER.x, 160);
  assert.equal(APEX_TOWER.z, 0);
  assert.equal(APEX_TOWER.doorZ, 32);
  assert.deepEqual(
    APEX_TOWER_DOORS.map((door) => [door.number, door.x, door.z, door.width]),
    [
      [1, 136, 32, 10],
      [2, 152, 32, 10],
      [3, 168, 32, 10],
      [4, 184, 32, 10],
    ],
  );
});

test("door controller starts with only door 1 open and nonblocking", () => {
  const controller = createTowerDoorController();
  assert.equal(controller.entryOpen, true);
  assert.deepEqual(
    controller.doors.map((door) => door.open),
    [true, false, false, false],
  );
  assert.deepEqual(
    controller.doors.map((door) => door.openAmt),
    [1, 0, 0, 0],
  );
  assert.deepEqual(
    controller.doors.map((door) => door.blocking),
    [false, true, true, true],
  );
});

test("door controller reports no work once panels settle", () => {
  const controller = createTowerDoorController();
  assert.equal(controller.update(0), false);
  controller.setEntryOpen(false);
  assert.equal(controller.update(0.1), true);
  assert.equal(controller.update(0), false);
  controller.setEntryOpen(true);
  assert.equal(controller.update(0.1), true);
  assert.equal(controller.update(0), false);
});

test("entry close and reopen animate door 1 without opening the other doors", () => {
  const controller = createTowerDoorController();
  controller.setEntryOpen(false);
  assert.equal(controller.entryOpen, false);
  assert.equal(controller.doors[0].open, false);
  controller.update(0.75);
  assert.equal(controller.doors[0].openAmt, 0);
  assert.equal(controller.doors[0].blocking, true);
  assert.deepEqual(
    controller.doors.slice(1).map((door) => door.openAmt),
    [0, 0, 0],
  );

  controller.setEntryOpen(true);
  controller.update(0.75);
  assert.equal(controller.entryOpen, true);
  assert.equal(controller.doors[0].openAmt, 1);
  assert.equal(controller.doors[0].blocking, false);
  assert.deepEqual(
    controller.doors.slice(1).map((door) => door.blocking),
    [true, true, true],
  );
});

test("cancellation can snap door 1 open before restoring the career car", () => {
  const controller = createTowerDoorController();
  controller.setEntryOpen(false);
  controller.update(0.75);
  assert.equal(controller.doors[0].blocking, true);
  controller.setEntryOpen(true, true);
  assert.equal(controller.doors[0].open, true);
  assert.equal(controller.doors[0].openAmt, 1);
  assert.equal(controller.doors[0].blocking, false);
});

test("door blocking changes only after the panel crosses the shared threshold", () => {
  const controller = createTowerDoorController();
  controller.setEntryOpen(false);
  controller.update(0.3);
  assert.ok(Math.abs(controller.doors[0].openAmt - 0.6) < 1e-9);
  assert.equal(controller.doors[0].blocking, false);
  controller.update(0.1);
  assert.ok(controller.doors[0].openAmt < 0.55);
  assert.equal(controller.doors[0].blocking, true);

  controller.setEntryOpen(true);
  controller.update(0.05);
  assert.ok(controller.doors[0].openAmt < 0.55);
  assert.equal(controller.doors[0].blocking, true);
  controller.update(0.2);
  assert.ok(controller.doors[0].openAmt > 0.55);
  assert.equal(controller.doors[0].blocking, false);
});

test("door collider synchronization swaps only at blocking transitions", () => {
  const controller = createTowerDoorController();
  const state = controller.doors[0];
  const runtime = {
    collider: createTowerDoorCollider(1),
    colliderActive: false,
  };
  const calls = [];
  const world = {
    addCollider(collider) {
      calls.push(["add", collider]);
    },
    removeCollider(collider) {
      calls.push(["remove", collider]);
    },
  };

  controller.setEntryOpen(false);
  controller.update(0.3);
  syncTowerDoorCollider(world, state, runtime);
  assert.equal(calls.length, 0);
  controller.update(0.1);
  syncTowerDoorCollider(world, state, runtime);
  syncTowerDoorCollider(world, state, runtime);
  assert.deepEqual(calls, [["add", runtime.collider]]);

  controller.setEntryOpen(true);
  controller.update(0.75);
  syncTowerDoorCollider(world, state, runtime);
  syncTowerDoorCollider(world, state, runtime);
  assert.deepEqual(calls, [
    ["add", runtime.collider],
    ["remove", runtime.collider],
  ]);
});

test("tower entry reopens after cancellation but not during transport setup", () => {
  assert.equal(
    shouldReopenTowerEntry(false, { _opened: false, active: false }),
    false,
  );
  assert.equal(
    shouldReopenTowerEntry(true, { _opened: true, active: false }),
    false,
  );
  assert.equal(
    shouldReopenTowerEntry(true, { _opened: false, active: true }),
    false,
    "creating or joining temporarily closes the panel while the transport connects",
  );
  assert.equal(
    shouldReopenTowerEntry(true, { _opened: false, active: false }),
    true,
  );
  assert.equal(shouldReopenTowerEntry(true, null), true);
});

test("static tower walls seal the footprint but leave every ground-level doorway clear", () => {
  const walls = createTowerWallColliders();
  assert.ok(walls.length > 4);
  assert.ok(walls.every((wall) => wall.tag === "tower"));
  assert.ok(walls.every((wall) => wall.minX >= 128 && wall.maxX <= 192));
  assert.ok(walls.every((wall) => wall.minZ >= -32 && wall.maxZ <= 32));

  for (const door of APEX_TOWER_DOORS) {
    for (const x of [door.x - 4.9, door.x, door.x + 4.9]) {
      assert.equal(
        blocks(walls, x, door.z),
        false,
        `door ${door.number} is blocked by a static wall`,
      );
      assert.equal(
        blocks(walls, x, door.z - 2),
        false,
        `door ${door.number} lobby is blocked`,
      );
    }
  }

  for (const [x, z] of [
    [160, -32],
    [128, 0],
    [192, 0],
    [144, 32],
    [160, 32],
    [176, 32],
  ]) {
    assert.equal(
      blocks(walls, x, z),
      true,
      `expected a solid wall at ${x},${z}`,
    );
  }
});

test("closed door colliders cover each opening and match its numbered panel", () => {
  for (const door of APEX_TOWER_DOORS) {
    const collider = createTowerDoorCollider(door.number);
    assert.equal(collider.tag, "tower-door");
    assert.equal(collider.door, door.number);
    assert.equal(collider.minX, door.x - 5);
    assert.equal(collider.maxX, door.x + 5);
    assert.ok(collider.minZ <= 32 && collider.maxZ >= 32);
    assert.ok(collider.y0 <= 0 && collider.y1 >= APEX_TOWER.doorHeight);
    assert.equal(blocks([collider], door.x, 32), true);
    assert.equal(blocks([collider], door.x - 5.1, 32), false);
    assert.equal(blocks([collider], door.x + 5.1, 32), false);
  }
  assert.throws(() => createTowerDoorCollider(0), RangeError);
  assert.throws(() => createTowerDoorCollider(5), RangeError);
});

test("default door states leave the lobby entry clear and block bays 2 through 4", () => {
  const controller = createTowerDoorController();
  const colliders = createTowerWallColliders();
  for (let i = 0; i < controller.doors.length; i++) {
    if (controller.doors[i].blocking)
      colliders.push(createTowerDoorCollider(i + 1));
  }
  for (const door of APEX_TOWER_DOORS) {
    assert.equal(blocks(colliders, door.x, door.z), door.number !== 1);
    assert.equal(
      blocks(colliders, door.x, door.z - 2),
      false,
      `door ${door.number} lobby must be clear`,
    );
  }
});

test("numbered tower spawns are unique, outside, and face the tower", () => {
  const spawns = [1, 2, 3, 4].map(getTowerSpawn);
  assert.deepEqual(spawns, [
    { x: 136, z: 42, yaw: Math.PI },
    { x: 152, z: 42, yaw: Math.PI },
    { x: 168, z: 42, yaw: Math.PI },
    { x: 184, z: 42, yaw: Math.PI },
  ]);
  assert.equal(new Set(spawns.map((spawn) => `${spawn.x},${spawn.z}`)).size, 4);
  assert.ok(spawns.every((spawn) => spawn.z > APEX_TOWER.doorZ));
  for (const invalid of [0, 5, 1.5, "1", NaN]) {
    assert.throws(() => getTowerSpawn(invalid), RangeError);
  }
});

test("tower entry trigger is bounded to door 1 and its approach", () => {
  for (const [x, z] of [
    [131, 32],
    [136, 36],
    [141, 42],
  ]) {
    assert.equal(
      isTowerEntry(x, z),
      true,
      `${x},${z} should be inside the entry trigger`,
    );
  }
  for (const [x, z] of [
    [130.9, 36],
    [141.1, 36],
    [136, 29.9],
    [136, 42.1],
    [152, 36],
  ]) {
    assert.equal(
      isTowerEntry(x, z),
      false,
      `${x},${z} should be outside the entry trigger`,
    );
  }
});

test("tower entry fires only when crossing north through the open doorway", () => {
  assert.equal(crossedTowerEntry(136, 33, 136, 31), true);
  assert.equal(crossedTowerEntry(135, 33, 137, 31), true);
  assert.equal(
    crossedTowerEntry(120, 35, 151, 35),
    false,
    "driving past outside must not enter",
  );
  assert.equal(
    crossedTowerEntry(136, 31, 136, 33),
    false,
    "driving out must not enter",
  );
  assert.equal(
    crossedTowerEntry(142, 33, 142, 31),
    false,
    "another doorway must not enter",
  );
  assert.equal(
    crossedTowerEntry(145, 33, 142, 31),
    false,
    "crossing outside the opening must not enter",
  );
  assert.equal(
    crossedTowerEntry(136, 60, 136, 31),
    false,
    "a teleport must not enter",
  );
});

test("tower entry accepts a fast crossing that ends inside the lobby", () => {
  assert.equal(crossedTowerEntry(136, 32.1, 136, 27.5), true);
});

test("tower entry rejects a teleport-like long segment with a valid wall crossing", () => {
  assert.equal(crossedTowerEntry(-100, 33, 372, 31), false);
});

test("tower entry clearance pose puts the longest car fully inside the lobby", () => {
  const pose = tower.getTowerEntryPose();
  assert.deepEqual(pose, { x: 136, z: 24, yaw: Math.PI });

  const halfLength = 5.08 / 2;
  const halfWidth = 2.08 / 2;
  const cos = Math.cos(pose.yaw);
  const sin = Math.sin(pose.yaw);
  const colliders = [...createTowerWallColliders(), createTowerDoorCollider(1)];
  for (const localX of [-halfWidth, halfWidth]) {
    for (const localZ of [-halfLength, halfLength]) {
      const x = pose.x + cos * localX + sin * localZ;
      const z = pose.z - sin * localX + cos * localZ;
      assert.equal(
        blocks(colliders, x, z),
        false,
        `car corner ${x},${z} must clear the closed door`,
      );
      assert.ok(
        z < APEX_TOWER.doorZ - APEX_TOWER.wallThickness,
        "the whole car must be north of the facade",
      );
    }
  }
});

test("tower interior furniture stays inside the shell and leaves the entry corridor clear", () => {
  const colliders = createTowerInteriorColliders();
  assert.ok(colliders.length >= 6, "the lobby needs furnished collision zones");
  assert.ok(colliders.every((collider) => collider.tag === "tower-interior"));
  assert.ok(
    colliders.every((collider) => collider.minX >= 128 && collider.maxX <= 192),
  );
  assert.ok(
    colliders.every((collider) => collider.minZ >= -32 && collider.maxZ <= 32),
  );
  for (const x of [134, 136, 138]) {
    for (const z of [30, 28, 24, 22, 20, 18]) {
      assert.equal(
        blocks(colliders, x, z),
        false,
        `entry corridor ${x},${z} must remain drivable`,
      );
    }
  }
  assert.equal(
    blocks(colliders, 136, 16),
    true,
    "check-in console must be solid",
  );
  assert.equal(blocks(colliders, 160, 4), true, "reception desk must be solid");
});

test("the tower entry pose and longest car clear the new interior furniture", () => {
  const pose = tower.getTowerEntryPose();
  const colliders = createTowerInteriorColliders();
  const halfLength = 5.08 / 2;
  const halfWidth = 2.08 / 2;
  const cos = Math.cos(pose.yaw);
  const sin = Math.sin(pose.yaw);
  for (const localX of [-halfWidth, halfWidth]) {
    for (const localZ of [-halfLength, halfLength]) {
      const x = pose.x + cos * localX + sin * localZ;
      const z = pose.z - sin * localX + cos * localZ;
      assert.equal(
        blocks(colliders, x, z),
        false,
        `car corner ${x},${z} must clear lobby furniture`,
      );
    }
  }
});

test("tower entry latch rearms only after leaving the full approach rectangle", () => {
  assert.equal(
    tower.shouldRearmTowerEntry(true, 136, 36),
    false,
    "turning around inside must stay latched",
  );
  assert.equal(
    tower.shouldRearmTowerEntry(true, 141, 42),
    false,
    "the rectangle boundary is still inside",
  );
  assert.equal(
    tower.shouldRearmTowerEntry(true, 141.1, 36),
    true,
    "a sideways exit must rearm",
  );
  assert.equal(
    tower.shouldRearmTowerEntry(true, 136, 42.1),
    true,
    "leaving south must rearm",
  );
  assert.equal(
    tower.shouldRearmTowerEntry(true, 136, 31.9),
    true,
    "leaving north must rearm",
  );
  assert.equal(
    tower.shouldRearmTowerEntry(false, 141.1, 36),
    false,
    "an unlatched entry stays unlatched",
  );
});

test("detailed door frames stay outside the full drivable opening", () => {
  const frame = tower.APEX_TOWER_DOOR_FRAME;
  assert.ok(frame, "shared door frame dimensions must be defined");
  const halfWidth = APEX_TOWER.doorWidth / 2;
  assert.ok(
    halfWidth + frame.postOffset - frame.postWidth / 2 >= halfWidth,
    "door posts must not narrow the collider-clear opening",
  );
  assert.ok(
    halfWidth + frame.railOffset - frame.railWidth / 2 >= halfWidth,
    "inner guide rails must not narrow the collider-clear opening",
  );
});

test("tower door mechanisms use three shared instanced draws", async () => {
  const city = await readFile(
    new URL("../src/world/city.js", import.meta.url),
    "utf8",
  );
  const doorStart = city.indexOf("  _buildTowerDoor(definition, state, doorZ)");
  const mechanismStart = city.indexOf("  _buildTowerDoorMechanisms()");
  assert.ok(
    doorStart >= 0 && mechanismStart > doorStart,
    "shared mechanism builder must follow the static door builder",
  );
  const doorBody = city.slice(doorStart, mechanismStart);
  assert.doesNotMatch(
    doorBody,
    /new THREE\.Mesh\(/,
    "per-door static geometry must not create standalone mechanism meshes",
  );
  const mechanismBody = city.slice(
    mechanismStart,
    city.indexOf("  _buildMall()", mechanismStart),
  );
  assert.equal(
    (mechanismBody.match(/new THREE\.InstancedMesh\(/g) || []).length,
    3,
    "rollers, rods, and lamps must each use one shared instanced mesh",
  );
  assert.equal(
    (mechanismBody.match(/doorCount \* 2/g) || []).length,
    2,
    "paired rods and lamps need two instances per door",
  );
});
