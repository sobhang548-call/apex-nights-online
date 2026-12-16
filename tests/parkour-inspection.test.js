import test from "node:test";
import assert from "node:assert/strict";
import {
  createParkourInspectionState,
  updateParkourInspection,
  PARKOUR_INSPECTION_SECONDS,
} from "../src/game/parkour-inspection.js";

const bay = { courseId: "stunt", minX: -10, maxX: 10, minZ: 0, maxZ: 12 };

function tick(state, position, speed, seconds) {
  return updateParkourInspection(state, bay, position, speed, seconds);
}

test("inspection only progresses while the car is inside and stopped", () => {
  const state = createParkourInspectionState();
  assert.equal(tick(state, { x: 30, z: 6 }, 0, 0.5).status, "idle");
  assert.equal(tick(state, { x: 0, z: 6 }, 18, 0.5).status, "waiting");
  assert.equal(state.held, 0);
  assert.equal(tick(state, { x: 0, z: 6 }, 0, 0.5).status, "checking");
  assert.equal(state.held, 0.5);
});

test("inspection completes after approximately one and a half seconds", () => {
  const state = createParkourInspectionState();
  assert.equal(tick(state, { x: 0, z: 6 }, 0, 0.5).completed, false);
  assert.equal(tick(state, { x: 0, z: 6 }, 0, 0.5).completed, false);
  const result = tick(state, { x: 0, z: 6 }, 0, 0.5);
  assert.equal(result.completed, true);
  assert.equal(state.phase, "complete");
  assert.equal(state.held, PARKOUR_INSPECTION_SECONDS);
  assert.equal(tick(state, { x: 0, z: 6 }, 0, 1).completed, false);
});

test("leaving the bay resets the inspection before the door can open", () => {
  const state = createParkourInspectionState();
  tick(state, { x: 0, z: 6 }, 0, 1.2);
  assert.equal(tick(state, { x: 0, z: 20 }, 0, 0.1).status, "idle");
  assert.equal(state.held, 0);
  assert.equal(state.phase, "idle");
  assert.equal(tick(state, { x: 0, z: 6 }, 0, 1.5).completed, true);
});

test("moving too fast drains progress and requires a fresh stationary check", () => {
  const state = createParkourInspectionState();
  tick(state, { x: 0, z: 6 }, 0, 1);
  assert.equal(tick(state, { x: 0, z: 6 }, 12, 0.25).status, "waiting");
  assert.equal(state.held, 0.5);
  assert.equal(tick(state, { x: 0, z: 6 }, 0, 0.9).completed, false);
  assert.equal(state.held, 1.4);
});
