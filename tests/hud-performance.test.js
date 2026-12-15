import test from "node:test";
import assert from "node:assert/strict";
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
