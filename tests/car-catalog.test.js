import test from "node:test";
import assert from "node:assert/strict";
import { CARS, CAR_BY_ID, computeStats } from "../src/data.js";

const EXPECTED = [
  ["solara", "convertible", "CONVERTIBLE GT"],
  ["trailmaster", "suv", "PERFORMANCE SUV"],
  ["imperial", "luxury", "LUXURY LIMOUSINE"],
  ["grandline", "full-sedan", "FULL-SIZE SEDAN"],
  ["courier", "van", "PREMIUM CITY VAN"],
  ["pico", "compact", "COMPACT HATCH"],
];

test("new vehicle categories are present in the public car catalogue", () => {
  for (const [id, category, cls] of EXPECTED) {
    const car = CAR_BY_ID[id];
    assert.ok(car, `missing ${id}`);
    assert.equal(car.category, category);
    assert.equal(car.cls, cls);
    assert.ok(car.shape.length > 3.8);
    assert.ok(car.shape.width > 1.7);
    assert.ok(car.shape.wheelbase > 2.4);
    assert.ok(car.power > 150);
    assert.ok(car.topSpeed > 190);
  }
});

test("new vehicles have complete performance and visual metadata", () => {
  for (const [id] of EXPECTED) {
    const car = CAR_BY_ID[id];
    assert.ok(car.brand && car.name && car.tagline && car.color);
    assert.ok(["RWD", "FWD", "AWD"].includes(car.drive));
    assert.ok(car.shape.grille && car.shape.lights);
    assert.ok(car.shape.exhaust >= 0);
    assert.ok(car.shape.cabin.length === 4);
    const stats = computeStats(car, {});
    assert.ok(Number.isFinite(stats.mass));
    assert.ok(Number.isFinite(stats.topSpeed));
    assert.ok(Number.isFinite(stats.powerW));
  }
});

test("the convertible has open-top geometry metadata and the full sedan is longer than the starter", () => {
  assert.equal(CAR_BY_ID.solara.shape.openTop, true);
  assert.equal(CAR_BY_ID.solara.shape.type, "convertible");
  assert.ok(CAR_BY_ID.grandline.shape.length > CAR_BY_ID.sp320.shape.length);
  assert.ok(CARS.includes(CAR_BY_ID.courier));
});
