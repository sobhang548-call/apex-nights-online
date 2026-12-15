import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const threeUrl = new URL("../vendor/three.module.min.js", import.meta.url).href;
const geometryUtilsUrl = new URL(
  "../vendor/addons/utils/BufferGeometryUtils.js",
  import.meta.url,
).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "three") return { url: threeUrl, shortCircuit: true };
    if (specifier === "three/addons/utils/BufferGeometryUtils.js") {
      return { url: geometryUtilsUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { Game } = await import("../src/game/game.js");

function fixture() {
  const game = Object.create(Game.prototype);
  game.scene = {};
  game.effects = null;
  game.audio = null;
  game.sky = { night: 0.5 };
  game.camera = { snap() {} };
  game.save = {
    active: "sp320",
    owned: {
      sp320: { upgrades: {}, cosmetics: {}, fuel: 64, damage: 41 },
      s13: { upgrades: { engine: 1 }, cosmetics: {}, fuel: 80, damage: 7 },
    },
  };
  game.player = {
    def: { id: "sp320" },
    pos: { x: 12, z: 34 },
    yaw: 0.75,
    fuel: 63,
    damage: 41,
    disposed: false,
    setNight() {},
    dispose() {
      this.disposed = true;
    },
  };
  game.VehicleClass = class {
    constructor(scene, def, upgrades, cosmetics, opts) {
      this.def = def;
      this.opts = opts;
      this.pos = { x: opts.x, z: opts.z };
      this.yaw = opts.yaw;
      this.fuel = opts.fuel ?? 100;
      this.damage = opts.damage ?? 0;
      this.disposed = false;
    }
    setNight() {}
    dispose() {
      this.disposed = true;
    }
  };
  game.raceManager = { online: false };
  return game;
}

test("online equipping uses a fresh condition-locked car and restores the career car unchanged", () => {
  const game = fixture();
  const careerCar = game.player;
  assert.equal(game.equipOnlineCar("s13"), true);
  assert.equal(careerCar.disposed, true);
  assert.equal(game.player.opts.damageLocked, true);
  assert.equal(game.player.damage, 0);
  assert.equal(game._onlineCareer.damage, 41);
  assert.equal(game._onlineCareer.fuel, 63);
  assert.equal(game.save.owned.sp320.damage, 41);

  game.restoreOnlinePlayer();
  assert.equal(game.player.def.id, "sp320");
  assert.equal(game.player.damage, 41);
  assert.equal(game.player.fuel, 63);
  assert.equal(game._onlineCareer, null);
});

test("online car state never overwrites the saved career condition", () => {
  const game = fixture();
  game.raceManager.online = true;
  game.player = { def: { id: "sp320" }, damage: 0 };
  game.syncPlayerDamage();
  assert.equal(game.save.owned.sp320.damage, 41);

  game.raceManager.online = false;
  game.player.damage = 12.34;
  game.syncPlayerDamage();
  assert.equal(game.save.owned.sp320.damage, 12.3);
});
