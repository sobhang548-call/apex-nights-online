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

const { RaceManager } = await import("../src/game/race.js");

function normalizeCode(text) {
  return text.replace(/["']/g, "'").replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/,\s*([)\]])/g, "$1").replace(/,(\s*})/g, "$1");
}

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const readCode = (path) => read(path).then(normalizeCode);
const [main, game, race] = await Promise.all([
  readCode("src/main.js"),
  readCode("src/game/game.js"),
  readCode("src/game/race.js"),
]);

test("fixed-step catch-up preserves real time through cumulative frame timestamps", () => {
  assert.match(main, /const SIM_MAX = 12;/);
  assert.match(
    main,
    /simAcc = Math\.min\(simAcc \+ Math\.min\(rawDt, SIM_STEP \* SIM_MAX\), SIM_STEP \* SIM_MAX\);/,
  );
  assert.match(
    main,
    /while \(simAcc \+ 1e-9 >= SIM_STEP && simSteps < SIM_MAX\) \{/,
  );
  assert.match(main, /simAcc = Math\.max\(0, simAcc - SIM_STEP\);/);

  const step = 1 / 60;
  const consume = (accumulator, rawDt) => {
    accumulator = Math.min(accumulator + Math.min(rawDt, step * 12), step * 12);
    let simSteps = 0;
    while (accumulator + 1e-9 >= step && simSteps < 12) {
      accumulator = Math.max(0, accumulator - step);
      simSteps++;
    }
    return { simAcc: accumulator, simSteps };
  };
  for (const fps of [15, 10, 9, 8, 5]) {
    let accumulator = 0;
    let totalSteps = 0;
    let last = 123.456;
    const frames = fps * 60;
    for (let frame = 0; frame < frames; frame++) {
      const now = last + 1000 / fps;
      const rawDt = Math.min(0.25, (now - last) / 1000 || 0.016);
      last = now;
      const consumed = consume(accumulator, rawDt, step, 6);
      accumulator = consumed.simAcc;
      totalSteps += consumed.simSteps;
    }
    assert.equal(
      totalSteps,
      (frames * 60) / fps,
      `${fps} fps must simulate 60 seconds per minute`,
    );
  }
});

test("catch-up presents only on the final planned fixed step", () => {
  assert.match(
    main,
    /const plannedSteps = Math\.min\(SIM_MAX, Math\.floor\(\(simAcc \+ 1e-9\) \/ SIM_STEP\)\);/,
  );
  assert.match(main, /const presentationDt = plannedSteps \* SIM_STEP;/);
  assert.match(main, /const present = simSteps === plannedSteps - 1;/);
  assert.match(
    main,
    /game\.update\(SIM_STEP, \{ presentation: present, presentationDt, camera: game\.state !== 'play' \}\);/,
  );
});

test("high-refresh zero-step frames preserve interaction edges for the next simulation step", () => {
  assert.match(main, /if \(plannedSteps > 0\) input\.endFrame\(\);/);
  assert.doesNotMatch(
    main,
    /\n    input\.endFrame\(\);\n  \}/,
    "a frame without simulation must not consume a race or menu press",
  );
});

test("zero-step frames do not consume menu navigation edges", () => {
  const planned = main.indexOf("const plannedSteps =");
  const menu = main.indexOf("menuNav.update(input);");
  assert.ok(
    planned >= 0 && menu > planned,
    "the fixed-step plan must exist before menu navigation",
  );
  assert.match(main, /if \(plannedSteps > 0\) menuNav\.update\(input\);/);
});

test("career and online race managers receive the presentation cadence without skipping simulation", () => {
  assert.match(race, /update\(dt, options = \{\}\) \{/);
  assert.match(race, /this\.onlineSession\.update\(dt, options\);/);
  assert.match(
    game,
    /this\.raceManager\.update\(dt, \{\s*presentation: present,\s*presentationDt: visualDt\s*\}\);/,
  );
});

test("career cinematics and race HUD present once at the end of catch-up", () => {
  for (const phase of ["intro", "countdown"]) {
    const cinematics = [];
    const manager = Object.create(RaceManager.prototype);
    Object.assign(manager, {
      phase,
      phaseTimer: 0,
      count: 3,
      cameraMode: "chase",
      game: {
        player: {},
        camera: {
          updateCinematic(dt) {
            cinematics.push(dt);
          },
        },
        hud: {
          hideIntro() {},
          showCountdown() {},
          showGo() {},
          setLetterbox() {},
          setRaceVisible() {},
        },
        audio: { countdown() {} },
      },
    });
    manager.update(1 / 60, { presentation: false, presentationDt: 0.2 });
    manager.update(1 / 60, { presentation: true, presentationDt: 0.2 });
    assert.deepEqual(
      cinematics,
      [0.2],
      `${phase} must not repeat during catch-up`,
    );
  }

  const hud = [];
  const manager = Object.create(RaceManager.prototype);
  Object.assign(manager, {
    phase: "racing",
    time: 0,
    lap: 1,
    nextIdx: 0,
    position: 1,
    rivals: [],
    online: false,
    race: { name: "TEST RACE", laps: 1 },
    game: {
      player: { pos: { x: 0, z: 0 } },
      hud: {
        updateRace() {
          hud.push("race");
        },
      },
    },
    _updateRivals() {},
    _separate() {},
    _updatePlayerProgress() {},
    _updateStandings() {},
  });
  manager.update(1 / 60, { presentation: false, presentationDt: 0.2 });
  manager.update(1 / 60, { presentation: true, presentationDt: 0.2 });
  assert.deepEqual(hud, ["race"]);
});

test("career racing updates the race HUD only once per simulation step", () => {
  const start = game.indexOf(
    "if (racing) {",
  );
  const end = game.indexOf("} else {", start);
  assert.ok(start >= 0 && end > start, "career racing update block must exist");
  const block = game.slice(start, end);
  assert.doesNotMatch(
    block,
    /this\.hud\.updateRace\(/,
    "RaceManager already updates the HUD after standings are finalized",
  );
  assert.match(race, /this\.game\.hud\.updateRace\(\{/);
});
