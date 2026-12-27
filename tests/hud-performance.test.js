import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Hud } from "../src/ui/hud.js";

function textNode() {
  return { textContent: "" };
}

function raceHud() {
  const hud = Object.create(Hud.prototype);
  hud.racePos = textNode();
  hud.raceTotal = textNode();
  hud.raceName = textNode();
  hud.raceLap = textNode();
  hud.raceTime = textNode();
  return hud;
}

const state = (time, position = 1) => ({
  position,
  total: 4,
  lap: 1,
  laps: 3,
  time,
  name: "Test Race",
});

test("race HUD throttles timer writes while position changes remain immediate", () => {
  const hud = raceHud();
  let timeWrites = 0;
  let positionWrites = 0;
  Object.defineProperty(hud.raceTime, "textContent", {
    get() {
      return this._timeText || "";
    },
    set(value) {
      this._timeText = value;
      timeWrites++;
    },
  });
  Object.defineProperty(hud.racePos, "textContent", {
    get() {
      return this._positionText || "";
    },
    set(value) {
      this._positionText = value;
      positionWrites++;
    },
  });

  hud.updateRace(state(0));
  hud.updateRace(state(1 / 60));
  hud.updateRace(state(1 / 60, 2));
  hud.updateRace(state(49 / 1000, 2));
  assert.equal(timeWrites, 1);
  assert.equal(positionWrites, 2);

  hud.updateRace(state(50 / 1000, 2));
  assert.equal(timeWrites, 2);
});

test("speed-line overlay is a pre-painted bitmap, not a masked CSS gradient", async () => {
  const [styles, hud] = await Promise.all([
    readFile(new URL("../styles.css", import.meta.url), "utf8"),
    readFile(new URL("../src/ui/hud.js", import.meta.url), "utf8"),
  ]);
  const block = styles.match(/#speedlines\s*\{[^}]*\}/);
  assert.ok(block, "speedlines rule exists");
  // The compositor built the masked conic-gradient layer on first show, which
  // froze the first flat-out frame for about a third of a second.
  assert.doesNotMatch(block[0], /mask-image|repeating-conic-gradient/);
  assert.match(block[0], /background-size:\s*100% 100%/);
  assert.match(hud, /this\.paintSpeedlines\(\);/);
  assert.match(hud, /el\.style\.backgroundImage = `url\(\$\{canvas\.toDataURL\("image\/png"\)\}\)`;/);
});

test("speed-line bitmap paints once into the overlay background", () => {
  const el = { style: {} };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      fillRect() {},
      createRadialGradient: () => ({ addColorStop() {} }),
    }),
    toDataURL: () => "data:image/png;base64,AA",
  };
  const hud = Object.create(Hud.prototype);
  hud.speedlines = el;
  const previous = globalThis.document;
  globalThis.document = { createElement: () => canvas };
  try {
    hud.paintSpeedlines();
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
  assert.ok(canvas.width > 0 && canvas.height > 0);
  assert.equal(el.style.backgroundImage, "url(data:image/png;base64,AA)");
});
