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
const THREE = await import("three");
const { PhysicsWorld } = await import("../src/physics.js");

function fixture() {
  const scene = new THREE.Scene();
  const world = new PhysicsWorld(scene, {
    collideCircle(position) {
      return null;
    },
    props: [
      { type: "cone", x: 0, z: 0 },
      { type: "cone", x: 3, z: 0 },
      { type: "barrel", x: 6, z: 0 },
    ],
  });
  const player = {
    pos: new THREE.Vector3(0, 0, 0),
    vLong: 0,
    vLat: 0,
    isPlayer: true,
  };
  return { world, player };
}

test("sleeping street props do not rewrite matrices or upload instance buffers", () => {
  const { world, player } = fixture();
  const calls = { cone: 0, barrel: 0 };
  let matrixWrites = 0;
  for (const body of world.bodies) {
    body.writeMatrix = () => {
      matrixWrites++;
    };
    const mesh = world.meshes[body.type].mesh;
    const setMatrixAt = mesh.setMatrixAt.bind(mesh);
    mesh.setMatrixAt = (...args) => {
      calls[body.type]++;
      setMatrixAt(...args);
    };
  }
  const versions = Object.fromEntries(
    Object.entries(world.meshes).map(([key, slot]) => [
      key,
      slot.mesh.instanceMatrix.version,
    ]),
  );

  world.update(1 / 60, player);

  assert.equal(matrixWrites, 0);
  assert.deepEqual(calls, { cone: 0, barrel: 0 });
  for (const key of Object.keys(versions)) {
    assert.equal(world.meshes[key].mesh.instanceMatrix.version, versions[key]);
  }
});

test("moving props remain visible to the shadow freshness check", () => {
  const { world, player } = fixture();
  assert.equal(world.hasMovingProps, false);
  world.bodies[0].sleeping = false;
  world.update(1 / 60, player);
  assert.equal(world.hasMovingProps, true);
});

test("only instance types containing awake props are uploaded", () => {
  const { world, player } = fixture();
  const body = world.bodies[0];
  body.sleeping = false;
  body.pos.x = 1;
  let matrixWrites = 0;
  for (const prop of world.bodies)
    prop.writeMatrix = () => {
      matrixWrites++;
    };
  const coneVersion = world.meshes.cone.mesh.instanceMatrix.version;
  const barrelVersion = world.meshes.barrel.mesh.instanceMatrix.version;

  world.update(1 / 60, player);

  assert.equal(matrixWrites, 1);
  assert.equal(world.meshes.cone.mesh.instanceMatrix.version, coneVersion + 1);
  assert.equal(world.meshes.barrel.mesh.instanceMatrix.version, barrelVersion);
});
