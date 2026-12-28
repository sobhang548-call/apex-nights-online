// Ambient traffic: creates pooled city vehicles, routes them on the street graph,
// and exposes collision geometry used by free roam, races, and split screen.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { CAR_BY_ID } from "../data.js";
import {
  buildCarModel,
  disposeCarModel,
  contactShadowTexture,
  fleetTireAssets,
} from "../car/model.js";
import { clamp, mulberry32, wrapAngle } from "../util.js";

const LANE = 4.4;
// A 32 m carriageway carries two lanes in each direction, but every driver used
// to aim at the same 4.4 m offset — which is what made the street read as one
// long convoy of cars single-filing behind each other instead of as traffic.
// The second lane stays clear of the kerb furniture that lives at the edge.
const LANE_B = 8.8;
// Distance from the nearest driver at which a traffic car stops being drawn.
const CULL_R = 340;
// How often a car outside that distance is stepped. They used to share one
// deadline, so the whole street woke up on the same frame: measured 4 steps in
// a median frame against 60 on every tenth one, which is a 2-8 ms hitch every
// 166 ms while the player is driving. Each driver now keeps its own phase, so
// the same total work arrives spread over the interval instead of in a batch.
const FAR_T = 0.16;
let farPhase = 0;
const TRAFFIC_DEFS = [
  "sp320",
  "sp320",
  "sp320",
  "sp320",
  "sp340",
  "sp340",
  "s13",
  "s13",
  "s43",
  "s43",
  "s43",
  "sp440",
  "sp440",
  "a45",
  "nightfall",
  "gtm",
  "gtm",
  "voltx",
  "gt63",
  "venom",
  "rs3",
  "sakura",
  "roma",
  "modele",
  "moto",
  "moto",
  "moto",
  "moto",
  "bus",
  "bus",
  "bus",
  "bus",
  "bus",
  "van",
  "van",
  "van",
  "coach",
  "coach",
];
const PAINTS = [
  "#e9ebe7",
  "#b7bec7",
  "#8c9095",
  "#0c0e11",
  "#1d5aa6",
  "#8c9095",
  "#a8121e",
  "#0f4a3b",
  "#e9ebe7",
  "#c94a1b",
  "#169bb8",
];

export const BUS_DEF = {
  id: "bus",
  brand: "CITY",
  color: "#d9dde1",
  kind: "bus",
  shape: {
    length: 11.6,
    width: 2.5,
    height: 3.15,
    wheelbase: 6.4,
    wheelR: 0.52,
  },
  bodyH: 3.15,
  doors: [4.5, 2.4],
  archX: 0.9,
};
export const COACH_DEF = {
  id: "coach",
  brand: "CITY",
  color: "#2b3550",
  kind: "bus",
  coach: true,
  shape: {
    length: 13.4,
    width: 2.55,
    height: 3.5,
    wheelbase: 7.1,
    wheelR: 0.56,
  },
  bodyH: 3.42,
  doors: [5.2],
  archX: 1.15,
};
const VAN_DEF = {
  id: "van",
  brand: "CITY",
  color: "#eef1f4",
  kind: "van",
  shape: {
    length: 5.7,
    width: 2.05,
    height: 2.45,
    wheelbase: 3.5,
    wheelR: 0.4,
  },
};
const MOTO_DEF = {
  id: "moto",
  brand: "RIDE",
  color: "#c94a1b",
  kind: "moto",
  shape: { length: 2.2, width: 0.8, wheelbase: 1.42, wheelR: 0.33 },
};

// ── APEX CENTRAL service pattern ────────────────────────────────────────────
// The terminal is one walled block with a guarded gate in its west face, so a
// scheduled bus is driven through that gate on the street graph like any other
// vehicle. Its apron is a one-way loop: the gate lane runs east on z −480, turns
// north at x −430 and west along the berth row at z −445. A bus stands in a berth
// nose-out to the west, so its departure is the row in reverse — west, left at the
// west end back onto the gate lane, straight out through the gate and onto the
// street. Every leg is at least 35 m, which is longer than a bus's own turning
// circle, so nothing has to pivot on the spot.
// Cadence is accumulated world seconds, the same clock the scheduled jets run on.
const BUS_SERVICE = {
  gate: { x: -540.5, z: -480 }, // the sliding leaves
  mouth: { x: -552, z: -480 }, // on the street, west of the outside check-in square
  apron: { x: -534.5, z: -480 }, // just inside the fence
  lane: -480, // the gate lane, one dead-straight westbound run to the leaves
  row: -441, // the turnaround each stand is reached through
  back: 22, // and the turnaround sits this far east of the stand it serves
  // Half of the bus's own turning circle. A 90-degree turn started at a corner
  // carries the vehicle this far past the line it was turning onto, so the apron
  // waypoints are set back by it and the turn finishes on the lane, not beside it.
  turn: 8.5,
  // Every stand is its own spur off the gate lane, so a bus never drives past
  // another to reach its place and never blocks the lane it departs from. They
  // nose out south: an arrival comes down its spur and a departure runs down the
  // same spur onto the lane, so the two share one turn and the last leg to the
  // gate is a straight. A bus's turning circle is about 17 m, so no leg here is
  // shorter than that and nothing corners within 35 m of the fence.
  bays: [
    // `to` is the destination the run actually drives to — a named district
    // centre on the street graph, the same places the map labels, so a bus that
    // leaves bay 2 is somewhere the player can follow it to.
    {
      x: -514,
      z: -461,
      route: "42",
      dest: "NORTHGATE",
      to: { x: 400, z: -640 },
    },
    {
      x: -490,
      z: -461,
      route: "15",
      dest: "OLD TOWN",
      to: { x: -640, z: -240 },
    },
    { x: -466, z: -461, route: "87", dest: "COASTLINE", to: { x: 960, z: 80 } },
  ],
  outEvery: 15 * 60,
  inEvery: 40 * 60,
};

function kindMass(kind, def) {
  if (kind === "bus") return def.coach ? 13000 : 11000;
  if (kind === "van") return 2100;
  if (kind === "moto") return 280;
  return 1400;
}

// 2D box-vs-box SAT. Returns the shallowest separating axis, normalised so it
// points from box A to box B, plus the overlap depth. Null when apart.
// Shared with the split-screen and race solvers: three different pairs of cars
// had three different tests, and the two that used circles let body-coloured
// boxes drive through each other nose-to-tail.
export function obbNormal(ax, az, ayaw, ahl, ahw, bx, bz, byaw, bhl, bhw) {
  const as = Math.sin(ayaw);
  const ac = Math.cos(ayaw);
  const bs = Math.sin(byaw);
  const bc = Math.cos(byaw);
  const dx = bx - ax;
  const dz = bz - az;
  let best = Infinity;
  let bnx = 0;
  let bnz = 0;
  for (let i = 0; i < 4; i++) {
    const nx = i === 0 ? as : i === 1 ? ac : i === 2 ? bs : bc;
    const nz = i === 0 ? ac : i === 1 ? -as : i === 2 ? bc : -bs;
    const dist = Math.abs(dx * nx + dz * nz);
    const ra =
      ahl * Math.abs(as * nx + ac * nz) + ahw * Math.abs(ac * nx - as * nz);
    const rb =
      bhl * Math.abs(bs * nx + bc * nz) + bhw * Math.abs(bc * nx - bs * nz);
    const overlap = ra + rb - dist;
    if (overlap <= 0) return null;
    if (overlap < best) {
      best = overlap;
      const sgn = dx * nx + dz * nz >= 0 ? 1 : -1;
      bnx = nx * sgn;
      bnz = nz * sgn;
    }
  }
  return { nx: bnx, nz: bnz, pen: best };
}

function mergeParts(parts, materials, parent) {
  const byKey = new Map();
  for (const [rawKey, geo] of parts) {
    // Bus mirror arms and wipers share the dark trim colour closely enough to
    // ride in its mesh, which keeps one draw off every bus body.
    const key = rawKey === "rubber" ? "trim" : rawKey;
    let arr = byKey.get(key);
    if (!arr) {
      arr = [];
      byKey.set(key, arr);
    }
    arr.push(geo);
  }
  for (const [key, geos] of byKey) {
    const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
    const mesh = new THREE.Mesh(merged, materials[key]);
    mesh.userData.bodyPart = key;
    // Not a depth-map caster: that map is refreshed on a cadence to keep the
    // shadow pass off the frame budget, so a moving body would cast from wherever
    // it last was — six metres adrift for a bus at speed. The welded footprint
    // below carries its shadow instead, and a footprint cannot lag.
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    parent.add(mesh);
    if (geos.length > 1) geos.forEach((g) => g.dispose());
  }
}

// The same trick the player's car uses (Vehicle._updateShadowBlob): a child of the
// root, so it turns up with the vehicle it belongs to and is placed by the same
// matrix that moves it. `root` is aligned to the heading, so the long axis is z.
function contactShadow(root, L, W) {
  const geo = new THREE.PlaneGeometry(W * 1.45, L * 1.3);
  geo.rotateX(-Math.PI / 2);
  const blob = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({
      map: contactShadowTexture(),
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      color: 0x000000,
    }),
  );
  blob.position.y = 0.045;
  blob.renderOrder = 1;
  root.add(blob);
}

// What the fleet draws instead of a per-body shadow quad: the same footprint,
// described so one instanced plane can be sized to it per vehicle.
function contactShadowSpec(L, W) {
  return { w: W * 1.45, l: L * 1.3, y: 0.045, opacity: 0.55 };
}

// Two parts repeat more than anything else on the street: a tyre on every wheel
// and a contact shadow under every body. One downtown view measured 140 tyre
// submits and 35 shadow submits — 37% of everything drawn — and each was its own
// draw only because each car owned a private mesh. Both are one geometry with a
// different matrix, which is what an instanced mesh exists for, so the fleet
// writes a matrix per wheel per frame and hands the repetition to the GPU: one
// draw per tyre size, one per shadow opacity.
const FLEET_TIRE_SPEC = { color: 0x08090a, roughness: 0.95 };

// Fleet rim meshes repeat the same way: a shared geometry per rim size and one
// silver material, drawn instanced by FleetInstances beside the tyres.
const FLEET_RIM_GEOS = new Map();
const FLEET_RIM_MAT = new THREE.MeshStandardMaterial({
  color: 0x9aa2ab,
  metalness: 0.9,
  roughness: 0.3,
});
function fleetRimGeo(key, make) {
  let geo = FLEET_RIM_GEOS.get(key);
  if (!geo) {
    geo = make();
    FLEET_RIM_GEOS.set(key, geo);
  }
  return geo;
}

class FleetInstances {
  constructor(scene, cars) {
    this.scene = scene;
    this.tires = new Map();
    this.rims = new Map();
    this.blobs = new Map();
    this.cap = Math.max(64, cars * 4);
    this.blobGeo = new THREE.PlaneGeometry(1, 1);
    this.blobGeo.rotateX(-Math.PI / 2);
    this._m = new THREE.Matrix4();
    this._s = new THREE.Matrix4();
    this._t = new THREE.Matrix4();
    this._g = new THREE.Matrix4();
    this.queue = [];
  }

  // _cull runs per car, but the separation pass moves a few bodies afterwards, so
  // the matrices are read once the frame has settled rather than as cars report in.
  mark(car) {
    this.queue.push(car);
  }

  _mkInstanced(geo, mat, renderOrder) {
    const inst = new THREE.InstancedMesh(geo, mat, this.cap);
    inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // One mesh now stands for every wheel on the street, so its own bounds would
    // be the whole city: culling it would drop the near cars with it.
    inst.frustumCulled = false;
    inst.castShadow = false;
    inst.receiveShadow = false;
    inst.renderOrder = renderOrder;
    inst.count = 0;
    this.scene.add(inst);
    return { inst, n: 0, cap: this.cap };
  }

  _tireGroup(assets) {
    let g = this.tires.get(assets.geo.uuid);
    if (!g) {
      g = this._mkInstanced(assets.geo, assets.mat, 0);
      this.tires.set(assets.geo.uuid, g);
    }
    return g;
  }

  _rimGroup(assets) {
    const key = `${assets.geo.uuid}|${assets.mat.uuid}`;
    let g = this.rims.get(key);
    if (!g) {
      g = this._mkInstanced(assets.geo, assets.mat, 0);
      this.rims.set(key, g);
    }
    return g;
  }

  _blobGroup(opacity) {
    let g = this.blobs.get(opacity);
    if (!g) {
      const mat = new THREE.MeshBasicMaterial({
        map: contactShadowTexture(),
        transparent: true,
        opacity,
        depthWrite: false,
        color: 0x000000,
      });
      g = this._mkInstanced(this.blobGeo, mat, 1);
      this.blobs.set(opacity, g);
    }
    return g;
  }

  // The street can grow past the capacity it was sized for (a quality preset
  // change raises the target), and a dropped tyre is a floating car, so the
  // buffer doubles rather than overflowing.
  _grow(g) {
    const cap = g.cap * 2;
    const next = new THREE.InstancedMesh(g.inst.geometry, g.inst.material, cap);
    next.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    next.frustumCulled = false;
    next.castShadow = false;
    next.receiveShadow = false;
    next.renderOrder = g.inst.renderOrder;
    for (let i = 0; i < g.n; i++) {
      next.setMatrixAt(
        i,
        this._g.fromArray(g.inst.instanceMatrix.array, i * 16),
      );
    }
    this.scene.remove(g.inst);
    g.inst.dispose();
    g.inst = next;
    g.cap = cap;
  }

  begin() {
    this.queue.length = 0;
    for (const g of this.tires.values()) g.n = 0;
    for (const g of this.rims.values()) g.n = 0;
    for (const g of this.blobs.values()) g.n = 0;
  }

  add(car) {
    // The renderer has not composed this frame's matrices yet, and a wheel drawn
    // from last frame's transform sits a quarter metre off a moving car.
    car.root.updateMatrixWorld(true);
    for (const w of car.visual.wheels) {
      if (!w.tire || !w.steer.visible) continue;
      const g = this._tireGroup(w.tire);
      if (g.n >= g.cap) this._grow(g);
      g.inst.setMatrixAt(g.n++, w.spin.matrixWorld);
      if (w.rimAssets && car.rimVisible) {
        const rg = this._rimGroup(w.rimAssets);
        if (rg.n >= rg.cap) this._grow(rg);
        rg.inst.setMatrixAt(rg.n++, w.spin.matrixWorld);
      }
    }
    const spec = car.visual.blobSpec;
    if (!spec) return;
    const g = this._blobGroup(spec.opacity);
    if (g.n >= g.cap) this._grow(g);
    this._m.makeTranslation(0, spec.y, 0);
    this._s.makeScale(spec.w, 1, spec.l);
    g.inst.setMatrixAt(
      g.n++,
      this._m.multiply(this._s).premultiply(car.visual.root.matrixWorld),
    );
  }

  end() {
    for (const car of this.queue) this.add(car);
    for (const g of this.tires.values()) {
      g.inst.count = g.n;
      g.inst.instanceMatrix.needsUpdate = true;
    }
    for (const g of this.rims.values()) {
      g.inst.count = g.n;
      g.inst.instanceMatrix.needsUpdate = true;
    }
    for (const g of this.blobs.values()) {
      g.inst.count = g.n;
      g.inst.instanceMatrix.needsUpdate = true;
    }
  }

  dispose() {
    // Tyre and rim geometry and materials are shared across every traffic system
    // that is ever built, so they outlive this one; the shadow quad belongs to it.
    for (const g of this.tires.values()) {
      this.scene.remove(g.inst);
      g.inst.dispose();
    }
    for (const g of this.rims.values()) {
      this.scene.remove(g.inst);
      g.inst.dispose();
    }
    for (const g of this.blobs.values()) {
      this.scene.remove(g.inst);
      g.inst.dispose();
      g.inst.material.dispose();
    }
    this.tires.clear();
    this.rims.clear();
    this.blobs.clear();
    this.blobGeo.dispose();
  }
}

function busTrimMaterials() {
  return {
    trim: new THREE.MeshStandardMaterial({
      color: 0x15181b,
      roughness: 0.7,
      metalness: 0.3,
    }),
    glass: new THREE.MeshPhysicalMaterial({
      color: 0x0a1118,
      metalness: 0.15,
      roughness: 0.1,
      transparent: true,
      opacity: 0.74,
    }),
    head: new THREE.MeshStandardMaterial({
      color: 0xdfeaff,
      emissive: 0xd6ecff,
      emissiveIntensity: 0.5,
      roughness: 0.2,
    }),
    tail: new THREE.MeshStandardMaterial({
      color: 0x2a0406,
      emissive: 0xff1a22,
      emissiveIntensity: 1.1,
      roughness: 0.3,
    }),
    sign: new THREE.MeshStandardMaterial({
      color: 0x241a05,
      emissive: 0xffae2e,
      emissiveIntensity: 0.9,
      roughness: 0.5,
    }),
    tire: new THREE.MeshStandardMaterial({ color: 0x08090a, roughness: 0.95 }),
    rim: new THREE.MeshStandardMaterial({
      color: 0x9aa2ab,
      metalness: 0.9,
      roughness: 0.34,
    }),
    livery: new THREE.MeshStandardMaterial({
      color: 0xe9edf1,
      metalness: 0.2,
      roughness: 0.5,
    }),
    rubber: new THREE.MeshStandardMaterial({
      color: 0x0c0d0f,
      roughness: 0.9,
      metalness: 0.1,
    }),
  };
}

function busPaintMaterial(paintColor) {
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(paintColor),
    metalness: 0.35,
    roughness: 0.42,
  });
}

function busMaterials(paintColor) {
  return { paint: busPaintMaterial(paintColor), ...busTrimMaterials() };
}

// A bus that never moves also never brakes, so the standing depot fleet shares
// one set of everything except its paint. The batch pass folds on material
// identity, and a private set per body is what kept those parts — livery strips,
// mirror arms, tail and route-display quads — as separate submits. Rolling
// traffic keeps its own set: it drives tail.emissiveIntensity per vehicle, which
// a shared instance would broadcast to the whole fleet.
let STATIC_BUS_TRIM = null;
const STATIC_BUS_PAINT = new Map();
function staticBusMaterials(paintColor) {
  const key = String(paintColor);
  let paint = STATIC_BUS_PAINT.get(key);
  if (!paint) {
    paint = busPaintMaterial(paintColor);
    STATIC_BUS_PAINT.set(key, paint);
  }
  if (!STATIC_BUS_TRIM) STATIC_BUS_TRIM = busTrimMaterials();
  return { paint, ...STATIC_BUS_TRIM };
}

export function buildBusModel(def, cosmetic, opts) {
  const s = def.shape;
  const L = s.length,
    W = s.width,
    wb = s.wheelbase,
    wr = s.wheelR;
  const half = L / 2;

  const paintColor = cosmetic.paint || def.color;
  const materials =
    opts && opts.static
      ? staticBusMaterials(paintColor)
      : busMaterials(paintColor);
  const { paint, trim, glass, head, tail, sign, tire, rim, livery, rubber } =
    materials;

  const parts = [];
  const add = (k, g) => parts.push([k, g]);

  add("paint", new THREE.BoxGeometry(L, 2.55, W).translate(0, 1.85, 0));
  add(
    "paint",
    new THREE.BoxGeometry(L - 0.5, 0.2, W - 0.16).translate(0, 3.18, 0),
  );
  // A bus roof is rounded, not a box lid: two chamfers along the top corners
  // catch the sun and stop the silhouette reading as a shipping container.
  for (const side of [-1, 1]) {
    const shoulder = new THREE.BoxGeometry(L - 0.3, 0.3, 0.34).translate(
      0,
      3.02,
      side * (W / 2 - 0.12),
    );
    add("paint", shoulder);
  }
  add(
    "trim",
    new THREE.BoxGeometry(L + 0.05, 0.5, W + 0.03).translate(0, 0.68, 0),
  );
  add(
    "trim",
    new THREE.BoxGeometry(L + 0.02, 0.1, W + 0.02).translate(0, 1.45, 0),
  );
  for (const side of [-1, 1]) {
    add(
      "glass",
      new THREE.BoxGeometry(L - 1.9, 0.92, 0.05).translate(
        0.1,
        2.55,
        side * (W / 2 + 0.008),
      ),
    );
    // Window pillars: one continuous band looked like a decal. The pillars split
    // it into the individual side windows a real city bus has.
    for (let px = -half + 1.6; px < half - 1.4; px += 1.55) {
      add(
        "paint",
        new THREE.BoxGeometry(0.16, 1.06, 0.07).translate(
          px,
          2.55,
          side * (W / 2 + 0.012),
        ),
      );
    }
    add(
      "livery",
      new THREE.BoxGeometry(L - 2.4, 0.16, 0.06).translate(
        0.1,
        1.98,
        side * (W / 2 + 0.02),
      ),
    );
    // Door leaves with their own glazing, plus the step well below them.
    for (const dx of [half - 1.9, half - 3.9]) {
      add(
        "trim",
        new THREE.BoxGeometry(0.06, 2.02, 0.06).translate(
          dx - 0.45,
          2.0,
          side * (W / 2 + 0.03),
        ),
      );
      add(
        "trim",
        new THREE.BoxGeometry(0.06, 2.02, 0.06).translate(
          dx + 0.45,
          2.0,
          side * (W / 2 + 0.03),
        ),
      );
    }
    // Wing mirror on a short arm, angled inboard like the real thing.
    const arm = new THREE.BoxGeometry(0.5, 0.05, 0.05).translate(
      half - 0.55,
      2.72,
      side * (W / 2 + 0.28),
    );
    add("rubber", arm);
    const blade = new THREE.BoxGeometry(0.12, 0.42, 0.26).translate(
      half - 0.3,
      2.5,
      side * (W / 2 + 0.5),
    );
    blade.rotateY(side * 0.3);
    add("trim", blade);
  }
  add(
    "glass",
    new THREE.BoxGeometry(0.06, 1.15, W - 0.45).translate(half - 0.02, 2.5, 0),
  );
  add(
    "glass",
    new THREE.BoxGeometry(0.06, 0.85, W - 0.55).translate(
      -half + 0.02,
      2.62,
      0,
    ),
  );
  for (const side of [-1, 1]) {
    add(
      "rubber",
      new THREE.BoxGeometry(0.9, 0.04, 0.04).translate(
        half - 0.04,
        2.06,
        side * 0.42,
      ),
    );
  }
  // doors on the kerb side
  for (const dx of [half - 1.9, half - 3.6]) {
    add(
      "trim",
      new THREE.BoxGeometry(0.85, 1.7, 0.06).translate(
        dx,
        1.55,
        -(W / 2 + 0.015),
      ),
    );
    add(
      "glass",
      new THREE.BoxGeometry(0.7, 0.9, 0.02).translate(dx, 2.2, -(W / 2 + 0.03)),
    );
  }
  add("trim", new THREE.BoxGeometry(1.4, 0.12, W * 0.5).translate(0.6, 3.3, 0));
  add("trim", new THREE.BoxGeometry(2.4, 0.22, 1.3).translate(-2.4, 3.3, 0));
  // Roof kit: air handler with its louvres, plus a beacon over the stair well.
  add("livery", new THREE.BoxGeometry(2.2, 0.26, 1.5).translate(-1.2, 3.44, 0));
  for (let sx = -2.2; sx < -0.3; sx += 0.32) {
    add("trim", new THREE.BoxGeometry(0.1, 0.2, 1.5).translate(sx, 3.46, 0));
  }
  add(
    "trim",
    new THREE.BoxGeometry(0.5, 0.5, W - 0.8).translate(-half + 1.1, 3.4, 0),
  );
  for (const side of [-1, 1]) {
    add(
      "head",
      new THREE.BoxGeometry(0.07, 0.22, 0.46).translate(
        half + 0.02,
        1.05,
        side * 0.78,
      ),
    );
    add(
      "head",
      new THREE.BoxGeometry(0.06, 0.1, 0.2).translate(
        half + 0.03,
        1.42,
        side * 1.02,
      ),
    );
    add(
      "tail",
      new THREE.BoxGeometry(0.06, 0.24, 0.4).translate(
        -half - 0.02,
        1.1,
        side * 0.82,
      ),
    );
    add(
      "tail",
      new THREE.BoxGeometry(0.05, 0.08, 0.9).translate(-half - 0.02, 2.72, 0),
    );
    add(
      "head",
      new THREE.BoxGeometry(0.03, 0.16, 0.3).translate(
        half + 0.035,
        1.65,
        side * 0.7,
      ),
    );
  }
  for (const wx of [wb / 2, -wb / 2, -wb / 2 + 1.1]) {
    for (const side of [-1, 1]) {
      add(
        "trim",
        new THREE.BoxGeometry(1.25, 0.1, 0.3).translate(
          wx,
          wr + 0.62,
          side * (W / 2 - 0.06),
        ),
      );
    }
  }
  add(
    "livery",
    new THREE.BoxGeometry(1.1, 0.28, 0.05).translate(half + 0.03, 0.62, 0),
  );
  // route display
  add(
    "sign",
    new THREE.BoxGeometry(0.04, 0.26, 1.1).translate(half + 0.03, 3.02, 0),
  );
  add(
    "sign",
    new THREE.BoxGeometry(0.04, 0.2, 0.7).translate(-half - 0.02, 2.3, 0),
  );

  const model = new THREE.Group();
  model.rotation.y = -Math.PI / 2;
  mergeParts(parts, materials, model);

  const wheels = [];
  const fleet = !!(opts && opts.fleet);
  const tireAssets = fleet
    ? fleetTireAssets(wr - 0.07, 0.115, 18, FLEET_TIRE_SPEC)
    : null;
  const tireGeo = tireAssets
    ? tireAssets.geo
    : new THREE.TorusGeometry(wr - 0.07, 0.115, 8, 18);
  const rimGeo = fleet
    ? fleetRimGeo(
        `bus|${wr.toFixed(3)}`,
        () =>
          new THREE.CylinderGeometry(wr * 0.5, wr * 0.5, 0.18, 12).rotateX(
            Math.PI / 2,
          ),
      )
    : new THREE.CylinderGeometry(wr * 0.5, wr * 0.5, 0.18, 12).rotateX(
        Math.PI / 2,
      );
  const rimMat = fleet ? FLEET_RIM_MAT : rim;
  for (const front of [true, false]) {
    for (const side of [-1, 1]) {
      const steer = new THREE.Group();
      steer.position.set(front ? wb / 2 : -wb / 2, wr, side * (W / 2 - 0.16));
      const spin = new THREE.Group();
      steer.add(spin);
      if (!tireAssets) spin.add(new THREE.Mesh(tireGeo, tire));
      const rimMesh = fleet ? null : new THREE.Mesh(rimGeo, rimMat);
      if (rimMesh) spin.add(rimMesh);
      model.add(steer);
      wheels.push({
        steer,
        spin,
        front,
        side,
        radius: wr,
        x: front ? wb / 2 : -wb / 2,
        z: side * (W / 2 - 0.16),
        rim: rimMesh,
        rimAssets: fleet ? { geo: rimGeo, mat: rimMat } : null,
        tire: tireAssets,
      });
    }
  }

  const root = new THREE.Group();
  root.add(model);
  const blobSpec = contactShadowSpec(L, W);
  if (!fleet) contactShadow(root, L, W);
  return {
    root,
    model,
    body: null,
    wheels,
    materials,
    blobSpec: fleet ? blobSpec : null,
    dims: { length: L, width: W },
  };
}

function buildMotoModel(def, cosmetic, opts) {
  const s = def.shape;
  const wb = s.wheelbase,
    wr = s.wheelR;
  const paint = new THREE.MeshStandardMaterial({
    color: new THREE.Color(cosmetic.paint || def.color),
    metalness: 0.6,
    roughness: 0.3,
  });
  const trim = new THREE.MeshStandardMaterial({
    color: 0x101215,
    metalness: 0.6,
    roughness: 0.45,
  });
  const chrome = new THREE.MeshStandardMaterial({
    color: 0xc4ccd4,
    metalness: 1,
    roughness: 0.2,
  });
  const suit = new THREE.MeshStandardMaterial({
    color: 0x1a1d22,
    roughness: 0.7,
  });
  const helmet = new THREE.MeshStandardMaterial({
    color: 0xe6e8ea,
    metalness: 0.35,
    roughness: 0.3,
  });
  const head = new THREE.MeshStandardMaterial({
    color: 0xdfeaff,
    emissive: 0xd6ecff,
    emissiveIntensity: 0.7,
    roughness: 0.2,
  });
  const tail = new THREE.MeshStandardMaterial({
    color: 0x2a0406,
    emissive: 0xff1a22,
    emissiveIntensity: 1.2,
    roughness: 0.3,
  });
  const tire = new THREE.MeshStandardMaterial({
    color: 0x08090a,
    roughness: 0.95,
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x0d141a,
    metalness: 0.2,
    roughness: 0.08,
    transparent: true,
    opacity: 0.5,
  });
  const amber = new THREE.MeshStandardMaterial({
    color: 0x3a2205,
    emissive: 0xffa227,
    emissiveIntensity: 1.1,
    roughness: 0.3,
  });
  const plate = new THREE.MeshStandardMaterial({
    color: 0xe8e8e6,
    roughness: 0.6,
    metalness: 0.1,
  });
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0xb6bcc4,
    metalness: 0.95,
    roughness: 0.3,
  });
  const materials = {
    paint,
    trim,
    chrome,
    suit,
    helmet,
    head,
    tail,
    tire,
    glass,
    amber,
    plate,
  };
  const parts = [];
  const add = (k, g) => parts.push([k, g]);

  add("trim", new THREE.BoxGeometry(0.9, 0.09, 0.16).translate(0.05, 0.6, 0));
  add(
    "paint",
    new THREE.BoxGeometry(0.56, 0.26, 0.34).translate(0.16, 0.78, 0),
  );
  // Tank + tail are the two curved surfaces a moto is recognised by; boxes alone
  // made every rider look like they were sat on a generator.
  add(
    "paint",
    new THREE.CylinderGeometry(0.17, 0.19, 0.62, 10)
      .rotateZ(Math.PI / 2)
      .translate(0.12, 0.86, 0),
  );
  add(
    "paint",
    new THREE.BoxGeometry(0.34, 0.16, 0.26).translate(-0.44, 0.9, 0),
  );
  add("trim", new THREE.BoxGeometry(0.46, 0.14, 0.26).translate(-0.28, 0.8, 0));
  add("trim", new THREE.BoxGeometry(0.34, 0.34, 0.24).translate(0.02, 0.52, 0));
  // Engine case, cylinder head and the exhaust running out under the footpegs.
  add("chrome", new THREE.BoxGeometry(0.4, 0.3, 0.34).translate(0.06, 0.56, 0));
  for (let i = -0.12; i <= 0.12; i += 0.06) {
    add(
      "trim",
      new THREE.BoxGeometry(0.34, 0.04, 0.36).translate(0.06, 0.62 + i, 0),
    );
  }
  add(
    "chrome",
    new THREE.BoxGeometry(0.7, 0.05, 0.05).translate(-0.1, 0.35, 0.12),
  );
  add(
    "chrome",
    new THREE.CylinderGeometry(0.05, 0.055, 0.62, 8)
      .rotateZ(Math.PI / 2)
      .translate(-0.42, 0.52, 0.16),
  );
  add(
    "chrome",
    new THREE.CylinderGeometry(0.07, 0.07, 0.34, 8)
      .rotateZ(Math.PI / 2)
      .translate(-0.7, 0.5, 0.16),
  );
  // fork
  for (const side of [-1, 1]) {
    const fork = new THREE.CylinderGeometry(0.028, 0.028, 0.62, 6);
    fork.rotateZ(-0.28);
    fork.translate(0.52, 0.68, side * 0.1);
    add("chrome", fork);
    // Mudguard over the front tyre, following the wheel.
    const guard = new THREE.TorusGeometry(wr + 0.07, 0.035, 4, 10, 1.5);
    guard.rotateZ(0.9);
    guard.translate(0.52, wr, side * 0.11);
    add("paint", guard);
    add(
      "trim",
      new THREE.BoxGeometry(0.16, 0.03, 0.05).translate(
        0.62,
        0.44,
        side * 0.13,
      ),
    );
  }
  // Rear sets: swingarm, shock and a guard that hugs the back wheel.
  add(
    "chrome",
    new THREE.BoxGeometry(0.5, 0.06, 0.06).translate(-0.34, 0.42, 0.13),
  );
  add(
    "trim",
    new THREE.CylinderGeometry(0.045, 0.045, 0.34, 8)
      .rotateZ(-0.5)
      .translate(-0.2, 0.62, 0.1),
  );
  const rearGuard = new THREE.TorusGeometry(wr + 0.06, 0.03, 4, 10, 1.3);
  rearGuard.rotateZ(-0.6);
  rearGuard.translate(-wb / 2, wr, 0);
  add("paint", rearGuard);
  add("trim", new THREE.BoxGeometry(0.06, 0.06, 0.62).translate(0.5, 0.99, 0));
  // Handlebars with mirrors, plus the headlight cowl and a small screen.
  for (const side of [-1, 1]) {
    const bar = new THREE.BoxGeometry(0.34, 0.04, 0.04).translate(
      0.5,
      1.04,
      side * 0.2,
    );
    bar.rotateY(side * 0.2);
    add("chrome", bar);
    const stalk = new THREE.BoxGeometry(0.05, 0.05, 0.16).translate(
      0.48,
      1.1,
      side * 0.36,
    );
    add("trim", stalk);
    const mirror = new THREE.BoxGeometry(0.05, 0.11, 0.16).translate(
      0.44,
      1.16,
      side * 0.46,
    );
    mirror.rotateY(-side * 0.35);
    add("trim", mirror);
  }
  add("head", new THREE.BoxGeometry(0.07, 0.16, 0.16).translate(0.66, 0.94, 0));
  add("glass", new THREE.BoxGeometry(0.03, 0.14, 0.3).translate(0.63, 1.1, 0));
  add(
    "tail",
    new THREE.BoxGeometry(0.05, 0.09, 0.14).translate(-0.66, 0.86, 0),
  );
  for (const side of [-1, 1]) {
    add(
      "amber",
      new THREE.BoxGeometry(0.05, 0.06, 0.07).translate(0.2, 0.9, side * 0.24),
    );
    add(
      "amber",
      new THREE.BoxGeometry(0.05, 0.06, 0.07).translate(
        -0.58,
        0.82,
        side * 0.2,
      ),
    );
  }
  add(
    "plate",
    new THREE.BoxGeometry(0.03, 0.16, 0.22).translate(-0.78, 0.72, 0),
  );
  // rider
  add("suit", new THREE.BoxGeometry(0.3, 0.5, 0.4).translate(-0.16, 1.12, 0));
  add("suit", new THREE.BoxGeometry(0.5, 0.15, 0.3).translate(-0.36, 0.92, 0));
  add(
    "helmet",
    new THREE.SphereGeometry(0.155, 10, 8).translate(-0.02, 1.44, 0),
  );
  for (const side of [-1, 1]) {
    const arm = new THREE.BoxGeometry(0.54, 0.11, 0.11);
    arm.rotateZ(-0.42);
    arm.translate(0.25, 1.13, side * 0.2);
    add("suit", arm);
    add(
      "suit",
      new THREE.BoxGeometry(0.15, 0.44, 0.13).translate(
        0.02,
        0.72,
        side * 0.24,
      ),
    );
    add(
      "trim",
      new THREE.BoxGeometry(0.24, 0.1, 0.12).translate(-0.14, 0.5, side * 0.26),
    );
  }

  const model = new THREE.Group();
  model.rotation.y = -Math.PI / 2;
  mergeParts(parts, materials, model);

  const wheels = [];
  const fleet = !!(opts && opts.fleet);
  const tireAssets = fleet
    ? fleetTireAssets(wr - 0.06, 0.085, 16, FLEET_TIRE_SPEC)
    : null;
  const tireGeo = tireAssets
    ? tireAssets.geo
    : new THREE.TorusGeometry(wr - 0.06, 0.085, 8, 16);
  const rimGeo = fleet
    ? fleetRimGeo(
        `moto|${wr.toFixed(3)}`,
        () =>
          new THREE.CylinderGeometry(wr * 0.45, wr * 0.45, 0.1, 12).rotateX(
            Math.PI / 2,
          ),
      )
    : new THREE.CylinderGeometry(wr * 0.45, wr * 0.45, 0.1, 12).rotateX(
        Math.PI / 2,
      );
  const discGeo = new THREE.CylinderGeometry(
    wr * 0.52,
    wr * 0.52,
    0.02,
    16,
  ).rotateX(Math.PI / 2);
  for (const front of [true, false]) {
    const steer = new THREE.Group();
    steer.position.set(front ? wb / 2 : -wb / 2, wr, 0);
    const spin = new THREE.Group();
    steer.add(spin);
    if (!tireAssets) spin.add(new THREE.Mesh(tireGeo, tire));
    const rimMesh = fleet ? null : new THREE.Mesh(rimGeo, chrome);
    if (rimMesh) spin.add(rimMesh);
    // The disc stays a real mesh on the moto, so it keeps its own material and
    // the shared fleet rim material is never disposed with a retired bike.
    const disc = new THREE.Mesh(discGeo, rimMat);
    disc.position.z = 0.07;
    spin.add(disc);
    model.add(steer);
    wheels.push({
      steer,
      spin,
      front,
      side: 0,
      radius: wr,
      x: front ? wb / 2 : -wb / 2,
      z: 0,
      rim: rimMesh,
      rimAssets: fleet ? { geo: rimGeo, mat: FLEET_RIM_MAT } : null,
      tire: tireAssets,
    });
  }

  const root = new THREE.Group();
  root.add(model);
  const blobSpec = contactShadowSpec(s.length, s.width);
  if (!fleet) contactShadow(root, s.length, s.width);
  return {
    root,
    model,
    body: null,
    wheels,
    materials,
    blobSpec: fleet ? blobSpec : null,
    dims: { length: s.length, width: s.width },
  };
}

// Panel vans are a one-box shape, so they get their own builder rather than the
// coupe-style extruded silhouette used for the drivable cars.
function buildVanModel(def, cosmetic, opts) {
  const s = def.shape;
  const L = s.length,
    W = s.width,
    wb = s.wheelbase,
    wr = s.wheelR;
  const half = L / 2;

  const base = new THREE.Color(cosmetic.paint || def.color);
  const paint = new THREE.MeshStandardMaterial({
    color: base,
    metalness: 0.3,
    roughness: 0.46,
  });
  const band = new THREE.MeshStandardMaterial({
    color: base.clone().offsetHSL(0.52, 0, 0).multiplyScalar(0.55),
    metalness: 0.25,
    roughness: 0.55,
  });
  const trim = new THREE.MeshStandardMaterial({
    color: 0x1a1d21,
    roughness: 0.72,
    metalness: 0.25,
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x0a1118,
    metalness: 0.15,
    roughness: 0.08,
    transparent: true,
    opacity: 0.72,
  });
  const head = new THREE.MeshStandardMaterial({
    color: 0xdfeaff,
    emissive: 0xd6ecff,
    emissiveIntensity: 0.6,
    roughness: 0.2,
  });
  const tail = new THREE.MeshStandardMaterial({
    color: 0x2a0406,
    emissive: 0xff1a22,
    emissiveIntensity: 1.1,
    roughness: 0.3,
  });
  const tire = new THREE.MeshStandardMaterial({
    color: 0x08090a,
    roughness: 0.95,
  });
  const rim = new THREE.MeshStandardMaterial({
    color: 0x9aa2ab,
    metalness: 0.9,
    roughness: 0.34,
  });

  const materials = { paint, band, trim, glass, head, tail, tire, rim };
  const parts = [];
  const add = (k, g) => parts.push([k, g]);

  // one-box shell: sill, waist, high cargo roof, lower cab roof, short nose
  add(
    "paint",
    new THREE.BoxGeometry(L - 0.3, 0.66, W - 0.1).translate(0, 0.78, 0),
  );
  add(
    "paint",
    new THREE.BoxGeometry(L - 0.04, 0.98, W).translate(-0.02, 1.5, 0),
  );
  add(
    "paint",
    new THREE.BoxGeometry(L - 1.2, 0.62, W - 0.04).translate(-0.66, 2.22, 0),
  );
  add(
    "paint",
    new THREE.BoxGeometry(1.5, 0.5, W - 0.1).translate(L * 0.225, 2.05, 0),
  );
  add(
    "paint",
    new THREE.BoxGeometry(0.66, 0.52, W - 0.18).translate(half - 0.34, 1.34, 0),
  );
  add(
    "band",
    new THREE.BoxGeometry(L - 1.1, 0.44, W + 0.012).translate(-0.6, 1.2, 0),
  );
  add(
    "trim",
    new THREE.BoxGeometry(0.42, 0.46, W - 0.06).translate(half - 0.06, 0.72, 0),
  );
  add(
    "trim",
    new THREE.BoxGeometry(0.3, 0.5, W - 0.02).translate(-half + 0.04, 0.82, 0),
  );
  add(
    "trim",
    new THREE.BoxGeometry(0.09, 0.3, W - 0.56).translate(half - 0.045, 1.72, 0),
  );

  // raked windscreen, cab windows, and the small shutters up front
  add(
    "glass",
    new THREE.BoxGeometry(0.06, 0.94, W - 0.34)
      .rotateZ(-0.62)
      .translate(half - 0.5, 2.02, 0),
  );
  for (const side of [-1, 1]) {
    add(
      "glass",
      new THREE.BoxGeometry(0.72, 0.44, 0.05).translate(
        L * 0.24,
        2.0,
        side * (W / 2 + 0.006),
      ),
    );
    add(
      "glass",
      new THREE.BoxGeometry(0.44, 0.4, 0.05).translate(
        L * 0.03,
        1.98,
        side * (W / 2 + 0.006),
      ),
    );
    add(
      "trim",
      new THREE.BoxGeometry(0.06, 0.5, 0.04).translate(
        half - 0.86,
        1.5,
        side * (W / 2 + 0.006),
      ),
    );
    add(
      "head",
      new THREE.BoxGeometry(0.08, 0.28, 0.44).translate(
        half - 0.02,
        1.06,
        side * 0.6,
      ),
    );
    add(
      "tail",
      new THREE.BoxGeometry(0.06, 0.58, 0.18).translate(
        -half - 0.02,
        1.62,
        side * 0.74,
      ),
    );
    // mirror on a stalk
    add(
      "trim",
      new THREE.BoxGeometry(0.16, 0.05, 0.05).translate(
        half - 0.66,
        1.86,
        side * (W / 2 + 0.06),
      ),
    );
    add(
      "trim",
      new THREE.BoxGeometry(0.07, 0.3, 0.16).translate(
        half - 0.7,
        1.78,
        side * (W / 2 + 0.16),
      ),
    );
  }

  // rear barn doors with hinges, plus a roof rack along the box
  add(
    "trim",
    new THREE.BoxGeometry(0.05, 1.62, 0.05).translate(-half - 0.02, 1.68, 0),
  );
  for (const side of [-1, 1]) {
    for (const yy of [1.15, 2.15]) {
      add(
        "trim",
        new THREE.BoxGeometry(0.07, 0.06, 0.05).translate(
          -half - 0.02,
          yy,
          side * 0.82,
        ),
      );
    }
    add(
      "trim",
      new THREE.BoxGeometry(L - 1.5, 0.05, 0.07).translate(
        -0.7,
        2.55,
        side * 0.62,
      ),
    );
  }
  add(
    "trim",
    new THREE.BoxGeometry(L - 1.3, 0.06, W - 0.9).translate(-0.7, 2.53, 0),
  );

  const model = new THREE.Group();
  model.rotation.y = -Math.PI / 2;
  mergeParts(parts, materials, model);

  const wheels = [];
  const fleet = !!(opts && opts.fleet);
  const tireAssets = fleet
    ? fleetTireAssets(wr - 0.06, 0.105, 18, FLEET_TIRE_SPEC)
    : null;
  const tireGeo = tireAssets
    ? tireAssets.geo
    : new THREE.TorusGeometry(wr - 0.06, 0.105, 8, 18);
  const rimGeo = fleet
    ? fleetRimGeo(
        `van|${wr.toFixed(3)}`,
        () =>
          new THREE.CylinderGeometry(wr * 0.48, wr * 0.48, 0.14, 12).rotateX(
            Math.PI / 2,
          ),
      )
    : new THREE.CylinderGeometry(wr * 0.48, wr * 0.48, 0.14, 12).rotateX(
        Math.PI / 2,
      );
  const rimMat = fleet ? FLEET_RIM_MAT : rim;
  for (const front of [true, false]) {
    for (const side of [-1, 1]) {
      const steer = new THREE.Group();
      steer.position.set(front ? wb / 2 : -wb / 2, wr, side * (W / 2 - 0.14));
      const spin = new THREE.Group();
      steer.add(spin);
      if (!tireAssets) spin.add(new THREE.Mesh(tireGeo, tire));
      const rimMesh = fleet ? null : new THREE.Mesh(rimGeo, rimMat);
      if (rimMesh) spin.add(rimMesh);
      model.add(steer);
      wheels.push({
        steer,
        spin,
        front,
        side,
        radius: wr,
        x: front ? wb / 2 : -wb / 2,
        z: side * (W / 2 - 0.14),
        rim: rimMesh,
        rimAssets: fleet ? { geo: rimGeo, mat: rimMat } : null,
        tire: tireAssets,
      });
    }
  }

  const root = new THREE.Group();
  root.add(model);
  const blobSpec = contactShadowSpec(L, W);
  if (!fleet) contactShadow(root, L, W);
  return {
    root,
    model,
    body: null,
    wheels,
    materials,
    blobSpec: fleet ? blobSpec : null,
    dims: { length: L, width: W },
  };
}

class TrafficCar {
  constructor(traffic, def, cosmetic, x, z, yaw, laneOff) {
    this.traffic = traffic;
    this.def = def;
    const kind = def.kind || "car";
    this.visual =
      kind === "bus"
        ? buildBusModel(def, cosmetic, { fleet: true })
        : kind === "van"
          ? buildVanModel(def, cosmetic, { fleet: true })
          : kind === "moto"
            ? buildMotoModel(def, cosmetic, { fleet: true })
            : buildCarModel(def, cosmetic, { simple: true, fleet: true });
    this.root = new THREE.Group();
    this.root.add(this.visual.root);
    this.root.position.set(x, 0, z);
    this.root.rotation.y = yaw;
    traffic.scene.add(this.root);

    // Only the wheels move relative to the car, so the rest of the model can
    // keep its matrices frozen — this removes thousands of matrix updates per
    // frame once the street is full of traffic.
    this.visual.root.updateMatrixWorld(true);
    this.visual.root.traverse((o) => {
      if (o === this.visual.root) return;
      o.matrixAutoUpdate = false;
      o.updateMatrix();
    });
    // Small body accents (lights, chrome, trim, stripes, signs) are what push a
    // traffic car past a handful of draws. They stay on the mesh for close views
    // and _cull hides them once the car is far enough for them to be sub-pixel.
    this.bodyDetail = [];
    this.visual.model.traverse((o) => {
      if (!o.isMesh || !o.userData.bodyPart) return;
      if (o.userData.bodyPart !== "paint" && o.userData.bodyPart !== "glass")
        this.bodyDetail.push(o);
    });
    this.rimVisible = false;
    for (const w of this.visual.wheels) {
      w.steer.matrixAutoUpdate = true;
      w.spin.matrixAutoUpdate = true;
    }

    this.pos = new THREE.Vector3(x, 0, z);
    this.pitch = 0;
    this.yaw = yaw;
    this.speed = 0;
    this.kind = kind;
    this.mass = kindMass(kind, def);
    this.halfLength = def.shape.length / 2;
    this.halfWidth = def.shape.width / 2;
    this.halfReach = Math.hypot(this.halfLength, this.halfWidth);
    this.inertia =
      (this.mass *
        (this.halfLength * this.halfLength + this.halfWidth * this.halfWidth)) /
      3;
    this.knock = { vx: 0, vz: 0 };
    this.knockSpin = 0;
    this.knockT = 0;
    this._knockCd = 0;
    this.lean = 0;
    this.leanTarget = 0;
    this.fallen = false;
    this.fallT = 0;
    this.fallSign = 1;
    this.maxSpeed =
      kind === "bus"
        ? 8.5 + traffic.rnd() * 2.5
        : kind === "moto"
          ? 14 + traffic.rnd() * 6
          : 12 + traffic.rnd() * 5;
    this.length = def.shape.length;
    this.wheelR = def.shape.wheelR;
    this.wheelbase = def.shape.wheelbase;
    this.wheelSpin = 0;
    this.steer = 0;
    // A bus cannot corner like a hatchback: its own steering circle is about
    // fifteen metres across, so a junction turn has to be anticipated that far
    // out or the only way through is to stop and pivot. See _pursuitTarget.
    this._maxSteer = kind === "bus" ? 0.4 : kind === "moto" ? 0.62 : 0.55;
    this._fillet = Math.max(
      9,
      (this.wheelbase / Math.tan(this._maxSteer)) * 1.15,
    );
    this.route = [];
    this.idx = 1;
    this.target = { x, z };
    this._probe = { x, z };
    this.stuck = 0;
    this._nodeIdx = -1;
    this._nodeBest = 0;
    this._nodeHold = 0;
    this.collisionCooldown = 0;
    this._braking = false;
    this._sigKey = "";
    this._sigHeld = false;
    // Gridlock memory: how long this driver has been standing behind something
    // that is not moving, and how far into the oncoming half it has eddied to
    // pass it. Both reset the moment the lane in front clears.
    this._held = 0;
    this._push = 0;
    this._giving = 0;
    // A crossroads the nav graph offers at this storey but the city has built a
    // wall across: see _nodeAheadBlocked. Armed by the stuck recovery and spent
    // by the route search so the same dead end is not planned back again.
    this._avoidT = 0;
    this._avoidX = 0;
    this._avoidZ = 0;
    this._avoidEdge = (a, b) => {
      const ax = a.x - this._avoidX,
        az = a.z - this._avoidZ;
      const bx = b.x - this._avoidX,
        bz = b.z - this._avoidZ;
      return ax * ax + az * az < 1600 || bx * bx + bz * bz < 1600;
    };
    // How far through a heading change this driver has gone without passing a
    // node, and the yaw and index it is measuring from. See the orbit check in
    // update().
    this._yawSeen = yaw;
    this._idxSeen = 1;
    this._orbit = 0;
    // The phase inside the far-stepping interval, dealt out round-robin so a
    // freshly spawned street never lines its drivers up on the same frame.
    this._farT = (farPhase = (farPhase + 1) % 10) * (FAR_T / 10);
    // Which of the two lanes in its direction this driver keeps. Drawn once per
    // vehicle and held for its life, so the field spreads across the road rather
    // than every car driving in the same rut behind the one in front.
    this.laneOff =
      laneOff !== undefined ? laneOff : traffic.rnd() < 0.5 ? LANE : LANE_B;
    // set by the terminal timetable: 'bay' standing in a berth, 'in' arriving,
    // 'run' pulling out; null is ordinary street traffic
    this.service = null;
    this.bay = null;
    this._serviceT = 0;
    this.retarget();
  }

  retarget(force) {
    // Route planning is the one piece of the traffic AI that is expensive enough
    // to show on the frame: a search across the city costs about a millisecond,
    // and a jam releases a dozen drivers at the same instant, which landed a
    // 10-15 ms burst squarely in the middle of the player's frame. Re-planning is
    // not urgent — a car that cannot plan this frame simply keeps driving its old
    // route or waits one frame more — so the budget spreads the burst out. A race
    // closing the road ahead is the one urgent case and skips the budget.
    if (!force) {
      if (this.traffic._routeBudget <= 0) return;
      this.traffic._routeBudget--;
    }
    const graph = this.traffic.graph;
    const start = graph.nearest(this.pos.x, this.pos.z, this.pos.y > 8 ? 1 : 0);
    const goal = this.traffic._farNode(start, this.pos.x, this.pos.z);
    const raceBlock = this.traffic.race ? this.traffic._edgeBlocked : null;
    const ownBlock = this._avoidT > 0 ? this._avoidEdge : null;
    const blockEdge =
      raceBlock && ownBlock
        ? (a, b) => raceBlock(a, b) || ownBlock(a, b)
        : raceBlock || ownBlock || undefined;
    const path = graph.shortest(start, goal, blockEdge) || [start, goal];
    this._setRoute(path.map((n) => ({ x: n.x, z: n.z })));
    if (this.route.length < 2) this.route.push({ x: goal.x, z: goal.z });
  }

  startRoute(fromNode, nextNode) {
    const graph = this.traffic.graph;
    const goal = this.traffic._farNode(nextNode, nextNode.x, nextNode.z);
    const path = graph.shortest(
      nextNode,
      goal,
      this.traffic.race ? this.traffic._edgeBlocked : undefined,
    ) || [nextNode, goal];
    this._setRoute([
      { x: fromNode.x, z: fromNode.z },
      ...path.map((n) => ({ x: n.x, z: n.z })),
    ]);
  }

  // The bridge deck and the street beneath it are the same place on a 2D map,
  // so a route that comes down off the viaduct repeats its last position. Zero
  // length legs read as an instant 180° turn to the corner-speed check, so they
  // never make it into the route.
  _setRoute(pts) {
    const out = [];
    for (const p of pts) {
      const last = out[out.length - 1];
      if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.z - p.z) < 0.5)
        continue;
      out.push(p);
    }
    this.route = out;
    this.idx = 1;
    this._idxSeen = 1;
    this._orbit = 0;
    this._nodeIdx = -1;
    this._nodeHold = 0;
  }

  // The aim point is read the instant it is answered and never kept, so one
  // scratch object per driver carries it. Sixty of these a frame was the steady
  // drip of garbage the collector eventually stopped the frame to take back.
  _aim(x, z) {
    const t = this._tgt || (this._tgt = { x: 0, z: 0 });
    t.x = x;
    t.z = z;
    return t;
  }

  _lanePoint(prev, node, x, z) {
    // A bus working the terminal apron is not driving in a lane: it threads a gate
    // and a spur barely wider than itself, so it is aimed at the points themselves
    // rather than 4.4 m to the right of them.
    if (this.service) return this._aim(x, z);
    const dx = node.x - prev.x;
    const dz = node.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    // right-hand lane of the road we are travelling on, eased towards the
    // centre line while the driver is edding past a car that is not moving.
    const narrow =
      (Math.abs(x - 80) < 12 && Math.abs(z) < 920) ||
      (x > 1000 && !!this.traffic.world?.bridgeAt(x, z));
    const lane =
      (narrow ? Math.min(4, this.laneOff) : this.laneOff) - this._push * 4.6;
    return this._aim(x + (dz / len) * lane, z - (dx / len) * lane);
  }

  _targetPoint(i) {
    const node = this.route[i];
    const prev = this.route[Math.max(0, i - 1)];
    return this._lanePoint(prev, node, node.x, node.z);
  }

  // Aim further down the route than the next node. Steering at the node itself
  // made every junction a pivot on the spot, with a coach starting to unwind
  // while its rear axle was still over the crossing. The look-ahead grows with
  // speed, so a corner becomes an arc taken early and wide instead of a
  // brake-and-swivel, which is the main thing that read as "not a real turn".
  _pursuitTarget() {
    const r = this.route;
    this._inArc = false;
    if (r.length < 2) return this._aim(this.pos.x, this.pos.z);
    const look = 9 + this.speed * 0.62;
    let i = clamp(this.idx, 1, r.length - 1);
    let d = Math.hypot(r[i].x - this.pos.x, r[i].z - this.pos.z);
    while (d < look && i < r.length - 1) {
      d += Math.hypot(r[i + 1].x - r[i].x, r[i + 1].z - r[i].z);
      i++;
    }
    if (i >= r.length - 1) return this._targetPoint(r.length - 1);
    const a = r[i - 1];
    const b = r[i];
    const c = r[i + 1];
    const seg = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const back = Math.min(seg, Math.max(0, d - look));
    // Round the corner instead of driving the aim point around its vertex. On a
    // 160 m grid every junction is one 90° waypoint, so a target that stays on
    // the two legs asks the driver to pivot in the middle of the crossing: the
    // front axle turns, the rear keeps coming and the body sweeps across the
    // lanes it is meant to be clearing. The aim now leaves the approach one
    // turning radius out, arcs through the junction and rejoins the exit leg one
    // radius past it, so each vehicle takes the arc its own wheels can hold.
    if (c && back < this._fillet) {
      const nx = b.x - a.x,
        nz = b.z - a.z;
      const ex = c.x - b.x,
        ez = c.z - b.z;
      const nl = Math.hypot(nx, nz) || 1;
      const el = Math.hypot(ex, ez) || 1;
      const turn = Math.abs(wrapAngle(Math.atan2(ex, ez) - Math.atan2(nx, nz)));
      if (turn > 0.2) {
        const f = Math.min(this._fillet, nl * 0.8, el * 0.8);
        // Which arc is being driven, so the speed control can keep its cap on the
        // vehicle while it is still inside the junction.
        this._inArc = true;
        this._arcF = f;
        const t = 1 - back / f;
        const u = 1 - t;
        const ix = b.x - (nx / nl) * f,
          iz = b.z - (nz / nl) * f;
        const ox = b.x + (ex / el) * f,
          oz = b.z + (ez / el) * f;
        const px = u * u * ix + 2 * t * u * b.x + t * t * ox;
        const pz = u * u * iz + 2 * t * u * b.z + t * t * oz;
        // Stay in the right-hand lane of the turn itself, not of the leg the car
        // has already left.
        const tx = ox - ix,
          tz = oz - iz;
        const tl = Math.hypot(tx, tz) || 1;
        const lane =
          Math.abs(px - 80) < 24 && Math.abs(pz) < 920
            ? Math.min(4, this.laneOff)
            : this.laneOff;
        return this._aim(px + (tz / tl) * lane, pz - (tx / tl) * lane);
      }
    }
    const k = back / seg;
    return this._lanePoint(a, b, b.x - (b.x - a.x) * k, b.z - (b.z - a.z) * k);
  }

  update(dt, player, cars) {
    this.collisionCooldown = Math.max(0, this.collisionCooldown - dt);
    this._avoidT = Math.max(0, this._avoidT - dt);
    // A downed bike lies on the road until the rider picks it up.
    if (this.fallen) {
      this.speed = 0;
      this._animate(dt);
      return;
    }
    if (!this.route.length || this.idx >= this.route.length) this.retarget();
    // A route planned before the race may still be aiming down a corridor street.
    // The moment the node ahead is on the race road, re-plan around it (on a short
    // cooldown so a car wedged beside the course doesn't search every frame).
    this._raceRerouteT = Math.max(0, (this._raceRerouteT || 0) - dt);
    const race = this.traffic.race;
    if (
      race &&
      this._raceRerouteT === 0 &&
      this.idx < this.route.length &&
      race.closedToTraffic(this.route[this.idx].x, this.route[this.idx].z)
    ) {
      this._raceRerouteT = 1;
      this.retarget(true);
    }
    if (this.idx >= this.route.length) return;

    const node = this.route[this.idx];
    const distNode = Math.hypot(node.x - this.pos.x, node.z - this.pos.z);
    // Pass a node once the whole vehicle is clear of it — the fixed 7 m radius
    // was inside a coach's own half-length, so it started the next leg while
    // still straddling the crossing.
    const passR = Math.max(7, this.halfLength + 4);
    if (distNode < passR && this.idx < this.route.length - 1) {
      this.idx++;
    } else if (distNode < passR) {
      this.retarget();
    }

    // How long since this driver last closed 1.2 m on the node it is aimed at.
    // The stuck fuse below used to run on speed alone, which forgave the worst
    // case the city produces: a driver pressed nose-first against the side of a
    // bridge deck, an airport wall or a building creeps forward at two km/h for
    // the rest of the session — never slow enough to count as stopped, never
    // anywhere — and the queue that builds up behind it is the traffic jam the
    // player sees sitting in one place.
    const aim = this.route[this.idx];
    const distAim = Math.hypot(aim.x - this.pos.x, aim.z - this.pos.z);
    if (this.idx !== this._nodeIdx) {
      this._nodeIdx = this.idx;
      this._nodeBest = distAim;
      this._nodeHold = 0;
    } else if (distAim < this._nodeBest - 1.2) {
      this._nodeBest = distAim;
      this._nodeHold = 0;
    } else {
      this._nodeHold += dt;
    }
    // Only a driver that still has the node in front of it can be blamed for
    // not reaching it; one that is inside the pass radius is turning, not stuck.
    const stalled = this._nodeHold > 2.2 && distAim > passR + 2;

    const target = this._pursuitTarget();
    this.target = target;

    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);

    let targetSpeed = this._isRing() ? this.maxSpeed + 9 : this.maxSpeed;
    // Elevated and closed at both sides: the spine deck is a motorway, not a
    // street, so a car that has come up the ramp keeps its speed with the flow.
    if (this.pos.y > 8) targetSpeed += 7;
    this._lightWait = false;
    this._blocked = false;

    // slow down for sharp turns
    const next = this.route[this.idx + 1];
    if (next && distNode < 70) {
      const prev = this.route[Math.max(0, this.idx - 1)];
      const a = Math.atan2(node.x - prev.x, node.z - prev.z);
      const b = Math.atan2(next.x - node.x, next.z - node.z);
      const turn = Math.abs(wrapAngle(b - a));
      if (turn > 0.3) {
        // The arc this vehicle is actually driving has a known radius, so the
        // speed it can carry is the lateral limit for that radius — eased in over
        // the approach rather than dumped on the brake at the corner mouth, which
        // is what made a bus crawl and then swing.
        const lat =
          this.kind === "bus" ? 3.0 : this.kind === "moto" ? 4.6 : 4.2;
        const arcV = Math.sqrt(lat * Math.max(6, this._fillet));
        const easy = clamp((turn - 0.3) / 1.25, 0, 1);
        targetSpeed = Math.min(targetSpeed, arcV + (1 - easy) * 7);
      }
    }

    // Hold that cap for the whole arc, not just the approach. The test above is
    // made against the node the car is aiming at, and a coach clears a crossing
    // at more than ten metres of its own length: the index moved to the exit leg
    // while the body was still swinging, the cap went quiet and the throttle came
    // back on — so the rear swept across the lanes it was meant to be clearing.
    if (this._inArc) {
      const lat = this.kind === "bus" ? 3.0 : this.kind === "moto" ? 4.6 : 4.2;
      targetSpeed = Math.min(
        targetSpeed,
        Math.sqrt(lat * Math.max(6, this._arcF)) + 2,
      );
    }

    // A driver does not carry line speed into a heading it has not yet made. The
    // error between the nose and the aim point stands in for the turn still to
    // come, and the speed that fits it inside the look-ahead is the same grip
    // limit the junction cap uses. Without this the only way a car off its line
    // could rejoin it was to turn at the wheel's own rate while still travelling
    // at it, which draws the circle instead of the corner.
    {
      const lat = this.kind === "bus" ? 3.0 : this.kind === "moto" ? 4.6 : 4.2;
      const err = Math.abs(
        wrapAngle(
          Math.atan2(target.x - this.pos.x, target.z - this.pos.z) - this.yaw,
        ),
      );
      if (err > 0.45)
        targetSpeed = Math.min(
          targetSpeed,
          Math.sqrt((lat * 26) / Math.max(0.5, err)),
        );
    }

    // Obey the signal heads on the core grid. A red is a full stop with the
    // whole vehicle behind the painted line: the old cap aimed at the junction
    // centre, so drivers stood with their nose inside the trafficked box.
    // The deck is a different storey from the street it crosses, and the heads
    // are placed by x/z alone — a coach 24 m up was being pulled up dead by a
    // light governing the junction underneath it, parking the motorway.
    const sig =
      this.pos.y > 8
        ? null
        : this.traffic.world?.signalAt?.(this.pos.x, this.pos.z, fx, fz);
    const sigKey = sig ? sig.x * 4096 + sig.z : 0;
    if (sigKey !== this._sigKey) {
      this._sigKey = sigKey;
      this._sigHeld = false;
    }
    if (sig && sig.state !== "green") {
      // Run-up left for a vehicle of this length, so a coach clears the line with
      // its front axle the same as a hatchback does.
      const toLine = sig.line - this.halfLength + 0.6;
      if (this._sigHeld) {
        this._lightWait = true;
        targetSpeed = 0;
      } else if (toLine > 1) {
        this._lightWait = true;
        // Straight brake ramp: a distant red asks for more speed than the car can
        // hold anyway, so it changes nothing until the line comes into range, and
        // the stop lands on the line rather than shunting up to it.
        if (sig.state === "red" || toLine < 26)
          targetSpeed = Math.min(targetSpeed, toLine * 0.75);
      } else if (toLine > -1.5 && this.speed < 1.2) {
        // Arrived and halted: parked on the line until the phase turns.
        this._sigHeld = true;
        this._lightWait = true;
        targetSpeed = 0;
      }
      // A driver already rolling over the line committed on the amber and is
      // held to nothing — he clears the crossing instead of freezing in it.
    } else {
      // Released the moment the phase turns, so the tail lights go dark with it
      // rather than staying lit until the next junction resets the latch.
      this._sigHeld = false;
    }

    // hold position behind the player
    const prx = player.pos.x - this.pos.x;
    const prz = player.pos.z - this.pos.z;
    const pAhead = prx * fx + prz * fz;
    const pSide = prx * rx + prz * rz;
    if (
      Math.abs(this.pos.y - (player.y || 0)) < 3.5 &&
      pAhead > 0 &&
      pAhead < 18 &&
      Math.abs(pSide) < 3.4
    ) {
      targetSpeed = Math.min(targetSpeed, Math.max(0, pAhead - 7) * 1.4);
    }

    // keep distance from other traffic
    this._oncoming = false;
    let crossing = false;
    for (const other of cars) {
      if (other === this) continue;
      const dx = other.pos.x - this.pos.x;
      const dz = other.pos.z - this.pos.z;
      // One multiply-based reject ahead of everything else: this loop is the
      // only O(N²) in the street AI, and almost none of the pairs in it are
      // anywhere near each other. The old order paid two projections and a
      // height compare for all of them.
      const nose = this.halfLength + other.halfLength;
      const headway = nose + 3.0;
      const reach = headway + 11;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (Math.abs(other.pos.y - this.pos.y) > 3.5) continue;
      const ahead = dx * fx + dz * fz;
      const side = dx * rx + dz * rz;
      // The body-aware gap. A fixed six metres between the centres of two
      // vehicles was the last deep overlap the audit found, and it is the only
      // kind that a give-way rule cannot answer: coach behind coach, same
      // heading, each one convinced it is holding its distance while six metres
      // is shorter than the two bodies. The corridor reaches as far as that gap
      // plus the braking sightline, so a long vehicle starts easing while it
      // still has room. The lateral band stays narrow on purpose — widen it by
      // the body widths and a driver brakes for the coach in the next lane.
      if (ahead > 0 && ahead < reach && Math.abs(side) < 2.6) {
        const limit = Math.max(0, other.speed - 0.5);
        if (limit < targetSpeed)
          targetSpeed = Math.min(
            targetSpeed,
            limit,
            Math.max(0, ahead - headway) * 1.2,
          );
        if (ahead < headway + 3 && other.speed < 1) this._blocked = true;
      }
      // A driver in the opposite lane, close enough to matter. Traffic that is
      // edding out to pass a stationary car has to know this: pulling towards
      // the centre line in front of an oncoming coach is how two bodies ended up
      // inside each other, stopped, at one spot for the rest of the session.
      if (
        ahead > -22 &&
        ahead < 16 &&
        Math.abs(side) < 6 &&
        Math.sin(other.yaw) * fx + Math.cos(other.yaw) * fz < -0.6
      ) {
        this._oncoming = true;
      }
      // A stationary car dead ahead is not a red light: after a couple of
      // seconds the driver starts edding out towards the centre line to pass it,
      // and comes back in once the lane clears.
      if (
        ahead > 0 &&
        ahead < headway + 5 &&
        Math.abs(side) < 2.6 &&
        other.speed < 1
      ) {
        this._held += dt;
        if (this._held > 2.5) this._push = Math.min(1, this._push + dt * 0.5);
      }
      // The corridor above is a lane, and a lane is a rectangle: it answers
      // nothing about a car that is crossing it. That shape is the whole of the
      // reported jam — drivers sitting nose-into-side on a crossing, neither one
      // of them ahead of the other, so neither one of them braked, and both of
      // them stayed there with their bodies touching for twenty seconds.
      // Priority to the right decides it: the driver who has the other on his
      // right gives way, and exactly one of the two moves.
      const cross = Math.abs(Math.sin(other.yaw - this.yaw));
      if (
        cross > 0.62 &&
        side > 0.4 &&
        ahead > -1.5 &&
        ahead < 9 + other.halfReach &&
        side < 3.4 + other.halfReach
      ) {
        crossing = true;
        if (this._giving < 2.5) {
          const limit = Math.max(0, (ahead - 2.5) * 1.8);
          if (limit < targetSpeed) targetSpeed = Math.min(targetSpeed, limit);
          if (ahead < 6.5) this._blocked = true;
        }
      }
    }
    // Give way, but not forever. Two cars each waiting for the other to be
    // polite is the same jam with a better excuse, so after two and a half
    // seconds stopped in favour of someone the driver takes the gap and, still
    // held there, re-plans out of the crossing rather than around it.
    this._giving = crossing && this.speed < 1 ? this._giving + dt : 0;
    if (this._giving > 2.5) this.stuck = Math.max(this.stuck, 4.6);
    if (!this._blocked) {
      this._held = Math.max(0, this._held - dt * 2);
      this._push = Math.max(0, this._push - dt * 0.4);
    }
    // Overtaking waits for the road to clear, it does not argue with it. Edding
    // out towards the centre line is how two drivers end up inside each other
    // head on, so a driver with someone coming does not start the move.
    if (this._oncoming) this._push = 0;

    // A driver held on the line has a foot on the pedal even though nothing is
    // decelerating, so the tail lights stay lit for the whole red phase.
    this._braking = targetSpeed < this.speed - 0.6 || this._sigHeld;
    if (this.speed > targetSpeed) {
      this.speed = Math.max(targetSpeed, this.speed - 10 * dt);
    } else {
      this.speed = Math.min(targetSpeed, this.speed + 4.5 * dt);
    }

    const desiredYaw = Math.atan2(target.x - this.pos.x, target.z - this.pos.z);
    const diff = wrapAngle(desiredYaw - this.yaw);
    // A road wheel only turns so far, and it is wound onto the lock rather than
    // snapped to it: the bus has the least angle of the three and all of them
    // take a second to build the line, which is what the old instant clamp gave
    // away.
    const maxSteer = this._maxSteer;
    const steerWanted = clamp(diff * 1.5, -maxSteer, maxSteer);
    const steerRate = (maxSteer / 0.32) * dt;
    this.steer += clamp(steerWanted - this.steer, -steerRate, steerRate);
    // A fixed wheelbase turns on a radius, so the yaw rate is speed over
    // wheelbase times the tangent of the lock actually held: a parked car
    // cannot swivel on the spot and a fast one has to sweep wide. The small
    // allowance lets a car aimed the wrong way creep back onto line, but it is
    // faded out under a rolling crawl — a stationary coach with the wheels on
    // full lock was rotating its own length per second on the crossing.
    const grip = clamp(this.speed / 3.5, 0, 1);
    // Two ceilings on how fast the nose may swing, and the wheel's own geometry
    // is only one of them. Radius equals speed over yaw rate, so the flat 1.25
    // rad/s cap let a car doing 60 kph turn on a thirteen-metre circle — tighter
    // than the junction it was aiming at. It swung around the node, never fell
    // inside the pass radius, and lapped it. The grip ceiling is the same
    // 4.2 m/s² the corner-speed cap is built from, so the two agree, and the
    // error ceiling stops the swing while the aim point is still in front.
    const lat = this.kind === "bus" ? 3.0 : this.kind === "moto" ? 4.6 : 4.2;
    const geoRate =
      (this.speed / Math.max(2.4, this.wheelbase)) *
        Math.tan(Math.abs(this.steer)) +
      0.12 * grip;
    const yawRate = Math.min(
      geoRate,
      lat / Math.max(2.5, this.speed),
      Math.abs(diff) * 2.4,
    );
    this.yaw = wrapAngle(
      this.yaw + Math.sign(diff) * Math.min(yawRate, 1.25) * dt,
    );

    // Move and collide in steps no longer than the body's own front overhang.
    // The far-traffic tick runs at a sixth of a second and a van covering it
    // moves eleven metres, which is more than any wall in this city is thick, so
    // the single test at the end of the frame only ever saw the far side of the
    // facade and reported nothing to correct. Every step now collides where the
    // body actually is, which is what stops a car arriving inside a building.
    const travel = this.speed > 0.02 ? this.speed * dt : 0;
    const sub = Math.min(8, Math.max(1, Math.ceil(travel / 1.6)));
    let scraped = false;
    const world = this.traffic.world;
    for (let s = 0; s < sub; s++) {
      if (travel > 0) {
        this.pos.x += Math.sin(this.yaw) * (travel / sub);
        this.pos.z += Math.cos(this.yaw) * (travel / sub);
      }
      const span = world?.bridgeAt(this.pos.x, this.pos.z);
      this.pos.x = clamp(this.pos.x, -1260, span ? span.maxX - 3 : 1100);
      this.pos.z = clamp(this.pos.z, -1260, 1260);
      if (!world) continue;
      const h = world.groundHeightAt(this.pos.x, this.pos.z, this.pos.y);
      this.pos.y += clamp(h - this.pos.y, (-34 * dt) / sub, (34 * dt) / sub);
      if (this._collideWorld(1.15)) {
        scraped = true;
        break;
      }
    }
    if (scraped) {
      this.speed *= 0.45;
      this.stuck += dt;
    }

    if (world) {
      // The spine road is elevated through downtown and the harbour spans are
      // ramps, so a vehicle has to ride them instead of driving through the
      // deck at sea level. groundHeightAt answers with the surface this car can
      // still reach from its own height, which walks it up a ramp one step per
      // frame and keeps it under the deck when it is on the street below.
      if (this.pos.y < 0) this.pos.y = 0;
      const ahead = world.groundHeightAt(
        this.pos.x + fx * 5,
        this.pos.z + fz * 5,
        this.pos.y,
      );
      const slope = -Math.atan2(ahead - this.pos.y, 5);
      this.pitch +=
        (clamp(slope, -0.5, 0.5) - this.pitch) * Math.min(1, 9 * dt);
    }

    // recover cars that get wedged (waiting on a red light is not wedged).
    // Being held by another car used to excuse the timer forever, which is how
    // a knot of drivers stayed parked across a junction for the rest of the
    // session: it now only buys them a longer fuse, and the recovery pushes out
    // into the clear half of the road as well as re-planning. A bus working the
    // terminal is on a timetable, not wedged.
    if ((this.speed < 0.35 || stalled) && !this._lightWait && !this.service)
      this.stuck += dt;
    else if (!this.service && !stalled) this.stuck = 0;
    if (!this.service && this.stuck > (this._blocked ? 9 : 4.5)) {
      this.stuck = 0;
      this._held = 0;
      this._push = 1;
      // A driver that is being held by the street itself, and not by another
      // car, must not be handed the same plan back: the nav graph is laid out
      // from the street plan and knows nothing about what the city built on top
      // of it, so a corner can exist on the deck above and be a bridge slab at
      // the height of the wheel. That is the coach standing at two km/h against
      // the side of the span for the whole session, holding the lane behind it.
      if (this._nodeAheadBlocked()) {
        const node = this.route[this.idx];
        this._avoidX = node.x;
        this._avoidZ = node.z;
        this._avoidT = 40;
      }
      this.retarget();
    }

    // A driver between two crossings changes its heading by a few tenths of a
    // radian. One that has swung through most of a circle without passing
    // anything is lapping its own aim point, which is the shape the traffic used
    // to draw at the mouth of the bridge, so it re-plans from where it stands.
    let turn = this.yaw - this._yawSeen;
    if (turn > Math.PI) turn -= 2 * Math.PI;
    else if (turn < -Math.PI) turn += 2 * Math.PI;
    this._yawSeen = this.yaw;
    if (this.idx !== this._idxSeen) {
      this._idxSeen = this.idx;
      this._orbit = 0;
    } else this._orbit += Math.abs(turn);
    if (!this.service && this._orbit > 3.2) {
      this._orbit = 0;
      this._held = 0;
      this.retarget();
    }

    this._animate(dt);
  }

  _isRing() {
    return Math.abs(this.pos.x) > 960 || Math.abs(this.pos.z) > 960;
  }

  _animate(dt) {
    this.wheelSpin += (this.speed / this.wheelR) * dt;
    for (const w of this.visual.wheels) {
      w.spin.rotation.z = -this.wheelSpin;
      if (w.front) w.steer.rotation.y = this.steer;
    }
    this.root.position.set(this.pos.x, this.pos.y, this.pos.z);
    this.root.rotation.y = this.yaw;
    this.root.rotation.x = this.pitch;
    const tail = this.visual.materials.tail;
    if (tail) {
      const glow = 0.5 + this.traffic.night * 1.1 + (this._braking ? 3.2 : 0);
      tail.emissiveIntensity =
        glow * (this.traffic.world && this.traffic.world.raceMode ? 0.1 : 1);
    }
  }

  // Impact feed for the traffic body: velocity in the car's own frame is added
  // to a knock impulse that slides the car off its route, while the spin value
  // twists it around the yaw axis.
  applyKnock(vx, vz, spin) {
    this.knock.vx += vx;
    this.knock.vz += vz;
    let sp = Math.hypot(this.knock.vx, this.knock.vz);
    if (sp > 26) {
      const k = 26 / sp;
      this.knock.vx *= k;
      this.knock.vz *= k;
      sp = 26;
    }
    this.knockSpin = clamp(this.knockSpin + spin, -2.6, 2.6);
    this.knockT = 1.4;
    if (this.kind === "moto" && sp > 4 && !this.fallen) {
      const side =
        this.knock.vx * Math.cos(this.yaw) - this.knock.vz * Math.sin(this.yaw);
      this.fallen = true;
      this.fallT = 0;
      this.fallSign = side > 0 ? -1 : 1;
      this.speed = 0;
    }
  }

  // The one piece of city geometry this vehicle may be inside of. A bus only
  // gets it while it is working the terminal, so a fleet bus that has been
  // released back onto the street is as blocked as every other car.
  _gatePass() {
    return this.kind === "bus" && this.service ? "bus-gate" : undefined;
  }

  // Push this body out of whatever static geometry it has entered and say
  // whether anything moved. collideCircle only answers with an impact when the
  // caller hands it a velocity to correct, and a traffic car's velocity lives in
  // the driver model as a scalar along its own nose, so there is nothing to
  // hand over. Reading the return value alone meant the correction was thrown
  // away every frame and every car in the city drove straight through buildings,
  // terminals and airport fences. The contact has to be read off the position.
  // Can this driver reach the corner it is aimed at at all? Four probes down
  // the straight line from the body to the node answer that, and they are only
  // run by the stuck recovery — never per frame — because the nav graph plans
  // from the street layout and the city puts decks, fences and towers on top of
  // it. A node that only exists on the span above reads as a crossroads here
  // and as a wall from the seat of a street-level car.
  _nodeAheadBlocked() {
    const world = this.traffic.world;
    const node = this.route[this.idx];
    if (!world || !node) return false;
    const y = (this.pos.y || 0) + 0.6;
    const r = Math.max(1.2, this.halfWidth);
    const p = this._probe;
    for (let k = 1; k <= 4; k++) {
      const t = k / 4;
      const sx = this.pos.x + (node.x - this.pos.x) * t;
      const sz = this.pos.z + (node.z - this.pos.z) * t;
      p.x = sx;
      p.z = sz;
      world.collideCircle(
        p,
        r,
        null,
        y,
        this._gatePass(),
        this.kind === "bus" ? 3.5 : 1.5,
      );
      if (Math.abs(p.x - sx) > 0.35 || Math.abs(p.z - sz) > 0.35) return true;
    }
    return false;
  }

  _collideWorld(radius) {
    const probe = this._probe;
    const fx = Math.sin(this.yaw),
      fz = Math.cos(this.yaw);
    const extent = Math.max(0, this.halfLength - radius);
    let moved = false;
    for (let i = 0; i < 3; i++) {
      const off = i === 0 ? extent : i === 1 ? -extent : 0;
      const x = this.pos.x + fx * off,
        z = this.pos.z + fz * off;
      probe.x = x;
      probe.z = z;
      this.traffic.world.collideCircle(
        probe,
        radius,
        null,
        this.pos.y + 0.6,
        this._gatePass(),
        this.kind === "bus" ? 3.5 : this.kind === "van" ? 2.45 : 1.5,
      );
      const dx = probe.x - x,
        dz = probe.z - z;
      if (Math.abs(dx) > 1e-4 || Math.abs(dz) > 1e-4) {
        moved = true;
        this.pos.x += dx;
        this.pos.z += dz;
      }
    }
    return moved;
  }

  _integrateKnock(dt) {
    const k = this.knock;
    if (k.vx !== 0 || k.vz !== 0) {
      this.pos.x += k.vx * dt;
      this.pos.z += k.vz * dt;
      const drag = Math.exp(-2.8 * dt);
      k.vx *= drag;
      k.vz *= drag;
      if (Math.abs(k.vx) < 0.03) k.vx = 0;
      if (Math.abs(k.vz) < 0.03) k.vz = 0;
      const span = this.traffic.world?.bridgeAt(this.pos.x, this.pos.z);
      this.pos.x = clamp(this.pos.x, -1260, span ? span.maxX - 3 : 1100);
      this.pos.z = clamp(this.pos.z, -1260, 1260);
      if (this.traffic.world && this._collideWorld(1.15)) {
        k.vx *= 0.2;
        k.vz *= 0.2;
      }
    }
    if (this.knockSpin !== 0) {
      this.yaw = wrapAngle(this.yaw + this.knockSpin * dt);
      this.knockSpin *= Math.exp(-3.6 * dt);
      if (Math.abs(this.knockSpin) < 0.02) this.knockSpin = 0;
    }
    if (this.knockT > 0) {
      this.knockT -= dt;
      if (
        this.knockT <= 0 &&
        this.maxSpeed > 0 &&
        !this.fallen &&
        Math.hypot(k.vx, k.vz) < 2.5
      ) {
        this.retarget();
      }
    }
    if (this.fallen) {
      this.fallT += dt;
      if (this.fallT > 2.6) {
        this.fallen = false;
        this.leanTarget = 0;
        this.retarget();
      }
    }
    const lateral = k.vx * Math.cos(this.yaw) - k.vz * Math.sin(this.yaw);
    this.leanTarget = this.fallen
      ? this.fallSign * 1.24
      : clamp(-lateral * 0.032, -0.1, 0.1);
    this.lean +=
      (this.leanTarget - this.lean) *
      (1 - Math.exp(-(this.fallen ? 7 : 10) * dt));
    this._knockCd = Math.max(0, this._knockCd - dt);
    this.root.position.set(this.pos.x, this.pos.y, this.pos.z);
    this.root.rotation.y = this.yaw;
    this.root.rotation.x = this.pitch;
    this.visual.root.rotation.z = this.lean;
  }

  setNight(n) {
    const mats = this.visual.materials;
    // Same lamp budget as the player's car. These used to run at nearly four
    // times its emissive, so every NPC bloom-flared on the night sky and the
    // whole street glowed; and the rear lamps have to obey the race suppression
    // here too, because this call lands after _animate and was overwriting it.
    if (mats.head) mats.head.emissiveIntensity = 0.8 + n * 0.9;
    const dim = this.traffic.world && this.traffic.world.raceMode ? 0.1 : 1;
    if (mats.tail) mats.tail.emissiveIntensity = (0.4 + n * 0.7) * dim;
  }

  dispose() {
    this.traffic.scene.remove(this.root);
    disposeCarModel(this.visual);
  }
}

export class Traffic {
  constructor(scene, graph, opts = {}) {
    this.scene = scene;
    this.graph = graph;
    this.world = opts.world || null;
    this.effects = opts.effects || null;
    this.rnd = mulberry32(90421);
    this.night = 0;
    this.cars = [];
    this.parked = [];
    this._retired = [];
    this._retireHandle = null;
    this._retireIdle = false;
    this.count = opts.count ?? 16;
    this._avoid = opts.avoid || null;
    // The live race course, set by the game while an event runs. Its corridor
    // streets are closed to traffic routing and any car caught on them is moved
    // off, so the racers never meet street traffic on the course.
    this.race = null;
    this._raceWas = null;
    this._raceBounds = null;
    this._edgeBlocked = (a, b) => {
      const r = this.race;
      return !!r && r.closedToTraffic((a.x + b.x) * 0.5, (a.z + b.z) * 0.5);
    };
    this._densityTimer = 0;
    this._densityDt = 0;
    // Positions every driver is looking at, refilled each update: the LOD radius
    // and the density pass are measured against the closest one.
    this._focus = [];
    this._lodR = CULL_R;
    // Tyres and contact shadows for the whole street: one instanced draw per tyre
    // size and one per shadow opacity, instead of a mesh per wheel per car.
    this._fleet = new FleetInstances(scene, (opts.count ?? 16) * 2 + 16);
    // Standing buses in the terminal's berths plus the two independent cadences.
    // The first of each is seeded a few minutes in so the pattern is visible
    // without a quarter of an hour of idling at the gate.
    this._bays = BUS_SERVICE.bays.map((p) => ({
      x: p.x,
      z: p.z,
      route: p.route,
      dest: p.dest,
      to: p.to,
      bus: null,
    }));
    this._serviceGate =
      (this.world?.airfieldGates || []).find((g) => g.service) || null;
    this.busTimetable = {
      outEvery: BUS_SERVICE.outEvery,
      inEvery: BUS_SERVICE.inEvery,
      outIn: 120,
      inIn: 300,
      out: 0,
      in: 0,
    };
    this._boardT = 1;
    this._spawnPending = 0;
    this._spawnCars();
    this._spawnParked();
    this.world?.setDepartureBoard?.(this._boardRows(), this.busTimetable.inIn);
  }

  // Re-target the live population when the quality preset changes. Cars above
  // the new target are dropped starting from the ones farthest from any driver,
  // so the streets in view stay busy while the frame gets lighter. Standing
  // terminal buses are service cars and are never culled by this.
  setCount(n) {
    this.count = Math.max(0, n | 0);
    while (this.cars.length > this.count) {
      const focus = this._focus.length ? this._focus[0] : this._avoid;
      let worst = -1;
      let worstD = -1;
      for (let i = 0; i < this.cars.length; i++) {
        const car = this.cars[i];
        if (car.service) continue;
        const d = focus
          ? Math.hypot(car.pos.x - focus.x, car.pos.z - focus.z)
          : 0;
        if (d > worstD) {
          worstD = d;
          worst = i;
        }
      }
      if (worst < 0) break;
      const [car] = this.cars.splice(worst, 1);
      this._retire(car);
    }
    // Raising the target (a step up in quality, or braking out of a speed
    // tier) has to actually repopulate the streets, not just lift the ceiling
    // for the density recycler. Building six to ten vehicle models in one
    // driving frame is a multi-millisecond hitch, so remember the deficit and
    // let update() add one car per traffic tick instead.
    this._spawnPending = Math.max(0, this.count - this.cars.length);
  }

  // Top the street up gradually after a runtime count increase. One new
  // TrafficCar per fixed traffic tick spreads the model build and route search
  // over several frames instead of concentrating them in the slow frame.
  _topUpCars() {
    if (!(this._spawnPending > 0) || this.cars.length >= this.count) return;
    const before = this.cars.length;
    this._spawnCars(1);
    const added = this.cars.length - before;
    if (added > 0)
      this._spawnPending = Math.max(0, this._spawnPending - added);
  }

  _scheduleRetire() {
    if (this._retireHandle !== null || !this._retired.length) return;
    const flush = () => {
      this._retireHandle = null;
      this._retireIdle = false;
      const batch = this._retired.splice(0, 2);
      for (const retired of batch) retired.dispose();
      this._scheduleRetire();
    };
    if (typeof requestIdleCallback === "function") {
      this._retireIdle = true;
      this._retireHandle = requestIdleCallback(flush, { timeout: 1000 });
    } else {
      this._retireHandle = setTimeout(flush, 0);
    }
  }

  _retire(car) {
    car.root.visible = false;
    this._retired.push(car);
    this._scheduleRetire();
  }

  _pick(defs) {
    const id = defs[(this.rnd() * defs.length) | 0];
    if (id === "bus") return BUS_DEF;
    if (id === "coach") return COACH_DEF;
    if (id === "van") return VAN_DEF;
    if (id === "moto") return MOTO_DEF;
    return CAR_BY_ID[id] || CAR_BY_ID.sp320;
  }

  _cosmetic() {
    return {
      paint: PAINTS[(this.rnd() * PAINTS.length) | 0],
      finish: this.rnd() < 0.35 ? "matte" : "metallic",
      rimStyle: "sport",
    };
  }

  _tooClose(x, z, list) {
    if (this._avoid && Math.hypot(x - this._avoid.x, z - this._avoid.z) < 55)
      return true;
    for (const c of list) {
      if (Math.hypot(x - c.pos.x, z - c.pos.z) < 24) return true;
    }
    return false;
  }

  // One uniformly random crossing as a destination is how a driver ended up
  // driving laps of its own neighbourhood: the goal was so often a block away
  // that the whole route was four junctions, and finishing it handed the driver
  // another draw at the same corner. Keep drawing until the draw is worth a
  // trip across town, and fall back on the far side of the map rather than
  // repeat the short hop.
  _farNode(from, x, z) {
    const list = this.graph.list;
    let best = null;
    let bestD = -1;
    for (let i = 0; i < 14; i++) {
      const n = list[(this.rnd() * list.length) | 0];
      if (n.lvl || n === from || !n.edges.length) continue;
      if (this.race && this.race.closedToTraffic(n.x, n.z)) continue;
      const d = Math.hypot(n.x - x, n.z - z);
      if (d < 280) continue;
      if (d > bestD) {
        bestD = d;
        best = n;
      }
    }
    if (best) return best;
    const sx = x > 0 ? -1 : 1;
    const sz = z > 0 ? -1 : 1;
    let alt = null;
    let altScore = -Infinity;
    for (const n of list) {
      if (n.lvl || n === from || !n.edges.length) continue;
      if (this.race && this.race.closedToTraffic(n.x, n.z)) continue;
      const s = -(n.x * sx + n.z * sz);
      if (s > altScore) {
        altScore = s;
        alt = n;
      }
    }
    return alt || from;
  }

  _spawnCars(limit = this.count) {
    const nodes = this.graph.list;
    let guard = 0;
    let added = 0;
    while (
      this.cars.length < this.count &&
      added < limit &&
      guard++ < this.count * 30
    ) {
      const node = nodes[(this.rnd() * nodes.length) | 0];
      const edges = node.edges;
      // Only the street level takes new cars: a deck node's plan position is the
      // asphalt 26 m below the viaduct, so a car dropped there would be given a
      // route on a bridge it is standing underneath.
      if (node.lvl || !edges.length) continue;
      if (this.race && this.race.closedToTraffic(node.x, node.z)) continue;
      const edge = edges[(this.rnd() * edges.length) | 0];
      const dx = edge.node.x - node.x;
      const dz = edge.node.z - node.z;
      const len = Math.hypot(dx, dz) || 1;
      const yaw = Math.atan2(dx / len, dz / len);
      // A new car is dropped into the lane it intends to keep, not into the
      // shared centre one it would then have to steer out of.
      const off = this.rnd() < 0.5 ? LANE : LANE_B;
      const x = node.x + (dz / len) * off;
      const z = node.z - (dx / len) * off;
      if (this._tooClose(x, z, this.cars)) continue;
      const def = this._pick(TRAFFIC_DEFS);
      const car = new TrafficCar(this, def, this._cosmetic(), x, z, yaw, off);
      car.startRoute(node, edge.node);
      car.speed = car.maxSpeed * 0.7;
      this.cars.push(car);
      added++;
    }
  }

  _spawnParked() {
    const cx = -480,
      cz = 480;
    const rowA = [0, 1, 3, 5];
    const rowB = [0, 2, 4, 5];
    for (const idx of rowA) {
      const def = this._pick(TRAFFIC_DEFS);
      this.parked.push(this._park(def, cx - 40 + idx * 16, cz + 46, Math.PI));
    }
    for (const idx of rowB) {
      const def = this._pick(TRAFFIC_DEFS);
      this.parked.push(this._park(def, cx - 40 + idx * 16, cz - 46, 0));
    }
    // a few cars on the waterfront promenade
    this.parked.push(
      this._park(this._pick(TRAFFIC_DEFS), 1040, 320, Math.PI / 2),
    );
    this.parked.push(
      this._park(this._pick(TRAFFIC_DEFS), 1040, 290, Math.PI / 2),
    );
    // the terminal's layover stands, each in its own spur and nose-out onto the
    // gate lane, ready for its turn on the timetable
    for (const bay of this._bays) {
      const car = this._park(BUS_DEF, bay.x, bay.z, Math.PI);
      car.service = "bay";
      bay.bus = car;
      this.parked.push(car);
    }
  }

  _park(def, x, z, yaw) {
    const car = new TrafficCar(this, def, this._cosmetic(), x, z, yaw);
    car.maxSpeed = 0;
    car.speed = 0;
    car.route = [];
    return car;
  }

  // ── scheduled buses ───────────────────────────────────────
  _updateBusTimetable(dt) {
    const tt = this.busTimetable;
    tt.outIn -= dt;
    tt.inIn -= dt;
    if (tt.outIn <= 0) {
      tt.outIn = tt.outEvery;
      if (this._busDepart()) tt.out++;
    }
    if (tt.inIn <= 0) {
      tt.inIn = tt.inEvery;
      if (this._busArrive()) tt.in++;
    }
    this._watchServiceBuses(dt);
    // The terminal's departures board is a live readout of the cadence above,
    // redrawn once a second because every figure on it counts down in seconds.
    this._boardT -= dt;
    if (this._boardT <= 0) {
      this._boardT = 1;
      this.world?.setDepartureBoard?.(this._boardRows(), Math.max(0, tt.inIn));
    }
  }

  // The next four dispatches. The timetable works the berths in order and only
  // the occupied ones, so the board names the bus that will actually run rather
  // than a fixed list that would drift out of step with the traffic.
  _boardRows() {
    const tt = this.busTimetable;
    const held = [];
    this._bays.forEach((b, i) => {
      if (b.bus) held.push({ b, i });
    });
    const pool = held.length ? held : this._bays.map((b, i) => ({ b, i }));
    const rows = [];
    for (let k = 0; k < 4; k++) {
      const e = pool[k % pool.length];
      rows.push({
        bay: e.i + 1,
        route: e.b.route,
        dest: e.b.dest,
        due: Math.max(0, tt.outIn) + k * tt.outEvery,
        status: k === 0 ? "BOARDING" : "ON TIME",
      });
    }
    return rows;
  }

  // The guard cabin raises the leaves for its own fleet; the decay lives in
  // city.js so the gate closes on its own once a run is over.
  _holdGate(seconds) {
    const g = this._serviceGate;
    if (g && seconds > g.holdOpen) g.holdOpen = seconds;
  }

  // A berth bus pulls out nose-first; when the berths have all been dispatched,
  // the farthest loose bus is stood in an empty berth to work the run, the same
  // way the density pass recycles a vehicle that has driven out of sight.
  _busDepart() {
    const S = BUS_SERVICE;
    let bay = this._bays.find((b) => b.bus);
    let car = bay && bay.bus;
    if (!car) {
      car = this._recallBus();
      if (!car) return false;
      bay = this._bays.find((b) => !b.bus);
      if (!bay) return false;
      const i = this.cars.indexOf(car);
      if (i >= 0) this.cars.splice(i, 1);
      car.pos.set(bay.x, car.pos.y, bay.z);
      car.yaw = Math.PI;
      car.speed = 0;
      car.steer = 0;
      car.stuck = 0;
      car.root.position.copy(car.pos);
      car.root.rotation.y = car.yaw;
    } else {
      bay.bus = null;
      const i = this.parked.indexOf(car);
      if (i >= 0) this.parked.splice(i, 1);
    }

    car.service = "run";
    car._serviceT = 0;
    car.maxSpeed = 9 + this.rnd() * 2;
    const join = this.graph.nearest(S.mouth.x, S.mouth.z, 0);
    // The run goes to the town painted above the bay, not simply to whatever is
    // farthest from the gate: the departures board promised this destination and
    // a bus that drives out of it has to be followable to it on the map.
    const dest = bay.to || { x: S.mouth.x, z: S.mouth.z };
    const goal =
      this.graph.nearest(dest.x, dest.z, 0) ||
      this._farNode(join, S.mouth.x, S.mouth.z);
    const path = this.graph.shortest(join, goal) || [join, goal];
    car.destName = bay.dest;
    car._setRoute([
      { x: bay.x, z: bay.z },
      // Down the spur and onto the gate lane, then a straight run at the leaves.
      // The turn is wound up one turning-radius before the lane and completed on
      // the lane itself: started at the corner it carried the bus 8.5 m past z
      // -480, which is exactly the width of the mouth, so the bus stood with its
      // nose against the gate jamb one metre outside the opening. A service bus
      // is exempt from the stuck recovery, so it sat there until the five-minute
      // clock handed it back to the street as ordinary traffic.
      { x: bay.x, z: S.lane + S.turn },
      { x: bay.x - S.turn, z: S.lane },
      S.gate,
      S.mouth,
      ...path.map((n) => ({ x: n.x, z: n.z })),
    ]);
    this.cars.push(car);
    return true;
  }

  _recallBus() {
    let best = null;
    let bestD = 300;
    for (const c of this.cars) {
      if (c.kind !== "bus" || c.service) continue;
      const d = Math.hypot(c.pos.x + 480, c.pos.z + 480);
      if (d > bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }

  // A service bus stands in from the street: it crosses the check-in squares and
  // the gate under a held-open leaf, runs the lane east to the turnaround that
  // serves its stand, and brakes down the spur into it.
  _busArrive() {
    const bay = this._bays.find((b) => !b.bus);
    if (!bay) return false;
    const S = BUS_SERVICE;
    const car = new TrafficCar(
      this,
      BUS_DEF,
      this._cosmetic(),
      S.mouth.x,
      S.mouth.z,
      Math.PI / 2,
    );
    car.service = "in";
    car.bay = bay;
    car._serviceT = 0;
    car.maxSpeed = 9 + this.rnd() * 2;
    car.speed = 6;
    car._setRoute([
      S.mouth,
      S.gate,
      S.apron,
      { x: bay.x + S.back, z: S.lane },
      { x: bay.x + S.back, z: S.row },
      { x: bay.x, z: S.row },
      { x: bay.x, z: bay.z },
      // and eight metres past it: a driver that reaches the last point of its
      // route hands itself back to the street graph, and a bus counts as having
      // passed a node ten metres before it is on it — so the run has to carry on
      // through the place the bus is meant to stop in.
      { x: bay.x, z: bay.z - 8 },
    ]);
    this.cars.push(car);
    return true;
  }

  // An inbound run ends in a stand, not on the street: the bus is walked down its
  // spur at a crawl and then taken off the live list into the parked set, where the
  // density pass will not reach it. The check runs one frame ahead of the driver
  // because a bus that reaches the end of its route retargets itself onto the
  // street graph and drives away from the stand it came for.
  _watchServiceBuses(dt) {
    const gate = this._serviceGate;
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const car = this.cars[i];
      if (!car.service) continue;
      car._serviceT += dt;
      if (gate) {
        // The leaves retract for a bus that is actually standing at the crossing
        // and for nothing else. A fixed hold after the dispatch left the gate open
        // for a minute at a time, which told every driver on the street that the
        // terminal was a shortcut — and the collider behind the leaves never
        // lifts, so that invitation was an invisible wall.
        const dg = Math.hypot(car.pos.x - gate.x, car.pos.z - gate.z);
        if (dg < 24) this._holdGate(1.2);
      }
      const away = Math.hypot(car.pos.x + 480, car.pos.z + 480);
      if (car.service === "run") {
        // clear of the apron and it is just another bus on the street again. The
        // clock is the backstop: a run that has not left after five minutes is
        // circling something, and a bus stuck holding the gate open is worse.
        if (away > 120 || car._serviceT > 300) car.service = null;
        continue;
      }
      if (car.service !== "in") continue;
      const bay = car.bay;
      const d = Math.hypot(car.pos.x - bay.x, car.pos.z - bay.z);
      // Walk it in rather than stopping it short: a bus that has its speed target
      // taken away 14 m from the stand parks in the spur and then cannot be caught
      // by the roll-up test, so it holds the apron open forever.
      if (d < 14 && car.maxSpeed > 2.4) car.maxSpeed = 2.4;
      if ((away > 40 && car._serviceT > 240) || car._serviceT > 420) {
        // never made the gate: let it live as ordinary traffic rather than hover on
        // a stand it cannot reach
        car.service = null;
        car.bay = null;
        car.maxSpeed = 9 + this.rnd() * 2;
        car.retarget();
        continue;
      }
      if (d < 6 || (car.speed < 0.5 && d < 10)) {
        this.cars.splice(i, 1);
        car.speed = 0;
        car.route = [];
        car.steer = 0;
        car.pos.set(bay.x, car.pos.y, bay.z);
        car.yaw = Math.PI;
        car.root.position.copy(car.pos);
        car.root.rotation.y = car.yaw;
        car.service = "bay";
        car.bay = null;
        bay.bus = car;
        this.parked.push(car);
      }
    }
  }

  setNight(n) {
    if (Math.abs(n - this.night) < 0.02) return;
    this.night = n;
    for (const c of this.cars) c.setNight(n);
    for (const c of this.parked) c.setNight(n);
  }

  _ensureDensity() {
    const focus = this._focus;
    if (!focus.length) return;
    this._densityTimer -= this._densityDt;
    if (this._densityTimer > 0) return;
    this._densityTimer = 1.5;

    let near = 0;
    let farthest = null;
    let farDist = 0;
    for (const car of this.cars) {
      const d = Math.sqrt(this._focusD2(car.pos));
      if (d < 460) near++;
      // A bus working the terminal is stood in a berth and driven out of it, so
      // the recycle must not grab one mid-maneuver and drop it on a random street.
      if (car.service) continue;
      if (d > farDist) {
        farDist = d;
        farthest = car;
      }
    }
    if (near >= 4 + focus.length || !farthest || farDist < 650) return;

    const nodes = this.graph.list;
    const home = focus[(this.rnd() * focus.length) | 0];
    for (let tries = 0; tries < 14; tries++) {
      const node = nodes[(this.rnd() * nodes.length) | 0];
      if (node.lvl || !node.edges.length) continue;
      if (this.race && this.race.closedToTraffic(node.x, node.z)) continue;
      const d = Math.hypot(node.x - home.x, node.z - home.z);
      if (d < 230 || d > 520) continue;
      const edge = node.edges[(this.rnd() * node.edges.length) | 0];
      const dx = edge.node.x - node.x;
      const dz = edge.node.z - node.z;
      const len = Math.hypot(dx, dz) || 1;
      const yaw = Math.atan2(dx / len, dz / len);
      const x = node.x + (dz / len) * farthest.laneOff;
      const z = node.z - (dx / len) * farthest.laneOff;
      if (this._tooClose(x, z, this.cars)) continue;
      farthest.pos.set(x, 0, z);
      farthest.yaw = yaw;
      farthest.startRoute(node, edge.node);
      farthest.speed = farthest.maxSpeed * 0.7;
      farthest.root.position.set(x, 0, z);
      farthest.root.rotation.y = yaw;
      break;
    }
  }

  // Nearest street junction that is not on the race road, used to relocate a car
  // caught on the course when the event goes live.
  _offCorridorNode(x, z) {
    const race = this.race;
    let best = null;
    let bestD = Infinity;
    for (const n of this.graph.list) {
      if (n.lvl || !n.edges.length) continue;
      if (race && race.closedToTraffic(n.x, n.z)) continue;
      const d = (n.x - x) * (n.x - x) + (n.z - z) * (n.z - z);
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    return best;
  }

  _clearRaceCorridor() {
    const race = this.race;
    if (!race) return;
    const move = (car, live) => {
      if (car.service) return;
      if (!race.closedToTraffic(car.pos.x, car.pos.z)) return;
      const node = this._offCorridorNode(car.pos.x, car.pos.z);
      if (!node) return;
      // Drop it into a lane on an open street off the node, the same way a new
      // car is spawned, then hand it a fresh route away from the course.
      let edge = null;
      for (const e of node.edges) {
        if (
          !race.closedToTraffic(
            (node.x + e.node.x) * 0.5,
            (node.z + e.node.z) * 0.5,
          )
        ) {
          edge = e;
          break;
        }
      }
      if (!edge) edge = node.edges[0];
      const dx = edge.node.x - node.x;
      const dz = edge.node.z - node.z;
      const len = Math.hypot(dx, dz) || 1;
      const yaw = Math.atan2(dx / len, dz / len);
      const off = car.laneOff || LANE;
      const x = node.x + (dz / len) * off;
      const z = node.z - (dx / len) * off;
      car.pos.set(x, 0, z);
      car.yaw = yaw;
      car.steer = 0;
      car.stuck = 0;
      car._held = 0;
      car._push = 0;
      car.knock.vx = 0;
      car.knock.vz = 0;
      car.knockSpin = 0;
      car.knockT = 0;
      car.root.position.set(x, 0, z);
      car.root.rotation.y = yaw;
      if (live) {
        car.startRoute(node, edge.node);
        car.speed = car.maxSpeed * 0.6;
      }
    };
    for (const c of this.cars) move(c, true);
    for (const c of this.parked) move(c, false);
  }

  update(dt, player, night = this.night, extra = null) {
    this.setNight(night);
    // The instant a course goes live (or is rebuilt for the next event), move
    // any street car already sitting on the race road off it, so the grid is
    // clear before the racers arrive. Routing keeps them off from then on.
    const bounds = this.race ? this.race._blockBounds : null;
    if (this.race !== this._raceWas || bounds !== this._raceBounds) {
      this._raceWas = this.race;
      this._raceBounds = bounds;
      if (this.race) this._clearRaceCorridor();
    }
    this._updateBusTimetable(dt);
    // Every split-screen cell has its own view of the street. Measuring traffic
    // against the host car alone emptied the other drivers' worlds, so the LOD
    // and the density pass now work from the whole field.
    const focus = this._focus;
    focus.length = 0;
    if (player) focus.push(player.pos);
    if (extra) {
      for (const v of extra) focus.push(v.pos);
    }
    this._lodR = Math.max(180, CULL_R - (focus.length - 1) * 45);
    // The same field of drivers is what traffic has to be solid against. Passing
    // only the host car meant a split-screen guest drove straight through a bus
    // that the player would have bounced off, so the guest rows read as cars with
    // no body on them.
    this._setDrivers(player, extra);
    this._densityDt = dt;
    this._routeBudget = 3;
    this._ensureDensity();
    this._topUpCars();
    this._fleet.begin();
    for (const car of this.cars) {
      // Vehicles past the fog line are not drawn, so they can also be stepped
      // at a fraction of the rate instead of every frame.
      const far = this._focusD2(car.pos) > this._lodR * this._lodR;
      if (far) {
        car._farT += dt;
        if (car._farT < FAR_T) continue;
        const step = car._farT;
        // Carry the overshoot instead of zeroing, so the phase survives.
        car._farT = step - FAR_T;
        car.update(step, player, this.cars);
      } else {
        car.update(dt, player, this.cars);
      }
      this._collideDrivers(car);
      car._integrateKnock(dt);
      this._shoveTraffic(car);
      this._cull(car);
    }
    for (const car of this.parked) {
      this._collideDrivers(car);
      car._integrateKnock(dt);
      this._shoveTraffic(car);
      this._cull(car);
    }
    this._separateCars();
    this._fleet.end();
  }

  // Bodies-vs-bodies for the street itself — but only for a real knot. Normal
  // traffic runs close without touching, and the drivers that do meet nose to
  // tail are already slid apart by the lane rule in the keep-distance loop; an
  // earlier version of this pass pushed every pair it could find, and the
  // measurement showed what that buys: the standing queue went from 3.8 s to
  // 100 s and the worst interpenetration went UP, because dragging a car
  // backwards out of a queue just drops it into the next one.
  //
  // So this handles the two cases the lane rule cannot. Stopped bodies that are
  // inside each other — which is what a knock from a player leaves behind — are
  // slid fully apart and have their stuck fuses pushed to the edge so the
  // recovery that re-routes them fires now instead of after another nine seconds
  // of holding the junction. Bodies that are still rolling but more than a
  // vehicle-width deep are the other one: a driver re-planning across a junction
  // can walk straight into a crossing car, and nothing else ever separates a pair
  // where at least one is moving. Those are eased apart over a few frames so the
  // correction reads as a swerve rather than a teleport.
  _separateCars() {
    const cars = this.cars;
    const n = cars.length;
    if (n < 2) return;
    // Sweep and prune on x. Every pair used to be tested — 1540 of them for 56
    // drivers — and a timed pass with nothing in the inner loop but the distance
    // compare still cost 0.35 ms per frame, while the body solver itself added
    // 0.0006 ms. The enumeration was the whole cost, so sorted order and a break
    // as soon as the gap is wider than the biggest car in the fleet.
    let order = this._sepOrder;
    if (!order || order.length < n) order = this._sepOrder = new Array(n);
    let widest = 0;
    for (let i = 0; i < n; i++) {
      const c = cars[i];
      order[i] = c;
      const reach =
        c.halfReach > c.halfLength + 1.1 ? c.halfReach : c.halfLength + 1.1;
      if (reach > widest) widest = reach;
    }
    for (let i = 1; i < n; i++) {
      const c = order[i];
      const cx = c.pos.x;
      let j = i - 1;
      while (j >= 0 && order[j].pos.x > cx) {
        order[j + 1] = order[j];
        j--;
      }
      order[j + 1] = c;
    }
    const bound = widest * 2;
    for (let i = 0; i < n - 1; i++) {
      const a = order[i];
      const ax = a.pos.x;
      for (let k = i + 1; k < n; k++) {
        const b = order[k];
        if (b.pos.x - ax > bound) break;
        if (Math.abs(a.pos.y - b.pos.y) > 3.5) continue;
        const dx = b.pos.x - a.pos.x;
        const dz = b.pos.z - a.pos.z;
        const slowPair = a.speed < 1.2 && b.speed < 1.2;
        // The body's own reach, not its length: a coach and a hatchback sitting
        // nose-to-side are further apart centre-to-centre than the two half-lengths
        // add up to, and the length bound threw those pairs away — which is the
        // majority of the overlaps left in the audit. A rolling pair only matters
        // when it is already a vehicle-width deep, and that needs the boxes to
        // overlap along the lengths, so the tighter bound keeps the expensive test
        // off the pairs that cannot possibly be in trouble.
        const span = slowPair
          ? a.halfReach + b.halfReach
          : a.halfLength + b.halfLength + 2.2;
        if (dx * dx + dz * dz > span * span) continue;
        const hit = obbNormal(
          a.pos.x,
          a.pos.z,
          a.yaw,
          a.halfLength,
          a.halfWidth,
          b.pos.x,
          b.pos.z,
          b.yaw,
          b.halfLength,
          b.halfWidth,
        );
        if (!hit || hit.pen < (slowPair ? 0.2 : 1.0)) continue;
        // Separated along the contact normal rather than the line joining the
        // centres: side to side, bodies come apart sideways, and dragging one
        // backwards down the road just moved the blockage along with it.
        const nx = hit.nx;
        const nz = hit.nz;
        const inv = (hit.pen * (slowPair ? 1 : 0.45)) / (a.mass + b.mass);
        a.pos.x -= nx * inv * b.mass;
        a.pos.z -= nz * inv * b.mass;
        b.pos.x += nx * inv * a.mass;
        b.pos.z += nz * inv * a.mass;
        a.root.position.set(a.pos.x, a.pos.y, a.pos.z);
        b.root.position.set(b.pos.x, b.pos.y, b.pos.z);
        if (slowPair) {
          a.stuck = Math.max(a.stuck, 8.4);
          b.stuck = Math.max(b.stuck, 8.4);
        }
      }
    }
  }

  // Fixed-shape list of every driver traffic solves contact against, rebuilt in
  // place so a split frame costs no allocation. Slot 0 is always the host car.
  _setDrivers(player, extra) {
    const list = this._drivers || (this._drivers = []);
    list.length = 0;
    if (player && player.pos) list.push(player);
    if (extra) {
      for (const v of extra) {
        if (v && v.pos && v !== player) list.push(v);
      }
    }
  }

  // One cheap reject before the SAT test: the loop runs over every car in the
  // LOD bubble times every driver, and almost none of those pairs are touching.
  _collideDrivers(car) {
    const list = this._drivers;
    if (!list) return;
    const reach = car.halfLength + 4.6;
    const reach2 = reach * reach;
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      const dx = car.pos.x - d.pos.x;
      const dz = car.pos.z - d.pos.z;
      if (dx * dx + dz * dz > reach2 || Math.abs(car.pos.y - (d.y || 0)) > 3.5)
        continue;
      this._collidePlayer(car, d);
    }
  }

  // Squared distance to whichever driver is closest.
  _focusD2(pos) {
    let best = Infinity;
    for (const p of this._focus) {
      const dx = pos.x - p.x;
      const dz = pos.z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < best) best = d2;
    }
    return best;
  }

  // Far traffic is a few pixels wide but still costs a draw per part, so hide
  // whole vehicles past a fog-friendly distance and wheels sooner than that.
  _cull(car) {
    const d2 = this._focusD2(car.pos);
    const r = this._lodR;
    const drawn = d2 < r * r;
    car.root.visible = drawn;
    const wheelsVisible = d2 < 150 * 150;
    // The rim is a small cylinder tucked inside the tyre; past ~60 m it is a few
    // occluded pixels, so dropping it there costs nothing visible and saves a
    // draw per wheel on every car in the middle distance. Fleet rims are drawn
    // instanced, so the flag is read by FleetInstances.add instead of a mesh.
    const rimVisible = d2 < 60 * 60;
    car.rimVisible = rimVisible;
    // Past 90 m the accents (lights, trim, chrome, signs) are sub-pixel but each
    // is still a draw, so the body falls back to paint and glass only.
    const detail = d2 < 90 * 90;
    for (const m of car.bodyDetail) m.visible = detail;
    for (const w of car.visual.wheels) {
      w.steer.visible = wheelsVisible;
      if (w.rim) w.rim.visible = rimVisible;
    }
    // A fleet car keeps no tyre mesh and no shadow quad of its own: the cars that
    // are drawn hand their wheel matrices to the fleet, which repeats them on the
    // GPU instead of the renderer issuing a draw per wheel.
    if (drawn) this._fleet.mark(car);
  }

  // Rigid contact between the player's car and a traffic body. Both boxes are
  // modelled as 2D OBBs, the overlap is separated mass-weighted and the closing
  // velocity is turned into a normal impulse with a little restitution. Torque
  // comes from the contact patch, so clipping a corner spins the traffic car.
  _collidePlayer(car, player) {
    const shape = player.def?.shape;
    const phl = (shape?.length ?? 4.4) / 2;
    const phw = (shape?.width ?? 1.9) / 2;
    const hit = obbNormal(
      car.pos.x,
      car.pos.z,
      car.yaw,
      car.halfLength,
      car.halfWidth,
      player.pos.x,
      player.pos.z,
      player.yaw ?? 0,
      phl,
      phw,
    );
    if (!hit) return;

    const mc = car.mass;
    const mp = player.mass || 1400;
    const nx = hit.nx;
    const nz = hit.nz;
    const pen = hit.pen;
    player.pos.x += nx * pen * (mc / (mc + mp));
    player.pos.z += nz * pen * (mc / (mc + mp));
    car.pos.x -= nx * pen * (mp / (mc + mp));
    car.pos.z -= nz * pen * (mp / (mc + mp));

    // contact patch clamped to the traffic car's own box
    const cs = Math.sin(car.yaw);
    const cc = Math.cos(car.yaw);
    const du =
      (player.pos.x - car.pos.x) * cs + (player.pos.z - car.pos.z) * cc;
    const dw =
      (player.pos.x - car.pos.x) * cc - (player.pos.z - car.pos.z) * cs;
    const cu = clamp(du, -car.halfLength, car.halfLength);
    const cw = clamp(dw, -car.halfWidth, car.halfWidth);
    const rx = cu * cs + cw * cc;
    const rz = cu * cc - cw * cs;
    const contactX = car.pos.x + rx;
    const contactZ = car.pos.z + rz;

    const ps = Math.sin(player.yaw ?? 0);
    const pc = Math.cos(player.yaw ?? 0);
    const pvx = ps * player.vLong + pc * (player.vLat || 0);
    const pvz = pc * player.vLong - ps * (player.vLat || 0);
    const pyaw = player.yawRate || 0;
    const px = contactX - player.pos.x;
    const pz = contactZ - player.pos.z;
    const cvx = cs * car.speed + car.knock.vx + car.knockSpin * rz;
    const cvz = cc * car.speed + car.knock.vz - car.knockSpin * rx;

    const vn = (pvx + pyaw * pz - cvx) * nx + (pvz - pyaw * px - cvz) * nz;
    if (vn > -0.2) return;

    const rnc = rz * nx - rx * nz;
    const rnp = pz * nx - px * nz;
    const ip = (mp * (phl * phl + phw * phw)) / 3;
    const invEff =
      1 / mc + 1 / mp + (rnc * rnc) / car.inertia + (rnp * rnp) / ip;
    let j = (-1.16 * vn) / invEff;
    j = Math.min(j, 22 * mc, 13 * mp);

    car.applyKnock(-(j / mc) * nx, -(j / mc) * nz, (-j * rnc) / car.inertia);
    car.speed *= 0.72;

    const jx = j * nx;
    const jz = j * nz;
    player.vLong += (jx * ps + jz * pc) / mp;
    player.vLat += (jx * pc - jz * ps) / mp;
    player.yawRate =
      (player.yawRate || 0) + clamp((pz * jx - px * jz) / ip, -1.2, 1.2);

    const closing = -vn;
    if (car.collisionCooldown <= 0 && closing > 1.4) {
      car.collisionCooldown = 0.6;
      const impact = clamp(0.8 + closing * 0.62, 1.2, 8);
      player.impact = Math.max(player.impact || 0, impact);
      if (player.isPlayer && player.fuel != null) {
        player.fuel = Math.max(0, player.fuel - clamp(impact * 0.6, 1, 4.5));
      }
      if (player.applyDamage) player.applyDamage(clamp(impact * 1.7, 1.2, 14));
      if (this.effects) {
        this.effects.sparkBurst(contactX, 0.72, contactZ, 14, nx, nz, 1.1);
      }
      if (player.isPlayer && player.audio) {
        player.audio.crash(clamp(impact / 9, 0.25, 1.1));
      }
    }
  }

  // A knocked car carries its momentum into whatever is next to it.
  _shoveTraffic(car) {
    if (Math.hypot(car.knock.vx, car.knock.vz) < 1.6) return;
    const check = (other) => {
      if (other === car || other._knockCd > 0) return;
      const dx = other.pos.x - car.pos.x;
      const dz = other.pos.z - car.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > car.halfLength + other.halfLength + 2 || d < 1e-4) return;
      const nx = dx / d;
      const nz = dz / d;
      const closing = car.knock.vx * nx + car.knock.vz * nz;
      if (closing < 1.1) return;
      other._knockCd = 0.5;
      const ratio = clamp(car.mass / other.mass, 0.15, 2.4);
      other.applyKnock(
        nx * closing * 0.42 * ratio,
        nz * closing * 0.42 * ratio,
        (this.rnd() - 0.5) * 0.5,
      );
      if (this.effects && closing > 4) {
        this.effects.sparkBurst(
          (car.pos.x + other.pos.x) / 2,
          0.7,
          (car.pos.z + other.pos.z) / 2,
          8,
          nx,
          nz,
          0.8,
        );
      }
    };
    for (const other of this.cars) check(other);
    for (const other of this.parked) check(other);
  }

  dispose() {
    if (this._retireHandle !== null) {
      if (this._retireIdle && typeof cancelIdleCallback === "function")
        cancelIdleCallback(this._retireHandle);
      else clearTimeout(this._retireHandle);
      this._retireHandle = null;
      this._retireIdle = false;
    }
    for (const c of this.cars) c.dispose();
    for (const c of this.parked) c.dispose();
    for (const c of this._retired) c.dispose();
    this._fleet?.dispose();
    this.cars.length = 0;
    this.parked.length = 0;
    this._retired.length = 0;
  }
}
