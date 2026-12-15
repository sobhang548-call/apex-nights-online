import test from "node:test";
import assert from "node:assert/strict";
import { Hud } from "../src/ui/hud.js";

function element() {
  const classes = new Set();
  return {
    textContent: "",
    innerHTML: "",
    classList: {
      add(name) {
        classes.add(name);
      },
      remove(name) {
        classes.delete(name);
      },
      toggle(name, force) {
        if (force === undefined ? classes.has(name) : force) classes.add(name);
        else classes.delete(name);
      },
      contains(name) {
        return classes.has(name);
      },
    },
  };
}

function fixture() {
  const fields = [
    "results",
    "resultPlace",
    "resultOrd",
    "resultKicker",
    "resultName",
    "resultTime",
    "resultPayout",
    "resultBest",
    "resultUnlock",
    "resultUnlockName",
    "btnRetry",
    "resultLapRow",
    "resultLap",
    "resultField",
    "resultFieldRows",
  ];
  const hud = Object.create(Hud.prototype);
  for (const field of fields) hud[field] = element();
  return hud;
}

const data = {
  position: 2,
  name: "MIDTOWN MAYHEM",
  time: 195,
  payout: 0,
  best: 62,
  lap: 3,
  laps: 3,
  canRetry: false,
  kicker: "ONLINE RACE COMPLETE · OFFICIAL FIELD RESULT",
  fieldResults: [
    {
      id: "p1",
      username: "Driver",
      number: 1,
      result: { position: 2, timeMs: 195000, bestLapMs: 62000 },
    },
    {
      id: "p2",
      username: "Rival",
      number: 2,
      result: { position: 1, timeMs: 190000, bestLapMs: 63000 },
    },
  ],
};

test("online results show selected race lap metadata and the official field", () => {
  const hud = fixture();
  hud.showResults(data);
  assert.equal(hud.resultName.textContent, "MIDTOWN MAYHEM");
  assert.equal(hud.resultLap.textContent, "3 / 3");
  assert.equal(hud.resultLapRow.classList.contains("hidden"), false);
  assert.equal(hud.resultField.classList.contains("hidden"), false);
  assert.match(hud.resultFieldRows.innerHTML, /OFFICIAL|P2/);
  assert.match(hud.resultFieldRows.innerHTML, /Rival/);
  assert.match(hud.resultFieldRows.innerHTML, /03:10\.00/);
  assert.match(hud.resultFieldRows.innerHTML, /01:03\.00/);
  assert.equal(hud.btnRetry.classList.contains("hidden"), true);
});

test("career results hide online-only lap and field sections", () => {
  const hud = fixture();
  hud.showResults({
    position: 1,
    name: "DOCKSIDE SPRINT",
    time: 65,
    payout: 1000,
    best: 62,
    canRetry: true,
  });
  assert.equal(hud.resultLapRow.classList.contains("hidden"), true);
  assert.equal(hud.resultField.classList.contains("hidden"), true);
  assert.equal(hud.resultFieldRows.innerHTML, "");
  assert.equal(hud.btnRetry.classList.contains("hidden"), false);
});

test("official field markup escapes server-provided driver names", () => {
  const hud = fixture();
  hud.showResults({
    ...data,
    fieldResults: [
      { ...data.fieldResults[0], username: "<img src=x onerror=alert(1)>" },
    ],
  });
  assert.doesNotMatch(hud.resultFieldRows.innerHTML, /<img/);
  assert.match(hud.resultFieldRows.innerHTML, /&lt;img/);
});
