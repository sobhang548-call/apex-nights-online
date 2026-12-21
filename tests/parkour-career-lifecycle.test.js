import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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

test("clearing a career run also restores the inspection bay and hides the HUD", () => {
  const game = Object.create(Game.prototype);
  const bay = { exitOpen: true, open: true };
  game._pkRuns = [{ course: { inspection: bay }, phase: "run" }];
  game._parkourInspectionCareerStart = "stunt";
  game._pkReadyShown = true;
  let challenges = 0;
  let countdowns = 0;
  game.hud = {
    hideChallenge() {
      challenges++;
    },
    hideCountdown() {
      countdowns++;
    },
  };

  game._clearParkour(0);

  assert.equal(game._pkRuns[0], null);
  assert.equal(bay.exitOpen, false);
  assert.equal(bay.open, false);
  assert.equal(game._parkourInspectionCareerStart, null);
  assert.equal(game._pkReadyShown, false);
  assert.equal(challenges, 1);
  assert.equal(countdowns, 1);
});

test("reset, menu return and career start all end a live parkour run", async () => {
  const source = await readFile(
    new URL("../src/game/game.js", import.meta.url),
    "utf8",
  );
  assert.match(source, /else if \(this\.parkourFor\(0\)\) \{/);
  assert.match(source, /RUN CANCELLED/);
  const menu = source.slice(
    source.indexOf("returnToMenu()"),
    source.indexOf("toast(title"),
  );
  assert.match(menu, /this\.clearParkourRuns\(\);/);
  const start = source.slice(
    source.indexOf("startRun()"),
    source.indexOf("_recoverBuriedCar()"),
  );
  assert.match(start, /this\.clearParkourRuns\(\);/);
});

test("online state packets accept the full attainable speed range", async () => {
  const protocol = await readFile(
    new URL("../src/online-protocol.js", import.meta.url),
    "utf8",
  );
  const online = await readFile(
    new URL("../src/game/online-parkour.js", import.meta.url),
    "utf8",
  );
  assert.match(protocol, /finite\(value\.speed, 0, 500\)/);
  assert.match(online, /finite\(value\.speed, 0, 500\)/);
});
