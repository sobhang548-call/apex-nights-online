import test from "node:test";
import assert from "node:assert/strict";
import { CARS, CAR_BY_ID, computeStats } from "../src/data.js";

const EXPECTED = [
  ["solara", "convertible", "CONVERTIBLE GT"],
  ["breeze", "convertible", "AFFORDABLE CONVERTIBLE"],
  ["trailmaster", "suv", "PERFORMANCE SUV"],
  ["urbantrail", "suv", "COMPACT SUV"],
  ["imperial", "luxury", "LUXURY LIMOUSINE"],
  ["velour", "luxury", "ENTRY LUXURY SEDAN"],
  ["grandline", "full-sedan", "FULL-SIZE SEDAN"],
  ["executive300", "full-sedan", "FULL-SIZE FAMILY SEDAN"],
  ["courier", "van", "PREMIUM CITY VAN"],
  ["familyline", "van", "PEOPLE VAN"],
  ["pico", "compact", "COMPACT HATCH"],
  ["zip", "compact", "CITY COMPACT"],
];

const ADDED_IDS = EXPECTED.map(([id]) => id);
const LOCKED_IDS = [
  "aero",
  "apexr",
  "velocita",
  "eclipsegt",
  "nightdrive",
  "royalawd",
  "monarchx",
];

test("new vehicle categories are present in the public car catalogue", () => {
  for (const [id, category, cls] of EXPECTED) {
    const car = CAR_BY_ID[id];
    assert.ok(car, `missing ${id}`);
    assert.equal(car.category, category);
    assert.equal(car.cls, cls);
    assert.ok(car.shape.length > 3.5);
    assert.ok(car.shape.width > 1.6);
    assert.ok(car.shape.wheelbase > 2.3);
    assert.ok(car.power > 100);
    assert.ok(car.topSpeed > 170);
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

test("every requested category has multiple price points including affordable options", () => {
  for (const category of ["convertible", "suv", "luxury", "full-sedan", "van", "compact"]) {
    const cars = CARS.filter((car) => car.category === category);
    assert.ok(cars.length >= 2, `${category} should have multiple models`);
    assert.ok(Math.min(...cars.map((car) => car.price)) <= 68500);
  }
  assert.equal(CAR_BY_ID.zip.price, 12900);
  assert.equal(CAR_BY_ID.breeze.price, 28500);
  assert.equal(CAR_BY_ID.familyline.price, 24800);
});

test("added cars precede the final locked-car catalogue block", () => {
  const positions = new Map(CARS.map((car, index) => [car.id, index]));
  const lastAdded = Math.max(...ADDED_IDS.map((id) => positions.get(id)));
  const firstLocked = Math.min(...LOCKED_IDS.map((id) => positions.get(id)));
  assert.ok(lastAdded < firstLocked);
  assert.deepEqual(
    CARS.slice(-LOCKED_IDS.length).map((car) => car.id),
    LOCKED_IDS,
  );
});
