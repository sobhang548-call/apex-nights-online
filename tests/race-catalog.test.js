import test from "node:test";
import assert from "node:assert/strict";
import * as browserProtocol from "../src/online-protocol.js";
import { RACES as GAME_RACES } from "../src/data.js";

const RACES = GAME_RACES.map(({ id, name, laps, gates, requires }) => ({
  id,
  name,
  laps,
  gateCount: gates.length,
  requires,
}));
const RACE_BY_ID = Object.create(null);
for (const race of RACES) RACE_BY_ID[race.id] = race;
const isRaceId = (id) =>
  typeof id === "string" && Object.hasOwn(RACE_BY_ID, id);
const getRace = (id) => (isRaceId(id) ? RACE_BY_ID[id] : null);

const EXPECTED = [
  {
    id: "dockside",
    name: "DOCKSIDE SPRINT",
    laps: 1,
    gateCount: 6,
    requires: null,
  },
  {
    id: "sunset",
    name: "SUNSET STRIP",
    laps: 1,
    gateCount: 5,
    requires: "dockside",
  },
  {
    id: "downtown",
    name: "DOWNTOWN DASH",
    laps: 2,
    gateCount: 4,
    requires: "dockside",
  },
  {
    id: "neon",
    name: "NEON MILE",
    laps: 1,
    gateCount: 5,
    requires: "downtown",
  },
  { id: "harbor", name: "HARBOR GP", laps: 2, gateCount: 4, requires: "neon" },
  {
    id: "industrial",
    name: "INDUSTRIAL LOOP",
    laps: 2,
    gateCount: 4,
    requires: "neon",
  },
  {
    id: "coast",
    name: "COAST RUN",
    laps: 1,
    gateCount: 5,
    requires: "industrial",
  },
  {
    id: "zenith",
    name: "ZENITH RUN",
    laps: 1,
    gateCount: 4,
    requires: "coast",
  },
  {
    id: "midtown",
    name: "MIDTOWN MAYHEM",
    laps: 3,
    gateCount: 4,
    requires: "coast",
  },
  {
    id: "ring",
    name: "RING OF FIRE",
    laps: 1,
    gateCount: 5,
    requires: "midtown",
  },
  {
    id: "king",
    name: "KING OF THE CITY",
    laps: 2,
    gateCount: 7,
    requires: "ring",
  },
  {
    id: "legend",
    name: "CITY LEGEND",
    laps: 2,
    gateCount: 4,
    requires: "king",
  },
];

test("server race catalog contains the exact twelve public race records", () => {
  assert.deepEqual(RACES, EXPECTED);
});

test("catalog lookups authorize only known race IDs and return fixed metadata", () => {
  for (const race of EXPECTED) {
    assert.equal(isRaceId(race.id), true);
    assert.deepEqual(getRace(race.id), race);
    assert.deepEqual(RACE_BY_ID[race.id], race);
  }
  for (const id of ["", "DOCKSIDE", "not-a-race", "__proto__", "constructor"]) {
    assert.equal(isRaceId(id), false);
    assert.equal(getRace(id), null);
    assert.equal(RACE_BY_ID[id], undefined);
  }
});

test("server race IDs, names, laps and gate counts stay in parity with game data", () => {
  const gameMetadata = GAME_RACES.map(
    ({ id, name, laps, gates, requires }) => ({
      id,
      name,
      laps,
      gateCount: gates.length,
      requires,
    }),
  );
  assert.deepEqual(RACES, gameMetadata);
});

test("browser race ID and lap pairs stay in parity with server and game catalogues", () => {
  const expected = EXPECTED.map(({ id, laps }) => ({ id, laps }));
  assert.deepEqual(browserProtocol.RACE_LAPS, expected);
  assert.deepEqual(
    browserProtocol.RACE_LAPS,
    RACES.map(({ id, laps }) => ({ id, laps })),
  );
  assert.deepEqual(
    browserProtocol.RACE_LAPS,
    GAME_RACES.map(({ id, laps }) => ({ id, laps })),
  );
});

test("browser race catalogue is read-only", () => {
  assert.equal(Object.isFrozen(browserProtocol.RACE_LAPS), true);
  assert.equal(
    browserProtocol.RACE_LAPS.every((race) => Object.isFrozen(race)),
    true,
  );
  assert.throws(
    () => browserProtocol.RACE_LAPS.push({ id: "extra", laps: 1 }),
    TypeError,
  );
  assert.throws(() => {
    browserProtocol.RACE_LAPS[0].laps = 9;
  }, TypeError);
});
