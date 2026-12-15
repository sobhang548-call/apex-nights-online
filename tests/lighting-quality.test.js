import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

import { shadowMapConfig } from "../src/world/lighting.js";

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
const THREE = await import("three");
const { World } = await import("../src/world/city.js");

test("shadow detail moves resolution and frustum through adjacent quality tiers", () => {
  assert.deepEqual(shadowMapConfig("medium", "auto"), { size: 1280, span: 62 });
  assert.deepEqual(shadowMapConfig("medium", "low"), { size: 768, span: 46 });
  assert.deepEqual(shadowMapConfig("medium", "high"), { size: 2048, span: 96 });

  assert.deepEqual(shadowMapConfig("high", "low"), { size: 1280, span: 62 });
  assert.deepEqual(shadowMapConfig("high", "auto"), { size: 2048, span: 96 });
  assert.deepEqual(shadowMapConfig("high", "high"), { size: 4096, span: 112 });

  assert.deepEqual(shadowMapConfig("ultra", "low"), { size: 1280, span: 62 });
  assert.deepEqual(shadowMapConfig("ultra", "auto"), { size: 4096, span: 112 });
  assert.deepEqual(shadowMapConfig("ultra", "high"), { size: 4096, span: 112 });
});

test("lean ultra keeps its cheaper auto and high maps while low reduces frustum cost", () => {
  assert.deepEqual(shadowMapConfig("ultra", "auto", true), {
    size: 1792,
    span: 58,
  });
  assert.deepEqual(shadowMapConfig("ultra", "high", true), {
    size: 2048,
    span: 58,
  });
  assert.deepEqual(shadowMapConfig("ultra", "low", true), {
    size: 1024,
    span: 46,
  });
});

test("adaptive relief scales shadow resolution without changing the selected frustum", () => {
  assert.deepEqual(shadowMapConfig("medium", "auto", false, 4), {
    size: 640,
    span: 62,
  });
  assert.deepEqual(shadowMapConfig("low", "low", false, 4), {
    size: 512,
    span: 46,
  });
});

function glowFixture() {
  const world = Object.create(World.prototype);
  world.quality = "medium";
  world.performanceRelief = 0;
  world.glowLights = [new THREE.PointLight(0xff0000, 0, 10, 1)];
  const light = new THREE.PointLight(0x0000ff, 0, 90, 2.5);
  light.position.set(10, 8, 0);
  world.landmarkLights = [{ light, base: 20 }];
  world.glowLights[0].position.set(0, 0, 0);
  return world;
}

test("pooled landmark position, color, distance, and decay ease toward the selected fixture", () => {
  const world = glowFixture();
  const pooled = world.glowLights[0];
  world._fillGlowPool(1, { x: 0, z: 0 }, 0.05);

  assert.ok(pooled.position.x > 0 && pooled.position.x < 10);
  assert.ok(pooled.color.b > 0 && pooled.color.b < 1);
  assert.ok(pooled.distance > 10 && pooled.distance < 90);
  assert.ok(pooled.decay > 1 && pooled.decay < 2.5);

  for (let i = 0; i < 30; i++) world._fillGlowPool(1, { x: 0, z: 0 }, 0.05);
  assert.ok(Math.abs(pooled.position.x - 10) < 0.001);
  assert.ok(Math.abs(pooled.color.b - 1) < 0.001);
  assert.ok(Math.abs(pooled.distance - 90) < 0.001);
  assert.ok(Math.abs(pooled.decay - 2.5) < 0.001);
});
