import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

const threeUrl = new URL("../vendor/three.module.min.js", import.meta.url).href;
const geometryUtilsUrl = new URL(
  "../vendor/addons/utils/BufferGeometryUtils.js",
  import.meta.url,
).href;
register(
  `data:text/javascript,${encodeURIComponent(`
  export async function resolve(specifier, context, nextResolve) {
    if (specifier === 'three') return { url: ${JSON.stringify(threeUrl)}, shortCircuit: true };
    if (specifier === 'three/addons/utils/BufferGeometryUtils.js') {
      return { url: ${JSON.stringify(geometryUtilsUrl)}, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  }
`)}`,
  import.meta.url,
);

const noop = () => {};
const gradient = { addColorStop: noop };
const context2d = new Proxy(
  {
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    measureText: () => ({ width: 0 }),
  },
  {
    get(target, key) {
      return key in target ? target[key] : noop;
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    },
  },
);
globalThis.document = {
  createElement(tag) {
    if (tag !== "canvas")
      throw new Error(`Unexpected document element: ${tag}`);
    return { width: 0, height: 0, getContext: () => context2d, style: {} };
  },
};

const THREE = await import("three");
const { Vehicle } = await import("../src/car/vehicle.js");
const { CAR_BY_ID } = await import("../src/data.js");

function car(options = {}) {
  return new Vehicle(
    new THREE.Scene(),
    CAR_BY_ID.sp320,
    {},
    {},
    {
      isPlayer: true,
      simple: true,
      manual: true,
      ...options,
    },
  );
}

function drive(vehicle, seconds, ctrl) {
  const frames = Math.round(seconds * 60);
  for (let i = 0; i < frames; i++) {
    const shiftUp =
      ctrl.throttle > 0 &&
      vehicle.rpm >= vehicle.redline - 150 &&
      vehicle.gear < vehicle.gearCount;
    vehicle.update(1 / 60, shiftUp ? { ...ctrl, shiftUp: true } : ctrl);
  }
}

const fullThrottle = {
  throttle: 1,
  brake: 0,
  steer: 0,
  handbrake: false,
  boost: false,
};

test("the starter car reaches its published high-speed range instead of power-limiting early", () => {
  const vehicle = car();
  drive(vehicle, 6, fullThrottle);
  const launchKmh = vehicle.speedKmh;
  assert.ok(launchKmh >= 100, `6-second speed: ${launchKmh.toFixed(1)} km/h`);
  drive(vehicle, 24, fullThrottle);
  const cruiseKmh = vehicle.speedKmh;
  assert.ok(cruiseKmh >= 220, `30-second speed: ${cruiseKmh.toFixed(1)} km/h`);
  drive(vehicle, 30, fullThrottle);
  assert.ok(
    vehicle.speedKmh >= 245,
    `60-second speed: ${vehicle.speedKmh.toFixed(1)} km/h`,
  );
  assert.ok(vehicle.speedKmh <= vehicle.stats.topSpeed * 1.04);
});

test("lifting off coasts without becoming a hard brake", () => {
  const vehicle = car();
  vehicle.vLong = 50;
  const initial = vehicle.speedMs;
  drive(vehicle, 3, {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
    boost: false,
  });
  const loss = initial - vehicle.speedMs;
  assert.ok(
    loss > 0.5 && loss < 12,
    `three-second coast loss: ${loss.toFixed(2)} m/s`,
  );
});

test("normal cornering stays planted and throttle alone does not start a drift", () => {
  const vehicle = car();
  vehicle.vLong = 30;
  drive(vehicle, 1, {
    throttle: 0.7,
    brake: 0,
    steer: 0.65,
    handbrake: false,
    boost: false,
  });
  assert.ok(
    vehicle.driftBlend < 0.05,
    `drift blend: ${vehicle.driftBlend.toFixed(3)}`,
  );
  assert.ok(
    vehicle.rearGrip > 0.95,
    `rear grip: ${vehicle.rearGrip.toFixed(3)}`,
  );
  assert.ok(
    Math.abs(vehicle.slipAngle) < 0.2,
    `slip angle: ${vehicle.slipAngle.toFixed(3)}`,
  );
  assert.ok(vehicle.speedMs > 25);
});

test("a deliberate handbrake turn slides while preserving momentum", () => {
  const vehicle = car();
  vehicle.vLong = 35;
  const initial = vehicle.speedMs;
  drive(vehicle, 0.8, {
    throttle: 0.75,
    brake: 0,
    steer: 0.8,
    handbrake: true,
    boost: false,
  });
  assert.ok(
    vehicle.driftBlend > 0.5,
    `drift blend: ${vehicle.driftBlend.toFixed(3)}`,
  );
  assert.ok(
    Math.abs(vehicle.slipAngle) > 0.08,
    `slip angle: ${vehicle.slipAngle.toFixed(3)}`,
  );
  assert.ok(
    vehicle.speedMs > initial * 0.85,
    `speed retained: ${((vehicle.speedMs / initial) * 100).toFixed(1)}%`,
  );
});

test("nitrous never exceeds the car speed limiter while sliding", () => {
  const vehicle = car();
  vehicle.vLong = vehicle.topSpeedMs * 1.05;
  vehicle.vLat = vehicle.topSpeedMs * 0.5;
  vehicle.driftBlend = 0.9;
  drive(vehicle, 0.2, {
    throttle: 1,
    brake: 0,
    steer: 0.7,
    handbrake: true,
    boost: true,
  });
  assert.ok(
    vehicle.speedMs <= vehicle.topSpeedMs * 1.060001,
    `boosted drift speed: ${vehicle.speedKmh.toFixed(1)} km/h`,
  );
});

test("nitrous never exceeds the car speed limiter", () => {
  const vehicle = car();
  vehicle.vLong = vehicle.topSpeedMs * 1.05;
  drive(vehicle, 0.2, {
    throttle: 1,
    brake: 0,
    steer: 0,
    handbrake: false,
    boost: true,
  });
  assert.ok(vehicle.vLong <= vehicle.topSpeedMs * 1.060001);
});

test("an online condition lock keeps the car at 100 percent through repeated impacts", () => {
  const vehicle = car({ damageLocked: true, damage: 88 });
  assert.equal(vehicle.damage, 0);
  for (const amount of [1, 25, 100, 500])
    assert.equal(vehicle.applyDamage(amount), 0);
  drive(vehicle, 0.5, fullThrottle);
  assert.equal(vehicle.damage, 0);
  assert.equal(vehicle.damagePower, 1);
  assert.equal(vehicle.damageGrip, 1);
  assert.equal(vehicle.wrecked, false);

  const career = car({ damage: 40 });
  assert.equal(career.applyDamage(12), 12);
  assert.equal(career.damage, 52);
});
