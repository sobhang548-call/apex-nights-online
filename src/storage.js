// Career storage: owns version-tolerant local saves, account-scoped keys, and
// migrations; cloud synchronization calls this module but does not replace it.
import {
  SAVE_KEY,
  START_MONEY,
  CAR_BY_ID,
  RACES,
  GARAGE,
  emptyUpgrades,
  emptyCosmetics,
} from "./data.js";

import { defaultControls, normalizeControls } from "./input.js";
import { nextSaveTimestamp } from "./save-contract.js";

const LEGACY_CLAIM_KEY = "apex-nights-save-claimed-v1";
let activeSaveKey = SAVE_KEY;
let saveListener = null;

export function defaultSettings() {
  return {
    quality: "medium",
    volume: 70,
    music: 65,
    engine: 80,
    effects: 85,
    weather: 70,
    renderScale: 100,
    trafficDensity: 100,
    shadowQuality: "auto",
    lightingQuality: "standard",
    effectsQuality: "standard",
    antiAliasing: "auto",
    controls: defaultControls(),
  };
}

function normalizePercentage(value, fallback, min = 0, max = 100) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.round(value)))
    : fallback;
}

// The renderer keeps its battle-tested low/medium/ultra preset keys. These
// aliases let the settings UI use clear player-facing mode names while old
// saves and manually edited saves remain compatible.
export function normalizeQuality(value) {
  const aliases = { performance: "low", balanced: "medium", quality: "ultra" };
  const normalized = aliases[value] || value;
  return ["low", "medium", "high", "ultra"].includes(normalized)
    ? normalized
    : "medium";
}

export function newSave() {
  const createdAt = Date.now();
  return {
    v: 1,
    money: START_MONEY,
    owned: {
      sp320: {
        upgrades: emptyUpgrades(),
        cosmetics: emptyCosmetics("#2f6fa8"),
        invested: 0,
        fuel: 100,
        damage: 0,
      },
    },
    active: "sp320",
    completed: [],
    best: {},
    wins: 0,
    races: 0,
    visitedGarage: false,
    timeOfDay: 18.35,
    position: { x: GARAGE.spawn.x, z: GARAGE.spawn.z, yaw: GARAGE.spawn.yaw },
    settings: defaultSettings(),
    trapBest: {},
    driftBest: {},
    speedRecord: 0,
    parkourBest: 0,
    jumpBest: 0,
    createdAt,
    updatedAt: createdAt,
  };
}

export function preparePlayerSave(playerId) {
  if (typeof playerId !== "string" || !playerId) return;
  const scopedKey = `${SAVE_KEY}:${playerId}`;
  try {
    const scoped = localStorage.getItem(scopedKey);
    if (localStorage.getItem(LEGACY_CLAIM_KEY) !== null) return;
    const legacy = localStorage.getItem(SAVE_KEY);
    if (legacy === null) return;
    const copied = scoped === null;
    if (copied) localStorage.setItem(scopedKey, legacy);
    try {
      localStorage.setItem(LEGACY_CLAIM_KEY, playerId);
    } catch (error) {
      if (copied) {
        try {
          localStorage.removeItem(scopedKey);
        } catch {
          /* preserve the original claim error */
        }
      }
      throw error;
    }
  } catch {
    /* local cache is optional */
  }
}

export function setSavePlayer(playerId) {
  activeSaveKey =
    typeof playerId === "string" && playerId
      ? `${SAVE_KEY}:${playerId}`
      : SAVE_KEY;
}

export function onSaveWritten(handler) {
  saveListener = handler;
}

export function loadSave() {
  try {
    const raw = localStorage.getItem(activeSaveKey);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object") return null;
    const base = newSave();
    const save = { ...base, ...data };
    if (!Number.isSafeInteger(save.updatedAt) || save.updatedAt < 0)
      save.updatedAt = save.createdAt;
    save.settings = { ...base.settings, ...(data.settings || {}) };
    save.settings.controls = normalizeControls(save.settings.controls);
    save.settings.quality = normalizeQuality(save.settings.quality);
    save.settings.volume = normalizePercentage(
      save.settings.volume,
      base.settings.volume,
    );
    for (const name of ["music", "engine", "effects", "weather"]) {
      save.settings[name] = normalizePercentage(
        save.settings[name],
        base.settings[name],
      );
    }
    save.settings.renderScale = normalizePercentage(
      save.settings.renderScale,
      base.settings.renderScale,
      70,
      125,
    );
    save.settings.trafficDensity = normalizePercentage(
      save.settings.trafficDensity,
      base.settings.trafficDensity,
      50,
      130,
    );
    if (!["auto", "low", "high"].includes(save.settings.shadowQuality))
      save.settings.shadowQuality = base.settings.shadowQuality;
    if (!["low", "standard", "high"].includes(save.settings.lightingQuality))
      save.settings.lightingQuality = base.settings.lightingQuality;
    if (!["standard", "low", "high"].includes(save.settings.effectsQuality))
      save.settings.effectsQuality = base.settings.effectsQuality;
    if (!["auto", "off", "high"].includes(save.settings.antiAliasing))
      save.settings.antiAliasing = base.settings.antiAliasing;
    save.owned = save.owned || base.owned;
    for (const id of Object.keys(save.owned)) {
      const car = CAR_BY_ID[id];
      if (!car) {
        delete save.owned[id];
        continue;
      }
      const state = save.owned[id];
      state.upgrades = { ...emptyUpgrades(), ...(state.upgrades || {}) };
      state.cosmetics = {
        ...emptyCosmetics(car.color),
        ...(state.cosmetics || {}),
      };
      state.invested = state.invested || 0;
      state.fuel = isFinite(state.fuel) ? state.fuel : 100;
      state.damage = isFinite(state.damage)
        ? Math.max(0, Math.min(100, state.damage))
        : 0;
    }
    delete save.settings.timeSpeed;
    if (!save.owned[save.active]) {
      save.active = Object.keys(save.owned)[0] || "sp320";
      if (!save.owned[save.active]) {
        save.owned.sp320 = {
          upgrades: emptyUpgrades(),
          cosmetics: emptyCosmetics(CAR_BY_ID.sp320.color),
          invested: 0,
        };
        save.active = "sp320";
      }
    }
    if (typeof save.money !== "number" || !isFinite(save.money))
      save.money = START_MONEY;
    if (!Array.isArray(save.completed)) save.completed = [];
    // Older builds recorded first-place race results in raceWins but did not
    // always add the event to completed. Reconcile those valid IDs on load so
    // the next career marker cannot remain locked after a real win.
    const knownRaceIds = new Set(RACES.map((race) => race.id));
    const completed = new Set(
      save.completed.filter((id) => knownRaceIds.has(id)),
    );
    for (const [id, won] of Object.entries(save.raceWins || {})) {
      if (won === true && knownRaceIds.has(id)) completed.add(id);
    }
    save.completed = [...completed];
    save.trapBest = save.trapBest || {};
    save.driftBest = save.driftBest || {};
    if (!isFinite(save.speedRecord)) save.speedRecord = 0;
    if (!isFinite(save.parkourBest)) save.parkourBest = 0;
    if (!isFinite(save.jumpBest)) save.jumpBest = 0;
    return save;
  } catch (err) {
    console.warn("Save load failed", err);
    return null;
  }
}

export function hasSave() {
  try {
    return !!localStorage.getItem(activeSaveKey);
  } catch {
    return false;
  }
}

export function writeSave(save, { touch = true } = {}) {
  let stored = false;
  try {
    if (touch) nextSaveTimestamp(save);
    localStorage.setItem(activeSaveKey, JSON.stringify(save));
    stored = true;
  } catch (err) {
    console.warn("Save write failed", err);
  }
  if (touch || !stored) saveListener?.(save, touch, stored);
  return stored;
}

export function clearSave() {
  try {
    localStorage.removeItem(activeSaveKey);
  } catch {
    /* ignore */
  }
}

export function ensureCarState(save, carId) {
  if (!save.owned[carId]) {
    const car = CAR_BY_ID[carId];
    save.owned[carId] = {
      upgrades: emptyUpgrades(),
      cosmetics: emptyCosmetics(car ? car.color : "#e9ebe7"),
      invested: 0,
      fuel: 100,
      damage: 0,
    };
  }
  return save.owned[carId];
}
