import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
const { SkySystem } = await import("../src/world/sky.js");
const { World } = await import("../src/world/city.js");
const { createTowerDoorController } = await import(
  "../src/world/apex-tower.js"
);

function normalizeCode(text) {
  return text.replace(/["']/g, "'").replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/,\s*([)\]])/g, "$1").replace(/,(\s*})/g, "$1");
}

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const readCode = (path) => read(path).then(normalizeCode);

test("integrated ultra keeps a larger traffic budget than high", async () => {
  const main = await readCode("src/main.js");
  assert.match(main, /q === 'ultra'\s*\?\s*leanGpu\s*\?\s*softwareGL\s*\?\s*8\s*:\s*38\s*:\s*52/);
  assert.match(main, /softwareGL\s*\?\s*16\s*:\s*null/);
});

test("software renderers use a bounded boot target and recover from context loss", async () => {
  const main = await readCode("src/main.js");
  assert.match(main, /const MAX_PIXELS = softwareGL \? 1600 \* 900 : 3840 \* 2160/);
  assert.match(main, /webglcontextlost/);
  assert.match(main, /GRAPHICS CONTEXT LOST — reload to retry/);
});

test("performance mode keeps controlled sharpening on upscaled frames", async () => {
  const main = await read("src/main.js");
  assert.match(
    main,
    /if \(amount > 0\.0\) \{\s*vec2 r = 1\.5 \/ resolution;\s*vec3 blur = \([\s\S]*?texture2D\(tDiffuse, vUv \+ vec2\(r\.x, 0\.0\)\)\.rgb[\s\S]*?texture2D\(tDiffuse, vUv - vec2\(r\.x, 0\.0\)\)\.rgb[\s\S]*?\) \* 0\.25;/,
  );
  assert.match(main, /sharpenBase\s*=\s*\(effQuality\(\) === "ultra" \? 1\.02 : 0\.9\) \* effectsFactor\(\)/);
});

test("graphics controls reapply only the setting that changed", async () => {
  const [main, settings] = await Promise.all([
    readCode("src/main.js"),
    readCode("src/ui/settings.js"),
  ]);
  assert.match(
    settings,
    /this\.applyAdvanced\(this\.game\.save\.settings, 'renderScale'\)/,
  );
  assert.doesNotMatch(settings, /trafficDensityRange|applyAdvanced\(this\.game\.save\.settings, 'traffic'/);
  assert.match(
    settings,
    /this\.applyAdvanced\(this\.game\.save\.settings, 'shadow'\)/,
  );
  assert.match(
    settings,
    /this\.applyAdvanced\(this\.game\.save\.settings, 'effects'\)/,
  );
  assert.match(
    main,
    /function applyAdvanced\(settings = save\.settings, section = 'all'\)/,
  );
  assert.match(main, /if \(section === 'all' \|\| section === 'traffic'\)/);
  assert.match(main, /if \(section === 'all' \|\| section === 'shadow'\)/);
  assert.match(
    main,
    /if \(section === 'all' \|\| section === 'effects'\) applyPostLook\(\);/,
  );
  assert.match(
    main,
    /if \(section === 'all' \|\| section === 'renderScale'\) applyRes\(\);/,
  );
});

test("quality reset applies defaults through the effective-quality callback", async () => {
  const settings = (await read("src/ui/settings.js")).replace(/["']/g, "'");
  const reset = settings.slice(settings.indexOf("$('settingsResetQuality'"), settings.indexOf("$('settingsResetQuality'") + 900);
  assert.equal((reset.match(/this\.applyQuality\(/g) || []).length, 1);
  assert.match(
    reset,
    /this\.applyQuality\(this\.game\.save\.settings\.quality\)/,
  );
  assert.doesNotMatch(reset, /this\.applyAdvanced\(/);
});

test("adaptive relief shrinks the post buffer at any speed and resizes the canvas only when stopped", async () => {
  const main = await readCode("src/main.js");
  assert.match(
    main,
    /if \(bufferTarget !== bufferPixelRatio \|\| adaptiveQuality\.level !== postLevel\) \{\s*if \(!driving\) \{\s*if \(bufferTarget !== canvasPixelRatio\) \{\s*applyRes\(\);\s*\} else \{\s*applyBuffer\(bufferTarget\);\s*postLevel = adaptiveQuality\.level;\s*\}\s*\}\s*\}/,
  );
  assert.match(
    main,
    /function applyBuffer\(ratio = pixelRatio\(\)\) \{\s*if \(ratio !== bufferPixelRatio\) \{\s*const w = window\.innerWidth;\s*const h = window\.innerHeight;\s*composer\.setPixelRatio\(ratio\);\s*composer\.setSize\(w, h\);\s*bufferPixelRatio = ratio;\s*\}\s*applyPostLook\(\);\s*\}/,
  );
  assert.doesNotMatch(main, /postApplyPending/);
});

test("moving street props force a fresh shadow even when the shadow focus is stationary", async () => {
  const main = await readCode("src/main.js");
  assert.match(
    main,
    /splitDriving \|\| sky\.shadowFocusMoved !== false \|\| physics\.hasMovingProps/,
  );
});

test("timetable boards repaint only while the driver is close enough to read them", async () => {
  const world = Object.create(World.prototype);
  let draws = 0;
  world._drawDepartureBoard = () => {
    draws++;
  };
  world.departureBoard = { x: -568, z: -575, key: "", tex: {} };
  const rows = [{ bay: 1, route: "42", dest: "NORTHGATE", due: 10, status: "BOARDING" }];
  world._focusX = -880;
  world._focusZ = -900; // the ring road, a few hundred metres away
  world.setDepartureBoard(rows, 30);
  assert.equal(draws, 0);
  assert.equal(world.departureBoard.key, "");
  world._focusX = -560;
  world._focusZ = -570; // standing at the hall face
  world.setDepartureBoard(rows, 30);
  assert.equal(draws, 1);
  // The paint is deferred onto the GPU for the next frame.
  assert.equal(world.departureBoard.pendingUpload, true);
  world._flushBoardUploads();
  assert.equal(world.departureBoard.tex.needsUpdate, true);
  assert.equal(world.departureBoard.pendingUpload, false);
  world.setDepartureBoard([{ ...rows[0], due: 9 }], 29);
  assert.equal(draws, 2);
  // Out of range again: nothing is painted until the car comes back.
  world._focusX = -880;
  world._focusZ = -900;
  world.setDepartureBoard([{ ...rows[0], due: 8 }], 28);
  assert.equal(draws, 2);
});

test("the departures board paints its fixed half once and only the live window each tick", async () => {
  const world = Object.create(World.prototype);
  const ctx = {
    fillStyle: "",
    font: "",
    textAlign: "",
    textBaseline: "",
    setTransform() {},
    fillRect() {},
    clearRect() {},
    fillText() {},
  };
  const b = {
    ctx,
    baseTex: { needsUpdate: false },
    liveCtx: ctx,
    liveCanvas: { width: 519, height: 510 },
    live: { x: 660, y: 10 },
    baseKey: "",
    key: "",
  };
  const rows = [
    { bay: 1, route: "42", dest: "NORTHGATE", due: 10, status: "BOARDING" },
    { bay: 2, route: "15", dest: "OLD TOWN", due: 900, status: "ON TIME" },
  ];
  world._drawDepartureBase(b, rows);
  assert.equal(b.baseTex.needsUpdate, true);
  b.baseTex.needsUpdate = false;
  world._drawDepartureBase(b, rows);
  assert.equal(b.baseTex.needsUpdate, false, "fixed half is not repainted");
  const before = b.baseKey;
  world._drawDepartureBase(b, [{ ...rows[0], dest: "COASTLINE" }, rows[1]]);
  assert.notEqual(b.baseKey, before, "a new destination repaints it");
});

test("timetable board canvases stay small enough to upload in one frame", async () => {
  const city = await readCode("src/world/city.js");
  assert.match(city, /createCanvas\(1536, 576\)/);
  assert.match(city, /createCanvas\(1536, 768\)/);
  assert.match(city, /ctx\.setTransform\(1\.5, 0, 0, 1\.5, 0, 0\)/);
  assert.match(city, /b\.pendingUpload = true;/);
  assert.match(city, /this\._flushBoardUploads\(\);/);
});

test("flight boards skip the tick while their airport is far away", async () => {
  const city = await readCode("src/world/city.js");
  assert.match(city, /if \(!this\._boardReadable\(f\.x, f\.z\)\) return;/);
  assert.match(city, /if \(!this\._boardReadable\(b\.x, b\.z\)\) return;/);
  assert.match(city, /this\._focusX = focus\.x;/);
});

test("flight-board texture uploads are staggered instead of batched on a one-second tick", async () => {
  const city = await readCode("src/world/city.js");
  assert.match(city, /this\._boardCursor = 0/);
  assert.match(city, /const start = this\._boardCursor % count/);
  assert.match(city, /this\._boardCursor = start \+ 1/);
  assert.doesNotMatch(
    city,
    /for \(const f of this\.flightFields\) \{\s*const b = f\.board/,
  );
});

test("split screen restores the career car transmission instead of deriving it from isPlayer", async () => {
  const source = await read("src/game/localMulti.js");
  assert.match(source, /this\.prevManual = g\.player\.manual/);
  assert.match(source, /prev\.manual = this\.prevManual/);
  assert.doesNotMatch(
    source,
    /prev\.manual = prev\.isPlayer|g\.player\.manual = g\.player\.isPlayer/,
  );
});

function shadowFixture(quality = "medium", lean = false) {
  const material = { needsUpdate: false };
  const scene = {
    traverse(fn) {
      fn({ material });
    },
  };
  const key = new THREE.DirectionalLight();
  const sky = Object.create(SkySystem.prototype);
  Object.assign(sky, {
    quality,
    lean,
    key,
    scene,
    shadowDetail: "auto",
    shadowRelief: 0,
  });
  return { sky, key, material };
}

test("shadow detail changes map resolution without rebuilding materials or reallocating unchanged state", () => {
  const { sky, key, material } = shadowFixture();
  sky.setShadowDetail("low");
  const low = key.shadow.mapSize.x;
  sky.setShadowDetail("auto");
  const auto = key.shadow.mapSize.x;
  sky.setShadowDetail("high");
  const high = key.shadow.mapSize.x;
  assert.ok(low < auto && auto < high);
  assert.equal(material.needsUpdate, false);

  let disposals = 0;
  const map = {
    dispose() {
      disposals++;
    },
  };
  key.shadow.map = map;
  sky.setShadowRelief(0);
  sky.setShadowDetail("high");
  assert.equal(disposals, 0);
  assert.equal(key.shadow.map, map);
});

test("adaptive relief lowers shadow cost and restores detail without reducing the auto default", () => {
  const { sky, key } = shadowFixture();
  sky.setQuality("medium", "auto");
  assert.equal(key.shadow.mapSize.x, 1280);
  sky.setShadowDetail("high");
  const high = key.shadow.mapSize.x;
  sky.setShadowRelief(4);
  assert.ok(key.shadow.mapSize.x < high);
  sky.setShadowRelief(0);
  assert.equal(key.shadow.mapSize.x, high);

  const lean = shadowFixture("ultra", true).sky;
  assert.equal(lean.lean, true);
  assert.equal(lean.quality, "ultra");
  lean.setQuality("ultra", "auto");
  assert.equal(lean.key.shadow.mapSize.x, 1280);
});

test("sky dome draws after the opaque city so hidden cloud fragments are rejected", async () => {
  const sky = await read("src/world/sky.js");
  assert.match(sky, /this\.skyMesh\.renderOrder = 1000;/);
  assert.match(sky, /depthWrite: false/);
});

test("saved shadow detail is applied at boot and before quality or adaptive resolution work", async () => {
  const main = await readCode("src/main.js");
  assert.match(
    main,
    /const sky = new SkySystem\([^\n]+\);\s*sky\.setShadowDetail\(save\.settings\.shadowQuality \|\| 'auto'\);/,
  );
  assert.match(
    main,
    /sky\.setQuality\(q, save\.settings\.shadowQuality \|\| 'auto'\);/,
  );
  assert.match(
    main,
    /if \(section === 'all' \|\| section === 'shadow'\) \{\s*sky\.setShadowDetail\(save\.settings\.shadowQuality \|\| 'auto'\);/,
  );
  assert.match(
    main,
    /if \(reliefApplyPending\) \{\s*reliefApplyPending = false;\s*sky\.setShadowRelief\(adaptiveQuality\.profile\.shadowRelief\);\s*world\.performanceRelief = adaptiveQuality\.profile\.shadowRelief;\s*traffic\.setCount\(drivingTrafficTarget\(effQuality\(\), speedKmh\)\);\s*renderer\.shadowMap\.needsUpdate = true;\s*\}/,
  );
  assert.match(
    main,
    /adaptiveQuality\.reset\(\);\s*sky\.setShadowRelief\(0\);\s*world\.performanceRelief = 0;/,
  );
});

test("settled Apex Tower doors do not rewrite transforms or upload instance buffers", () => {
  const controller = createTowerDoorController();
  const instances = () => ({
    writes: 0,
    setMatrixAt() {
      this.writes++;
    },
    setColorAt() {
      this.writes++;
    },
    instanceMatrix: { needsUpdate: false },
    instanceColor: { needsUpdate: false },
  });
  const mechanisms = {
    rotation: new THREE.Euler(),
    quaternion: new THREE.Quaternion(),
    position: new THREE.Vector3(),
    scale: new THREE.Vector3(),
    matrix: new THREE.Matrix4(),
    color: new THREE.Color(),
    rollers: instances(),
    rods: instances(),
    lamps: instances(),
  };
  const world = Object.create(World.prototype);
  world.apexTower = controller;
  world.apexTowerMechanisms = mechanisms;
  world.addCollider = () => {};
  world.removeCollider = () => {};
  world.apexTowerDoors = controller.doors.map((state) => ({
    panel: new THREE.Object3D(),
    strutAnchorY: 6,
    statusColor: null,
    colliderActive: state.blocking,
    collider: {},
  }));

  world._updateTowerDoors(0);
  const rollers = mechanisms.rollers.writes;
  const rods = mechanisms.rods.writes;
  const lamps = mechanisms.lamps.writes;
  mechanisms.rollers.instanceMatrix.needsUpdate = false;
  mechanisms.rods.instanceMatrix.needsUpdate = false;
  mechanisms.lamps.instanceMatrix.needsUpdate = false;

  world._updateTowerDoors(1 / 60);
  assert.equal(mechanisms.rollers.writes, rollers);
  assert.equal(mechanisms.rods.writes, rods);
  assert.equal(mechanisms.lamps.writes, lamps);
  assert.equal(mechanisms.rollers.instanceMatrix.needsUpdate, false);
  assert.equal(mechanisms.rods.instanceMatrix.needsUpdate, false);
  assert.equal(mechanisms.lamps.instanceMatrix.needsUpdate, false);

  controller.setEntryOpen(false);
  world._updateTowerDoors(0.75);
  assert.equal(world.apexTowerDoors[0].panel.position.y, 0);
  world.setTowerEntryOpen(true, true);
  assert.equal(world.apexTowerDoors[0].panel.position.y, 5.6);
});

test("simulation-only world updates keep airfield gate colliders on the fixed clock", () => {
  const world = Object.create(World.prototype);
  world.apexTower = createTowerDoorController();
  world._towerDoorsReady = true;
  const added = [];
  const removed = [];
  world.addCollider = (collider) => added.push(collider);
  world.removeCollider = (collider) => removed.push(collider);
  const collider = {};
  world.airfieldGates = [
    {
      holdOpen: 0,
      open: false,
      openAmt: 1,
      blocking: false,
      busOnly: false,
      leafClosed: 0,
      leafTravel: 8,
      leafA: { position: { z: 0 } },
      leafB: { position: { z: 0 } },
      collider,
    },
  ];

  world.updateSimulation(0.75);

  assert.equal(world.airfieldGates[0].openAmt, 0);
  assert.equal(world.airfieldGates[0].blocking, true);
  assert.equal(world.airfieldGates[0].leafA.position.z, 0);
  assert.deepEqual(added, [collider]);
  assert.deepEqual(removed, []);
});

function fixtureAt(x, base) {
  const light = new THREE.PointLight(0xffc27a, 0, 70, 1.8);
  light.position.set(x, 8, 0);
  return { light, base };
}

function glowFixture() {
  const world = Object.create(World.prototype);
  world.quality = "medium";
  world.performanceRelief = 0;
  world.glowLights = [
    new THREE.PointLight(0xffd9a0, 0, 80, 1.7),
    new THREE.PointLight(0xffd9a0, 0, 80, 1.7),
  ];
  world.landmarkLights = [
    fixtureAt(0, 20),
    fixtureAt(10, 30),
    fixtureAt(1000, 40),
  ];
  return world;
}

test("landmark glow reselection is throttled while pooled light identities stay fixed", () => {
  const world = glowFixture();
  const focus = { x: 0, z: 0 };
  const pool = world.glowLights;
  world._fillGlowPool(1, focus, 1 / 60);
  const near = world._glowNear;
  assert.equal(pool[0].position.x, 0);

  world.landmarkLights = [
    fixtureAt(1000, 20),
    fixtureAt(1000, 30),
    fixtureAt(5, 40),
  ];
  world._fillGlowPool(1, focus, 0.05);
  assert.equal(pool[0].position.x, 0);
  world._fillGlowPool(1, focus, 0.06);
  assert.ok(pool[0].position.x > 0 && pool[0].position.x < 5);
  for (let i = 0; i < 30; i++) world._fillGlowPool(1, focus, 0.05);
  assert.ok(Math.abs(pool[0].position.x - 5) < 0.001);
  assert.equal(world.glowLights, pool);
  assert.equal(world._glowNear, near);
});

test("the boot warm-up parks landmark lights before compiling programs", async () => {
  const world = glowFixture();
  const pool = world.glowLights;
  const poolPos = pool.map((l) => l.position.clone());
  assert.equal(world.landmarkLights.every((e) => e.light.visible), true);
  world.primeLightState(0.8, { x: 0, z: 0 });
  assert.equal(world.landmarkLights.every((e) => !e.light.visible), true);
  assert.equal(world.glowLights, pool);
  assert.equal(pool.every((l) => l.visible), true);
  for (let i = 0; i < pool.length; i++)
    assert.equal(pool[i].position.equals(poolPos[i]), true);
  // A following frame keeps the same visible light count.
  world._fillGlowPool(0.8, { x: 0, z: 0 }, 0.05);
  assert.equal(world.landmarkLights.every((e) => !e.light.visible), true);
  assert.equal(pool.every((l) => l.visible), true);

  const main = await readCode("src/main.js");
  const prime = main.indexOf("primeLightState(");
  const warm = main.indexOf("renderer.compileAsync(scene, camera)");
  assert.ok(prime > 0 && warm > 0);
  assert.ok(prime < warm, "light state must settle before warm-up compiles");
});

test("the boot warm-up draws an unculled frame and restores frustum culling", async () => {
  const main = await readCode("src/main.js");
  const flag = main.indexOf("o.frustumCulled = false");
  const warm = main.indexOf("composer.render()", main.indexOf("compileAsync(scene, camera)"));
  const restore = main.indexOf("o.frustumCulled = true", flag);
  assert.ok(flag > 0 && warm > 0 && restore > 0);
  assert.ok(flag < warm && warm < restore, "culling off only around the warm draw");
});

test("pooled landmark intensity eases toward its selected target", () => {
  const world = glowFixture();
  const focus = { x: 0, z: 0 };
  world._fillGlowPool(1, focus, 0.05);
  const first = world.glowLights[0].intensity;
  assert.ok(first > 0 && first < 20);
  world._fillGlowPool(1, focus, 0.05);
  const second = world.glowLights[0].intensity;
  assert.ok(second > first && second < 20);
});

test("low quality and adaptive relief slow landmark scans before render scale changes", () => {
  for (const fixture of [
    { quality: "low", relief: 0, extra: 0.1 },
    { quality: "medium", relief: 4, extra: 0.21 },
  ]) {
    const world = glowFixture();
    world.quality = fixture.quality;
    world.performanceRelief = fixture.relief;
    const focus = { x: 0, z: 0 };
    world._fillGlowPool(1, focus, 1 / 60);
    world.landmarkLights = [
      fixtureAt(1000, 20),
      fixtureAt(1000, 30),
      fixtureAt(5, 40),
    ];
    world._fillGlowPool(1, focus, 0.11);
    assert.equal(world.glowLights[0].position.x, 0);
    world._fillGlowPool(1, focus, fixture.extra);
    assert.ok(
      world.glowLights[0].position.x > 0 && world.glowLights[0].position.x < 5,
    );
    for (let i = 0; i < 20; i++) world._fillGlowPool(1, focus, 0.05);
    assert.ok(Math.abs(world.glowLights[0].position.x - 5) < 0.001);
  }
});

test("world presentation uses accumulated frame time without accelerating collider simulation", async () => {
  const city = await read("src/world/city.js");
  assert.match(city, /update\(dt, focus, sky, visualDt = dt\) \{/);
  assert.match(city, /this\.updateSimulation\(dt\);/);
  assert.match(city, /this\._time \+= visualDt;/);
  assert.match(city, /this\._fillGlowPool\(night, focus, visualDt\)/);
});
