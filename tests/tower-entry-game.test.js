import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  beginTowerEntry,
  lockTowerEntry,
  cancelTowerEntry,
  saveCareerPosition,
} from "../src/game/tower-entry.js";

function fixture() {
  const calls = [];
  const player = {
    pos: { x: 136, y: 0, z: 24 },
    yaw: Math.PI,
    def: { id: "sp320" },
    fuel: 50,
    damage: 10,
    setPose(x, z, yaw) {
      this.pos = { x, y: 0, z };
      this.yaw = yaw;
      calls.push(["setPose", x, z, yaw]);
    },
  };
  const game = {
    state: "menu",
    player,
    raceManager: { online: false },
    world: {
      setTowerEntryOpen(open) {
        calls.push(["door", open]);
      },
    },
    camera: {
      snap(car) {
        calls.push(["cameraSnap", car.pos.x, car.pos.z]);
      },
    },
    stopOnlineSession() {
      calls.push(["stopOnlineSession"]);
    },
    syncPlayerFuel() {
      calls.push(["fuel"]);
      if (this.raceManager.online) return;
      const owned = this.save.owned[this.player.def.id];
      if (owned) owned.fuel = Math.round(this.player.fuel * 10) / 10;
    },
    syncPlayerDamage() {
      calls.push(["damage"]);
      if (this.raceManager.online) return;
      const owned = this.save.owned[this.player.def.id];
      if (owned) owned.damage = Math.round((this.player.damage || 0) * 10) / 10;
    },
    save: {
      position: { x: 135.5, z: 34, yaw: 3.05 },
      owned: { sp320: { fuel: 100, damage: 0 } },
    },
  };
  return { game, player, calls };
}

test("beginning tower entry clones the street return pose", () => {
  const f = fixture();
  const returnPose = { x: 135.5, z: 34, yaw: 3.05 };
  assert.equal(beginTowerEntry(f.game, returnPose), true);
  assert.deepEqual(f.game._towerReturnPose, returnPose);
  assert.notEqual(f.game._towerReturnPose, returnPose);
  returnPose.x = 999;
  assert.equal(f.game._towerReturnPose.x, 135.5);
});

test("beginning tower entry repairs a crossing-step autosave with the street pose", () => {
  const f = fixture();
  f.player.setPose(136, 31.9, Math.PI);
  f.game.save.position = { x: 136, z: 31.9, yaw: Math.PI };
  beginTowerEntry(f.game, { x: 135.5, z: 34, yaw: 3.05 });
  assert.deepEqual(f.game.save.position, { x: 135.5, z: 34, yaw: 3.05 });
});

test("readying online secures door 1 only during an active tower visit", () => {
  const f = fixture();
  assert.equal(lockTowerEntry(f.game), false);
  assert.deepEqual(f.calls, []);
  beginTowerEntry(f.game, { x: 135.5, z: 34, yaw: 3.05 });
  assert.equal(lockTowerEntry(f.game), true);
  assert.deepEqual(f.calls, [["door", false]]);
});

test("cancelling the tower flow restores the street pose and reopens door 1", () => {
  const f = fixture();
  beginTowerEntry(f.game, { x: 135.5, z: 34, yaw: 3.05 });
  assert.equal(cancelTowerEntry(f.game), true);
  assert.equal(f.game._towerReturnPose, null);
  assert.equal(f.game._towerEntryRearm, true);
  assert.deepEqual(f.calls, [
    ["stopOnlineSession"],
    ["door", true],
    ["setPose", 135.5, 34, 3.05],
    ["cameraSnap", 135.5, 34],
  ]);
  assert.equal(cancelTowerEntry(f.game), false);
});

test("career position saves skip the temporary indoor tower pose", () => {
  const f = fixture();
  beginTowerEntry(f.game, { x: 135.5, z: 34, yaw: 3.05 });
  assert.equal(saveCareerPosition(f.game), false);
  assert.deepEqual(f.game.save.position, { x: 135.5, z: 34, yaw: 3.05 });
  assert.deepEqual(f.calls, [["fuel"], ["damage"]]);

  f.calls.length = 0;
  f.game._towerReturnPose = null;
  f.player.setPose(140, 20, 1.2);
  assert.equal(saveCareerPosition(f.game), true);
  assert.deepEqual(f.game.save.position, { x: 140, z: 20, yaw: 1.2 });
  assert.deepEqual(f.calls.slice(-3), [
    ["setPose", 140, 20, 1.2],
    ["fuel"],
    ["damage"],
  ]);
});

test("tower-entry saves synchronize fuel and damage without replacing the return pose", () => {
  const f = fixture();
  const returnPose = { x: 135.5, z: 34, yaw: 3.05 };
  beginTowerEntry(f.game, returnPose);
  f.player.fuel = 42.36;
  f.player.damage = 17.84;

  assert.equal(saveCareerPosition(f.game), false);
  assert.deepEqual(f.game.save.position, returnPose);
  assert.deepEqual(f.game.save.owned.sp320, { fuel: 42.4, damage: 17.8 });
});

test("online race poses never overwrite the career position", () => {
  const f = fixture();
  f.game.raceManager.online = true;
  f.player.setPose(168, 42, Math.PI);
  assert.equal(saveCareerPosition(f.game), false);
  assert.deepEqual(f.game.save.position, { x: 135.5, z: 34, yaw: 3.05 });
});

test("periodic autosave uses the tower-safe career position guard", async () => {
  const source = await readFile(
    new URL("../src/game/game.js", import.meta.url),
    "utf8",
  );
  const autosave = source.match(/  autosave\(\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(autosave, "periodic autosave must be present");
  assert.match(autosave, /if \(!saveCareerPosition\(this\)\) return;/);
  assert.doesNotMatch(
    autosave,
    /at\.x = this\.player\.pos\.x;/,
    "autosave must not bypass the tower pose guard",
  );
});
