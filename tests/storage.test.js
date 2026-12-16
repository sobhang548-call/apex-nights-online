import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_KEY } from "../src/data.js";
import {
  preparePlayerSave,
  setSavePlayer,
  loadSave,
  writeSave,
  clearSave,
  newSave,
  onSaveWritten,
} from "../src/storage.js";

function installStorage() {
  const values = new Map();
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  return values;
}

test("account caches keep two players separate on one browser", () => {
  const values = installStorage();
  setSavePlayer("one");
  const first = newSave();
  first.money = 111;
  writeSave(first);
  setSavePlayer("two");
  assert.equal(loadSave(), null);
  const second = newSave();
  second.money = 222;
  writeSave(second);
  setSavePlayer("one");
  assert.equal(loadSave().money, 111);
  setSavePlayer("two");
  assert.equal(loadSave().money, 222);
  clearSave();
  setSavePlayer("one");
  assert.equal(loadSave().money, 111);
  assert.equal(values.has(`${SAVE_KEY}:two`), false);
});

test("legacy progress is claimed once by the first signed-in player", () => {
  const values = installStorage();
  const legacy = { ...newSave(), money: 4321 };
  values.set(SAVE_KEY, JSON.stringify(legacy));
  preparePlayerSave("first");
  setSavePlayer("first");
  assert.equal(loadSave().money, 4321);
  preparePlayerSave("second");
  setSavePlayer("second");
  assert.equal(loadSave(), null);
});

test("existing account cache is never replaced by legacy progress", () => {
  const values = installStorage();
  values.set(SAVE_KEY, JSON.stringify({ ...newSave(), money: 9999 }));
  preparePlayerSave("first");
  setSavePlayer("first");
  const save = loadSave();
  save.money = 100;
  writeSave(save);
  values.set(SAVE_KEY, JSON.stringify({ ...newSave(), money: 8888 }));
  preparePlayerSave("first");
  assert.equal(loadSave().money, 100);
  preparePlayerSave("second");
  setSavePlayer("second");
  assert.equal(loadSave(), null);
});

test("an existing account cache consumes the unclaimed legacy career", () => {
  const values = installStorage();
  values.set(`${SAVE_KEY}:first`, JSON.stringify({ ...newSave(), money: 100 }));
  values.set(SAVE_KEY, JSON.stringify({ ...newSave(), money: 9999 }));
  preparePlayerSave("first");
  assert.equal(JSON.parse(values.get(`${SAVE_KEY}:first`)).money, 100);
  preparePlayerSave("second");
  setSavePlayer("second");
  assert.equal(loadSave(), null);
});

test("a failed legacy claim rolls back a newly copied career", () => {
  const values = installStorage();
  values.set(SAVE_KEY, JSON.stringify({ ...newSave(), money: 9999 }));
  localStorage.setItem = (key, value) => {
    if (key === "apex-nights-save-claimed-v1") throw new Error("quota");
    values.set(key, value);
  };
  preparePlayerSave("first");
  assert.equal(values.has(`${SAVE_KEY}:first`), false);
  assert.equal(values.has("apex-nights-save-claimed-v1"), false);
});

test("settings-only persistence does not advance career time or notify cloud sync", () => {
  installStorage();
  setSavePlayer("one");
  const save = newSave();
  writeSave(save, { touch: false });
  const before = save.updatedAt;
  let notifications = 0;
  onSaveWritten(() => {
    notifications++;
  });
  save.settings.quality = "ultra";
  writeSave(save, { touch: false });
  assert.equal(save.updatedAt, before);
  assert.equal(notifications, 0);
  assert.equal(loadSave().settings.quality, "ultra");
  onSaveWritten(null);
});

test("advanced audio settings have defaults and are bounded when loaded", () => {
  const values = installStorage();
  setSavePlayer("one");
  const defaults = newSave().settings;
  assert.equal(defaults.music, 65);
  assert.equal(defaults.engine, 80);
  assert.equal(defaults.effects, 85);
  assert.equal(defaults.weather, 70);
  values.set(
    `${SAVE_KEY}:one`,
    JSON.stringify({
      ...newSave(),
      settings: { music: -20, engine: 140, effects: "loud", weather: 45 },
    }),
  );
  const loaded = loadSave().settings;
  assert.equal(loaded.music, 0);
  assert.equal(loaded.engine, 100);
  assert.equal(loaded.effects, defaults.effects);
  assert.equal(loaded.weather, 45);
});

test("detailed graphics settings have safe defaults and repair invalid saved values", () => {
  const values = installStorage();
  setSavePlayer("one");
  const defaults = newSave().settings;
  assert.equal(defaults.lightingQuality, "standard");
  assert.equal(defaults.antiAliasing, "auto");
  values.set(
    `${SAVE_KEY}:one`,
    JSON.stringify({
      ...newSave(),
      settings: { lightingQuality: "sunny", antiAliasing: "turbo" },
    }),
  );
  const loaded = loadSave().settings;
  assert.equal(loaded.lightingQuality, "standard");
  assert.equal(loaded.antiAliasing, "auto");
});

test("legacy race wins restore the completed chain used by map unlock markers", () => {
  installStorage();
  setSavePlayer("one");
  const save = newSave();
  save.completed = ["dockside"];
  save.raceWins = { sunset: true, notARealRace: true };
  writeSave(save, { touch: false });

  const loaded = loadSave();
  assert.deepEqual(loaded.completed, ["dockside", "sunset"]);
});

test("failed gameplay writes notify cloud sync and identify the storage failure", () => {
  installStorage();
  setSavePlayer("one");
  const save = newSave();
  const notifications = [];
  onSaveWritten((_save, touch, stored) => {
    notifications.push({ touch, stored });
  });
  localStorage.setItem = () => {
    throw new Error("quota");
  };
  try {
    assert.equal(writeSave(save), false);
    assert.deepEqual(notifications, [{ touch: true, stored: false }]);
  } finally {
    onSaveWritten(null);
  }
});

test("gameplay writes receive monotonic timestamps and restored writes do not", () => {
  installStorage();
  setSavePlayer("one");
  const save = newSave();
  writeSave(save, { touch: false });
  const restored = save.updatedAt;
  writeSave(save);
  assert.ok(save.updatedAt > restored);
  const written = JSON.parse(localStorage.getItem(`${SAVE_KEY}:one`));
  assert.equal(writeSave(save, { touch: false }), true);
  assert.equal(
    JSON.parse(localStorage.getItem(`${SAVE_KEY}:one`)).updatedAt,
    written.updatedAt,
  );
});
