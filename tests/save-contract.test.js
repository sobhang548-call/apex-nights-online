import test from "node:test";
import assert from "node:assert/strict";
import {
  saveTimestamp,
  careerPayload,
  chooseNewestSave,
  nextSaveTimestamp,
  mergeStarterProgress,
  withLocalRuntime,
} from "../src/save-contract.js";

const local = {
  money: 1000,
  updatedAt: 200,
  createdAt: 100,
  settings: { quality: "ultra", controls: { sensitivity: 2 } },
};
const cloud = {
  money: 9000,
  updatedAt: 300,
  createdAt: 100,
  settings: { quality: "low", controls: { sensitivity: 0.5 } },
};

test("save timestamp falls back to creation time and then current time", () => {
  assert.equal(saveTimestamp(local), 200);
  assert.equal(saveTimestamp({ createdAt: 120 }), 120);
  assert.equal(saveTimestamp({}, 500), 500);
  assert.equal(saveTimestamp({ updatedAt: "bad", createdAt: 120 }), 120);
});

test("career payload excludes device-local settings and transport revision", () => {
  const payload = careerPayload({ ...cloud, revision: 4 });
  assert.equal(payload.money, 9000);
  assert.equal("settings" in payload, false);
  assert.equal("revision" in payload, false);
});

test("newer cloud progress wins without replacing device settings", () => {
  const result = chooseNewestSave(local, cloud);
  assert.equal(result.money, 9000);
  assert.equal(result.updatedAt, 300);
  assert.deepEqual(result.settings, local.settings);
});

test("newer local progress wins without importing cloud settings", () => {
  const result = chooseNewestSave({ ...local, updatedAt: 400 }, cloud);
  assert.equal(result.money, 1000);
  assert.deepEqual(result.settings, local.settings);
});

test("legacy and invalid timestamps do not outrank valid saves", () => {
  assert.equal(
    chooseNewestSave(local, { money: 1 }, local.settings, 100).money,
    1000,
  );
  assert.equal(
    chooseNewestSave({ ...local, updatedAt: undefined }, cloud).money,
    9000,
  );
});

test("equal timestamps prefer cloud progress over divergent local progress", () => {
  const result = chooseNewestSave(local, { ...cloud, updatedAt: 200 });
  assert.equal(result.money, 9000);
  assert.deepEqual(result.settings, local.settings);
  assert.equal("settings" in careerPayload(result), false);
});

test("next save timestamp is strictly monotonic", () => {
  const first = { ...local, updatedAt: 1000 };
  nextSaveTimestamp(first, 500);
  assert.equal(first.updatedAt, 1001);
  nextSaveTimestamp(first, 2000);
  assert.equal(first.updatedAt, 2000);
  nextSaveTimestamp(first, 2000);
  assert.equal(first.updatedAt, 2001);
});

const starterCareer = () => ({
  money: 8500,
  wins: 0,
  races: 0,
  completed: [],
  best: {},
  trapBest: {},
  driftBest: {},
  speedRecord: 0,
  parkourBest: 0,
  jumpBest: 0,
  active: "sp320",
  createdAt: 100,
  updatedAt: 200,
  owned: {
    sp320: {
      upgrades: { engine: 1 },
      invested: 100,
      cosmetics: { paint: "red" },
      paints: ["red"],
    },
  },
});

const cloudCareer = () => ({
  ...starterCareer(),
  money: 99000,
  wins: 5,
  races: 8,
  updatedAt: 300,
  owned: {
    sp320: {
      upgrades: { engine: 2 },
      invested: 300,
      cosmetics: { paint: "purple" },
      paints: ["red", "purple"],
    },
  },
});

test("starter deltas add upgrades and investment to existing cloud cars", () => {
  const local = starterCareer();
  local.owned.sp320 = {
    upgrades: { engine: 3 },
    invested: 400,
    cosmetics: { paint: "blue" },
    paints: ["red", "blue"],
  };
  local.updatedAt = 400;
  const result = mergeStarterProgress(starterCareer(), local, cloudCareer());
  assert.equal(result.owned.sp320.upgrades.engine, 4);
  assert.equal(result.owned.sp320.invested, 600);
  assert.equal(result.owned.sp320.cosmetics.paint, "blue");
  assert.deepEqual(result.owned.sp320.paints, ["red", "purple", "blue"]);
});

test("unchanged starter cosmetics preserve the cloud selection", () => {
  const local = starterCareer();
  local.owned.sp320.upgrades.engine = 2;
  local.updatedAt = 400;
  const result = mergeStarterProgress(starterCareer(), local, cloudCareer());
  assert.equal(result.owned.sp320.cosmetics.paint, "purple");
});

test("cars acquired offline survive when cloud progress lacks them", () => {
  const local = starterCareer();
  local.owned.gt = {
    upgrades: { engine: 2 },
    invested: 500,
    cosmetics: {},
    paints: ["gold"],
  };
  local.active = "gt";
  local.updatedAt = 400;
  const result = mergeStarterProgress(starterCareer(), local, cloudCareer());
  assert.deepEqual(result.owned.gt.upgrades, local.owned.gt.upgrades);
  assert.equal(result.owned.gt.invested, local.owned.gt.invested);
  assert.deepEqual(result.owned.gt.paints, local.owned.gt.paints);
  assert.equal(result.active, "gt");
});

test("a starter car missing from cloud progress is copied without doubling deltas", () => {
  const local = starterCareer();
  local.owned.sp320.upgrades.engine = 2;
  local.owned.sp320.invested = 400;
  local.updatedAt = 400;
  const cloud = cloudCareer();
  delete cloud.owned.sp320;
  const result = mergeStarterProgress(starterCareer(), local, cloud);
  assert.equal(result.owned.sp320.upgrades.engine, 2);
  assert.equal(result.owned.sp320.invested, 400);
});

test("runtime preservation does not mutate the selected cloud career", () => {
  const cloud = cloudCareer();
  const local = starterCareer();
  local.timeOfDay = 12;
  local.owned.sp320.fuel = 75;
  local.owned.sp320.damage = 10;
  const result = withLocalRuntime(cloud, local);
  assert.equal(result.timeOfDay, 12);
  assert.equal(result.owned.sp320.fuel, 75);
  assert.equal(result.owned.sp320.damage, 10);
  assert.equal("fuel" in cloud.owned.sp320, false);
  assert.notEqual(result.owned.sp320, cloud.owned.sp320);
});
