// Module responsibility: vehicle geometry, materials, and model assembly.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { RIMS, SPOILERS, NEONS } from "../data.js";
import { createCanvas } from "../util.js";

let _blobTex = null;
let _carbonTex = null;
let _plateTex = null;

function carbonTexture() {
  if (_carbonTex) return _carbonTex;
  const { canvas, ctx } = createCanvas(128, 128);
  ctx.fillStyle = "#151515";
  ctx.fillRect(0, 0, 128, 128);
  // Procedural carbon-fibre weave: a dark base with a repeating diagonal
  // twill pattern so the material reads as woven rather than flat black.
  ctx.strokeStyle = "rgba(255,255,255,0.09)";
  ctx.lineWidth = 1;
  for (let i = -128; i < 256; i += 6) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 128, 128);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(i + 3, 0);
    ctx.lineTo(i + 131, 128);
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(0,0,0,0.55)";
  for (let i = -128; i < 256; i += 12) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 128, 128);
    ctx.stroke();
  }
  _carbonTex = new THREE.CanvasTexture(canvas);
  _carbonTex.wrapS = THREE.RepeatWrapping;
  _carbonTex.wrapT = THREE.RepeatWrapping;
  _carbonTex.repeat.set(6, 6);
  return _carbonTex;
}

function plateTexture(label = "APEX") {
  if (_plateTex && _plateTex.userData && _plateTex.userData.label === label)
    return _plateTex;
  const { canvas, ctx } = createCanvas(128, 64);
  ctx.fillStyle = "#d8dde4";
  ctx.fillRect(0, 0, 128, 64);
  ctx.strokeStyle = "#1a1d22";
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, 124, 60);
  ctx.fillStyle = "#1a1d22";
  ctx.font = "bold 26px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(label).slice(0, 6), 64, 32);
  const tex = new THREE.CanvasTexture(canvas);
  tex.userData = { label };
  _plateTex = tex;
  return tex;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// The footprint the car plants itself with. A radial smear reads as a stain, so
// this is the actual silhouette — body, cabin, four tyre patches — drawn from the
// softest and widest pass inwards so the edge feathers like a contact shadow.
// Shared with traffic bodies (see contactShadow in game/traffic.js).
export function contactShadowTexture() {
  if (_blobTex) return _blobTex;
  const { canvas, ctx } = createCanvas(256, 256);
  ctx.scale(2, 2);
  const passes = [
    [13, 0.04],
    [9, 0.055],
    [5, 0.07],
    [2, 0.1],
    [0, 0.16],
  ];
  for (const [grow, ink] of passes) {
    ctx.fillStyle = `rgba(0,0,0,${ink})`;
    roundRect(ctx, 34 - grow, 14 - grow, 60 + grow * 2, 100 + grow * 2, 16);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(64, 64, 20 + grow, 30 + grow, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "rgba(0,0,0,.18)";
  for (const [wx, wz] of [
    [42, 30],
    [86, 30],
    [42, 98],
    [86, 98],
  ]) {
    ctx.beginPath();
    ctx.ellipse(wx, wz, 10, 13, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  _blobTex = new THREE.CanvasTexture(canvas);
  return _blobTex;
}

// Tyres are the single most repeated part on the street: one downtown view held
// 140 tyre submits against only two distinct tyre materials, and every one of
// them was its own draw because each body built a private torus. The fleet draws
// them as instances of one shared geometry per size, so the assets are cached
// here and handed back to the caller instead of being built per car.
const FLEET_TIRE_GEO = new Map();
const FLEET_TIRE_MAT = new Map();
export function fleetTireAssets(torusR, tube, seg, spec) {
  const gk = `${torusR.toFixed(4)}|${tube}|${seg}`;
  let geo = FLEET_TIRE_GEO.get(gk);
  if (!geo) {
    geo = new THREE.TorusGeometry(torusR, tube, 8, seg);
    FLEET_TIRE_GEO.set(gk, geo);
  }
  const mk = `${spec.color}|${spec.roughness}|${spec.metalness || 0}`;
  let mat = FLEET_TIRE_MAT.get(mk);
  if (!mat) {
    mat = new THREE.MeshStandardMaterial({
      color: spec.color,
      roughness: spec.roughness,
      metalness: spec.metalness || 0,
    });
    FLEET_TIRE_MAT.set(mk, mat);
  }
  return { geo, mat };
}

// Fleet wheel rims repeat the same way tyres do: the traffic cars all wear one
// rim style, so every rim is an instance of a geometry cached per size and one
// shared silver material. The fleet draws them instanced exactly like the tyres.
const FLEET_RIM_GEO = new Map();
let FLEET_RIM_MAT = null;
function fleetRimGeometry(style, rimR) {
  const key = `${style}|${rimR.toFixed(4)}`;
  let geo = FLEET_RIM_GEO.get(key);
  if (!geo) {
    geo = wheelRimGeometry(style, rimR);
    FLEET_RIM_GEO.set(key, geo);
  }
  return geo;
}
function fleetRimMaterial() {
  if (!FLEET_RIM_MAT) {
    FLEET_RIM_MAT = new THREE.MeshStandardMaterial({
      color: 0x9aa2ab,
      metalness: 0.9,
      roughness: 0.3,
    });
  }
  return FLEET_RIM_MAT;
}

function paintMaterial(color, finish) {
  const c = new THREE.Color(color);
  const m = new THREE.MeshPhysicalMaterial({
    color: c,
    metalness: finish === "matte" ? 0.3 : finish === "gloss" ? 0.5 : 0.62,
    roughness: finish === "matte" ? 0.6 : finish === "gloss" ? 0.12 : 0.22,
    clearcoat: finish === "matte" ? 0.15 : 1.0,
    clearcoatRoughness: finish === "matte" ? 0.55 : 0.035,
    envMapIntensity: 1.45,
  });
  return m;
}

function wheelRimGeometry(style, rimR) {
  const spokes = [];
  const count =
    style === "multi" ? 8 : style === "mesh" ? 5 : style === "deep" ? 5 : 5;
  const depth = style === "deep" ? 0.2 : 0.13;
  const barrel = new THREE.CylinderGeometry(
    rimR * 0.96,
    rimR * 0.96,
    depth,
    32,
    1,
    true,
  );
  barrel.rotateX(Math.PI / 2);
  spokes.push(barrel);

  const lip = new THREE.TorusGeometry(rimR * 0.98, 0.028, 8, 32);
  lip.translate(0, 0, depth * 0.4);
  spokes.push(lip);

  for (let i = 0; i < count; i++) {
    const g = new THREE.BoxGeometry(
      style === "mesh" ? 0.045 : style === "multi" ? 0.028 : 0.062,
      rimR * 1.82,
      style === "mesh" ? 0.05 : 0.07,
    );
    g.translate(0, 0, depth * 0.25);
    g.rotateZ((i / count) * Math.PI);
    spokes.push(g);
  }
  const hub = new THREE.CylinderGeometry(rimR * 0.24, rimR * 0.26, 0.09, 18);
  hub.rotateX(Math.PI / 2);
  hub.translate(0, 0, depth * 0.45);
  spokes.push(hub);

  return mergeGeometries(spokes, false);
}

function bodyShape(s) {
  const L = s.length;
  const half = L / 2;
  const wb = s.wheelbase;
  const wr = s.wheelR;
  const archR = s.arch || wr + 0.085;
  const wheelY = wr + 0.005;
  const bottom = 0.3;
  const belt = s.belt;
  const shape = new THREE.Shape();
  const rearX = -wb / 2;
  const frontX = wb / 2;

  shape.moveTo(-half + 0.07, bottom);
  shape.lineTo(rearX - archR, bottom);
  shape.lineTo(rearX - archR, wheelY);
  shape.absarc(rearX, wheelY, archR, Math.PI, 0, true);
  shape.lineTo(frontX - archR, bottom);
  shape.lineTo(frontX - archR, wheelY);
  shape.absarc(frontX, wheelY, archR, Math.PI, 0, true);
  shape.lineTo(half - 0.05, bottom);

  // nose + hood
  shape.lineTo(half, 0.56);
  shape.lineTo(half - 0.015, belt - 0.24);
  shape.quadraticCurveTo(half - 0.12, belt - 0.1, half * 0.62, belt - 0.035);
  shape.lineTo(half * 0.18, belt);
  shape.lineTo(-half * 0.06, belt);

  // rear deck
  if (s.type === "super" || s.type === "hyper") {
    shape.quadraticCurveTo(-half * 0.6, belt - 0.02, -half + 0.2, belt - 0.015);
    shape.lineTo(-half + 0.02, belt - 0.14);
  } else {
    shape.quadraticCurveTo(
      -half * 0.62,
      belt - 0.02,
      -half + 0.18,
      belt - 0.045,
    );
    shape.lineTo(-half + 0.015, belt - 0.17);
  }
  shape.lineTo(-half + 0.02, bottom + 0.16);
  shape.closePath();
  return shape;
}

function cabinShape(s) {
  const [fb, fr, rr, rb] = s.cabin;
  const belt = s.belt + 0.015;
  const roof = s.roof;
  const shape = new THREE.Shape();
  shape.moveTo(fb, belt);
  shape.quadraticCurveTo(fr + 0.07, roof - 0.045, fr, roof - 0.025);
  shape.lineTo(rr, roof - 0.025);
  shape.quadraticCurveTo(rr - 0.06, roof - 0.03, rb, belt);
  shape.closePath();
  return shape;
}

export function buildCarModel(def, cosmetic = {}, opts = {}) {
  const s = def.shape;
  const simple = !!opts.simple;
  // A fleet body carries no tyres and no shadow quad of its own: the traffic
  // system draws both for the whole street as instances. It keeps the wheel
  // transform nodes, so steering and spin are still computed per car.
  const fleet = !!opts.fleet;
  const finish = cosmetic.finish || "metallic";
  const paintColor = cosmetic.paint || def.color;
  const L = s.length,
    W = s.width,
    H = s.height;
  const wb = s.wheelbase;
  const wheelR = s.wheelR;
  const half = L / 2;
  const rideHeight = cosmetic.rideHeight || 0;
  const sig =
    def.brand === "BAVARIS"
      ? "bmw"
      : def.brand === "STUTTGAR"
        ? "merc"
        : def.brand === "VOLTA"
          ? "ev"
          : def.brand === "DETROIT"
            ? "muscle"
            : def.brand === "AERO"
              ? "hyper"
              : def.brand === "SAKURA"
                ? "jdm"
                : "italia";

  const paint = paintMaterial(paintColor, finish);
  const paintBase = {
    color: paint.color.clone(),
    roughness: paint.roughness,
    clearcoat: paint.clearcoat,
  };
  const trim = new THREE.MeshStandardMaterial({
    color: 0x0b0d0f,
    metalness: 0.5,
    roughness: 0.5,
  });
  const carbon = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: carbonTexture(),
    metalness: 0.6,
    roughness: 0.38,
  });
  const chrome = new THREE.MeshStandardMaterial({
    color: 0xc7ced6,
    metalness: 1,
    roughness: 0.16,
  });
  // Clear, lightly tinted glass: the greenhouse is a single solid extrusion, so
  // a near-black pane here stacked two or three surfaces deep and swallowed the
  // road from any camera sitting close to it.
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x8fa8b8,
    metalness: 0.02,
    roughness: 0.045,
    transparent: true,
    opacity: simple ? 0.34 : 0.26,
    emissive: 0x18222a,
    emissiveIntensity: 0.35,
    envMapIntensity: 1.85,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const head = new THREE.MeshStandardMaterial({
    color: 0xdfeaff,
    emissive: 0xd6ecff,
    emissiveIntensity: 0.55,
    roughness: 0.2,
    metalness: 0.3,
  });
  const tail = new THREE.MeshStandardMaterial({
    color: 0x2a0406,
    emissive: 0xff1a22,
    emissiveIntensity: 1.1,
    roughness: 0.3,
    metalness: 0.2,
  });
  const signal = new THREE.MeshStandardMaterial({
    color: 0x3a1c02,
    emissive: 0xff8a1a,
    emissiveIntensity: 1.4,
    roughness: 0.3,
    metalness: 0.2,
  });
  const rimData =
    RIMS.find((r) => r.id === (cosmetic.rimStyle || "sport")) || RIMS[0];
  const rim = fleet
    ? fleetRimMaterial()
    : new THREE.MeshStandardMaterial({
        color: cosmetic.rimColor || rimData.color,
    metalness: 1,
    roughness: 0.24,
    envMapIntensity: 1.4,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x08090a,
    roughness: 0.94,
    metalness: 0.02,
  });
  const brakeMat = new THREE.MeshStandardMaterial({
    color: 0x3a3d42,
    metalness: 0.8,
    roughness: 0.4,
  });
  const caliperMat = new THREE.MeshStandardMaterial({
    color: 0xb0281c,
    metalness: 0.4,
    roughness: 0.4,
  });
  const interior = new THREE.MeshStandardMaterial({
    color: 0x0c0d0f,
    roughness: 0.85,
    emissive: 0x090b0e,
    emissiveIntensity: 0.45,
  });
  const leather = new THREE.MeshStandardMaterial({
    color: cosmetic.interiorColor || 0x1b1d22,
    roughness: 0.62,
    metalness: 0.04,
    emissive: 0x0a0c10,
    emissiveIntensity: 0.5,
  });
  const stitching = new THREE.MeshStandardMaterial({
    color: cosmetic.stitchColor || 0xc8862e,
    roughness: 0.55,
    metalness: 0.1,
  });
  const lining = new THREE.MeshStandardMaterial({
    color: 0x2a2d33,
    roughness: 0.94,
    metalness: 0,
    emissive: 0x0b0d11,
    emissiveIntensity: 0.4,
  });
  const screen = new THREE.MeshStandardMaterial({
    color: 0x061018,
    emissive: 0x2fd0ff,
    emissiveIntensity: 1.5,
    roughness: 0.25,
    metalness: 0.1,
    toneMapped: false,
  });
  const plate = new THREE.MeshStandardMaterial({
    color: 0xb7bcc2,
    map: simple ? null : plateTexture(),
    roughness: 0.5,
    metalness: 0.2,
  });
  const rubber = new THREE.MeshStandardMaterial({
    color: 0x111316,
    roughness: 0.96,
    metalness: 0,
  });
  const brushedMetal = new THREE.MeshStandardMaterial({
    color: 0x69727a,
    roughness: 0.34,
    metalness: 0.86,
  });
  const ambient = new THREE.MeshBasicMaterial({
    color: cosmetic.stitchColor || 0xff9d38,
    toneMapped: false,
  });

  const materials = {
    paint,
    trim,
    carbon,
    chrome,
    glass,
    head,
    tail,
    signal,
    rim,
    tire: tireMat,
    brake: brakeMat,
    caliper: caliperMat,
    interior,
    leather,
    stitching,
    lining,
    screen,
    rubber,
    brushedMetal,
    ambient,
  };

  const batches = new Map();
  const add = (key, geo) => {
    // A fleet body (traffic) draws one mesh per material. Carbon, plate and
    // indicator parts are small accents whose exact tint is a few pixels at
    // street distance, so on a fleet car they ride in the nearest material and
    // every traffic car costs three fewer draw calls.
    if (fleet)
      key =
        key === "carbon"
          ? "trim"
          : key === "plate"
            ? "chrome"
            : key === "signal"
              ? "tail"
              : key;
    let arr = batches.get(key);
    if (!arr) {
      arr = [];
      batches.set(key, arr);
    }
    arr.push(geo);
  };

  // ── main body ──────────────────────────────────────────────
  const shape = bodyShape(s);
  const bodyGeo = new THREE.ExtrudeGeometry(shape, {
    depth: W - 0.06,
    bevelEnabled: true,
    bevelSize: 0.035,
    bevelThickness: 0.035,
    bevelSegments: 3,
    curveSegments: 14,
    steps: 1,
  });
  bodyGeo.translate(0, 0, -(W - 0.06) / 2);
  // Taper the flanks and ends and crown the upper surfaces so the body reads
  // as pressed sheet metal instead of a flat slab.
  {
    const pos = bodyGeo.attributes.position;
    const halfZ = (W - 0.06) / 2;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i),
        y = pos.getY(i),
        z = pos.getZ(i);
      const yN = Math.min(1, Math.max(0, (y - 0.3) / (s.belt - 0.3)));
      const shoulder = 1 - 0.115 * Math.pow(yN, 2.6);
      const xN = Math.min(1, Math.abs(x) / (L / 2));
      const endTaper = 1 - 0.1 * Math.pow(xN, 3.4);
      const zN = Math.min(1, Math.abs(z) / halfZ);
      const topW = Math.min(1, Math.max(0, (y - (s.belt - 0.5)) / 0.5));
      const crown = 0.032 * topW * (1 - zN * zN);
      pos.setY(i, y + crown);
      pos.setZ(i, z * shoulder * endTaper);
    }
    pos.needsUpdate = true;
    bodyGeo.computeVertexNormals();
  }
  add("paint", bodyGeo);

  // fender lips
  const archR = s.arch || wheelR + 0.085;
  for (const x of [-wb / 2, wb / 2]) {
    for (const side of [-1, 1]) {
      const lip = new THREE.TorusGeometry(archR + 0.006, 0.038, 5, 14, Math.PI);
      lip.translate(x, wheelR + 0.005, side * (W / 2 - 0.004));
      add("paint", lip);
    }
  }

  // Panel surfacing: shoulder crease, beltline moulding and the press lines
  // that break a flat flank up into bonnet / doors / boot.
  const flankY = (wb / 2 + archR + half) / 2;
  for (const side of [-1, 1]) {
    const flank = side * (W / 2 - 0.012);
    for (const x of [-wb / 2, wb / 2]) {
      const shut = new THREE.BoxGeometry(0.014, archR * 0.78, 0.016);
      shut.translate(x, wheelR + 0.02, flank);
      add("trim", shut);
    }
    const crease = new THREE.BoxGeometry(wb * 0.82, 0.016, 0.016);
    crease.translate(0, s.belt - 0.2, flank);
    add("trim", crease);
    if (!simple) {
      const mould = new THREE.BoxGeometry(wb * 0.74, 0.014, 0.016);
      mould.translate(-wb * 0.04, s.belt - 0.075, side * (W / 2 - 0.004));
      add("chrome", mould);
      const handle = new THREE.BoxGeometry(0.24, 0.045, 0.035);
      handle.translate(flankY, s.belt - 0.16, side * (W / 2 + 0.022));
      add(sig === "ev" ? "paint" : "chrome", handle);
      const bootSeam = new THREE.BoxGeometry(0.016, 0.015, W * 0.52);
      bootSeam.translate(-half + 0.2, s.belt - 0.06, 0);
      add("trim", bootSeam);
      const bonnetSeam = new THREE.BoxGeometry(0.015, 0.015, W * 0.5);
      bonnetSeam.translate(half - 0.24, s.belt - 0.3, 0);
      add("trim", bonnetSeam);
      const flap = new THREE.BoxGeometry(0.24, 0.2, 0.016);
      flap.translate(-wb / 2 + archR + 0.16, s.belt - 0.24, flank);
      add("trim", flap);
    }
  }

  // side skirts
  for (const side of [-1, 1]) {
    const skirt = new THREE.BoxGeometry(wb + 0.5, 0.075, 0.12);
    skirt.translate(0, 0.26, side * (W / 2 - 0.01));
    add("carbon", skirt);
    const seam = new THREE.BoxGeometry(0.015, 0.55, 0.01);
    seam.translate(-0.05, 0.62, side * (W / 2 + 0.005));
    add("trim", seam);
    const handle = new THREE.BoxGeometry(0.22, 0.04, 0.03);
    handle.translate(-0.35, s.belt - 0.14, side * (W / 2 + 0.035));
    add(sig === "ev" ? "paint" : "chrome", handle);
  }

  // ── cabin / glasshouse ────────────────────────────────────
  const cShape = cabinShape(s);
  const [fb, fr, rr, rb] = s.cabin;
  const cabinW = W * 0.78;
  const cabinGeo = new THREE.ExtrudeGeometry(cShape, {
    depth: cabinW - 0.06,
    bevelEnabled: true,
    bevelSize: 0.025,
    bevelThickness: 0.025,
    bevelSegments: 2,
    curveSegments: 10,
    steps: 1,
  });
  cabinGeo.translate(0, 0, -(cabinW - 0.06) / 2);
  if (!s.openTop) add("glass", cabinGeo);
  else {
    const windscreen = new THREE.BoxGeometry(0.035, 0.34, cabinW * 0.82);
    windscreen.rotateZ(-0.42);
    windscreen.translate(fb - 0.03, s.belt + 0.2, 0);
    add("glass", windscreen);
  }

  // roof panel — curved in cross-section like a real pressing
  const roofW = cabinW * 0.99;
  const roofGeo = new THREE.BoxGeometry(fr - rr + 0.12, 0.05, roofW, 3, 1, 10);
  {
    const pos = roofGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i);
      const zN = Math.min(1, Math.abs(z) / (roofW / 2));
      pos.setY(i, pos.getY(i) + 0.05 * (1 - zN * zN));
    }
  }
  roofGeo.computeVertexNormals();
  roofGeo.translate((fr + rr) / 2, s.roof - 0.02, 0);
  if (!s.openTop) add("paint", roofGeo);
  if (!simple && !s.openTop) {
    for (const side of [-1, 1]) {
      const gutter = new THREE.BoxGeometry((fr - rr) * 0.92, 0.014, 0.03);
      gutter.translate((fr + rr) / 2, s.roof + 0.01, side * roofW * 0.44);
      add("trim", gutter);
      const rail = new THREE.BoxGeometry(fr - rr, 0.02, 0.03);
      rail.translate((fr + rr) / 2, s.roof + 0.015, side * roofW * 0.28);
      add("trim", rail);
    }
    for (const zz of [-roofW * 0.24, roofW * 0.24]) {
      const rib = new THREE.BoxGeometry((fr - rr) * 0.9, 0.012, 0.022);
      rib.translate((fr + rr) / 2, s.roof + 0.022, zz);
      add("paint", rib);
    }
    const finBase = new THREE.BoxGeometry(0.34, 0.02, 0.12);
    finBase.translate(rr + 0.16, s.roof + 0.006, 0);
    add("paint", finBase);
    const glassRoof =
      s.type === "super" || s.type === "hyper" || s.type === "coupe";
    const cut = new THREE.BoxGeometry(
      glassRoof ? (fr - rr) * 0.52 : 0.22,
      0.012,
      roofW * 0.5,
    );
    cut.translate(
      (fr + rr) / 2 + (glassRoof ? 0 : (fr - rr) * 0.2),
      s.roof + 0.024,
      0,
    );
    add(glassRoof ? "glass" : "trim", cut);
    const antenna = new THREE.CylinderGeometry(0.008, 0.012, 0.16, 6);
    antenna.translate(rr + 0.36, s.roof + 0.06, roofW * 0.16);
    add("trim", antenna);
  }

  // A/B/C pillars, chrome window surround and brand-specific details. Convertibles
  // keep only the windscreen above; the open cockpit is intentionally unobstructed.
  const roofY = s.roof - 0.03;
  const luxuryTrim = sig === "bmw" || sig === "merc" || sig === "ev";
  if (!s.openTop) for (const side of [-1, 1]) {
    const zPillar = (side * cabinW) / 2;

    const aLen = Math.hypot(fr - fb, roofY - s.belt);
    const aPillar = new THREE.BoxGeometry(aLen, 0.055, 0.05);
    aPillar.rotateZ(Math.atan2(roofY - s.belt, fr - fb));
    aPillar.translate((fb + fr) / 2, (s.belt + roofY) / 2, zPillar);
    add("trim", aPillar);

    const cPillar = new THREE.BoxGeometry(
      Math.hypot(rb - rr, s.belt - roofY),
      0.06,
      0.05,
    );
    cPillar.rotateZ(Math.atan2(s.belt - roofY, rb - rr));
    cPillar.translate((rr + rb) / 2, (roofY + s.belt) / 2, zPillar);
    add("trim", cPillar);

    const bPillar = new THREE.BoxGeometry(0.07, s.roof - s.belt, 0.045);
    bPillar.translate(
      (fr + rb) / 2 + 0.04,
      (s.roof + s.belt) / 2 - 0.02,
      zPillar,
    );
    add("trim", bPillar);

    const roofRail = new THREE.BoxGeometry(fr - rr, 0.04, 0.06);
    roofRail.translate(
      (fr + rr) / 2,
      s.roof - 0.03,
      side * (cabinW / 2 + 0.01),
    );
    add("trim", roofRail);

    if (luxuryTrim) {
      const beltTrim = new THREE.BoxGeometry(fb - rb, 0.022, 0.014);
      beltTrim.translate(
        (fb + rb) / 2,
        s.belt + 0.045,
        side * (cabinW / 2 + 0.006),
      );
      add("chrome", beltTrim);
      const roofTrim = new THREE.BoxGeometry(fr - rr, 0.018, 0.014);
      roofTrim.translate(
        (fr + rr) / 2,
        s.roof - 0.075,
        side * (cabinW / 2 + 0.006),
      );
      add("chrome", roofTrim);
    }
    if (sig === "bmw") {
      // Hofmeister kink where the rear glass meets the C-pillar
      const kink = new THREE.BoxGeometry(0.26, 0.032, 0.018);
      kink.rotateZ(-0.5);
      kink.translate(rb + 0.1, s.belt + 0.12, side * (cabinW / 2 + 0.008));
      add("chrome", kink);
    }

    const mirrorStalk = new THREE.BoxGeometry(0.09, 0.03, 0.12);
    mirrorStalk.translate(fb - 0.05, s.belt + 0.06, side * (cabinW / 2 + 0.08));
    add("trim", mirrorStalk);
    const mirror = new THREE.BoxGeometry(0.18, 0.1, 0.14);
    mirror.translate(fb - 0.08, s.belt + 0.1, side * (cabinW / 2 + 0.17));
    add("paint", mirror);
    const mirrorGlass = new THREE.BoxGeometry(0.15, 0.075, 0.01);
    mirrorGlass.translate(fb - 0.12, s.belt + 0.1, side * (cabinW / 2 + 0.245));
    add("glass", mirrorGlass);
    const sigLamp = new THREE.BoxGeometry(0.14, 0.015, 0.02);
    sigLamp.translate(fb - 0.06, s.belt + 0.062, side * (cabinW / 2 + 0.252));
    add("signal", sigLamp);
  }
  // wipers parked across the base of the windscreen
  for (const zz of [-cabinW * 0.17, cabinW * 0.17]) {
    const wiper = new THREE.BoxGeometry(0.028, 0.014, cabinW * 0.44);
    wiper.translate(fb - 0.11, s.belt + 0.055, zz);
    add("trim", wiper);
    const blade = new THREE.BoxGeometry(0.02, 0.012, cabinW * 0.34);
    blade.translate(
      fb - 0.125,
      s.belt + 0.072,
      zz + (zz < 0 ? -1 : 1) * cabinW * 0.06,
    );
    add("trim", blade);
  }
  if (!simple) {
    // black ceramic print band + mirror-mount button along the screen head
    const band = new THREE.BoxGeometry(fb - fr + 0.08, 0.09, cabinW * 0.8);
    band.rotateZ(-Math.atan2(fb - fr, s.roof - s.belt));
    band.translate((fr + fb) / 2 - 0.01, (s.belt + s.roof) / 2 + 0.04, 0);
    add("trim", band);
    const button = new THREE.BoxGeometry(0.13, 0.11, 0.16);
    button.rotateZ(-Math.atan2(fb - fr, s.roof - s.belt));
    button.translate(fr - 0.02, s.roof - 0.1, 0);
    add("trim", button);
  } else {
    // Traffic cars are seen in motion at distance, so they only carry the three
    // read-at-a-glance details: mirrors, an indicator row and number plates.
    for (const side of [-1, 1]) {
      const stalk = new THREE.BoxGeometry(0.1, 0.026, 0.1);
      stalk.translate(fb - 0.2, s.belt + 0.02, side * (cabinW / 2 + 0.02));
      add("trim", stalk);
      const cap = new THREE.BoxGeometry(0.17, 0.09, 0.05);
      cap.translate(fb - 0.24, s.belt + 0.05, side * (cabinW / 2 + 0.08));
      add("paint", cap);
      const ind = new THREE.BoxGeometry(0.02, 0.05, 0.14);
      ind.translate(half - 0.04, 0.56, side * W * 0.33);
      add("signal", ind);
    }
    for (const [x, y] of [
      [half - 0.02, 0.44],
      [-half + 0.02, 0.5],
    ]) {
      const plate = new THREE.BoxGeometry(0.018, 0.11, 0.34);
      plate.translate(x, y, 0);
      add("plate", plate);
    }
  }
  // shark fin
  const fin = new THREE.BoxGeometry(0.28, 0.1, 0.05);
  fin.translate(rr + 0.16, s.roof + 0.035, 0);
  add("paint", fin);

  // interior
  if (!simple) {
    const halfCab = cabinW / 2;
    const floorY = s.belt - 0.34;
    const driverZ = -0.33;

    // dashboard: lower shelf, upper brow, and the angled fascia between them
    const dashLower = new THREE.BoxGeometry(0.34, 0.22, cabinW * 0.9);
    dashLower.translate(fb - 0.24, s.belt - 0.1, 0);
    add("interior", dashLower);
    const dashTop = new THREE.BoxGeometry(0.44, 0.07, cabinW * 0.92);
    dashTop.translate(fb - 0.26, s.belt + 0.06, 0);
    add("leather", dashTop);
    const brow = new THREE.BoxGeometry(0.12, 0.06, cabinW * 0.88);
    brow.translate(fb - 0.44, s.belt + 0.14, 0);
    add("interior", brow);

    // instrument binnacle behind the wheel with a lit cluster
    const binnacle = new THREE.BoxGeometry(0.1, 0.16, 0.36);
    binnacle.rotateZ(-0.16);
    binnacle.translate(fb - 0.34, s.belt + 0.06, driverZ);
    add("interior", binnacle);
    const cluster = new THREE.BoxGeometry(0.02, 0.1, 0.3);
    cluster.rotateZ(-0.16);
    cluster.translate(fb - 0.29, s.belt + 0.07, driverZ);
    add("screen", cluster);

    // centre stack touchscreen angled toward the driver
    const stack = new THREE.BoxGeometry(0.09, 0.24, 0.3);
    stack.translate(fb - 0.3, s.belt - 0.06, 0.04);
    add("interior", stack);
    const cScreen = new THREE.BoxGeometry(0.02, 0.17, 0.24);
    cScreen.rotateZ(-0.1);
    cScreen.translate(fb - 0.26, s.belt - 0.04, 0.04);
    add("screen", cScreen);
    for (const zz of [-0.36, 0.42]) {
      const vent = new THREE.BoxGeometry(0.05, 0.05, 0.12);
      vent.translate(fb - 0.24, s.belt + 0.04, zz);
      add("trim", vent);
    }

    // console tunnel, armrest and shifter
    const console = new THREE.BoxGeometry(0.78, 0.22, 0.2);
    console.translate((fb + rb) / 2 - 0.12, s.belt - 0.22, 0);
    add("interior", console);
    const armrest = new THREE.BoxGeometry(0.34, 0.09, 0.19);
    armrest.translate((fb + rb) / 2 - 0.3, s.belt - 0.08, 0);
    add("leather", armrest);
    const shifter = new THREE.CylinderGeometry(0.018, 0.024, 0.1, 8);
    shifter.translate(fb - 0.34, s.belt - 0.06, 0.02);
    add("chrome", shifter);
    const knob = new THREE.SphereGeometry(0.036, 10, 8);
    knob.translate(fb - 0.34, s.belt + 0.01, 0.02);
    add("leather", knob);
    const boot = new THREE.BoxGeometry(0.13, 0.05, 0.13);
    boot.translate(fb - 0.35, s.belt - 0.15, 0.02);
    add("leather", boot);

    // two sport buckets: cushion, backrest, bolsters, headrest, stitching
    const cabLen = fb - rb;
    const roofAt = (x) => {
      if (x > fr) {
        const t = Math.min(1, Math.max(0, (fb - x) / (fb - fr)));
        return s.roof - (s.roof - s.belt) * t;
      }
      if (x < rr) {
        const t = Math.min(1, Math.max(0, (x - rr) / (rb - rr)));
        return s.roof - (s.roof - s.belt) * t;
      }
      return s.roof;
    };
    const fitY = (x, y) => Math.min(y, roofAt(x) - 0.1);
    for (const z of [driverZ, 0.33]) {
      const cushion = new THREE.BoxGeometry(0.48, 0.13, 0.44);
      cushion.rotateZ(-0.06);
      cushion.translate(-0.1, floorY + 0.14, z);
      add("leather", cushion);
      const backrest = new THREE.BoxGeometry(0.13, 0.52, 0.4);
      backrest.rotateZ(-0.2);
      backrest.translate(-0.38, fitY(-0.38, floorY + 0.44), z);
      add("leather", backrest);
      for (const side of [-1, 1]) {
        const bolster = new THREE.BoxGeometry(0.1, 0.4, 0.07);
        bolster.rotateZ(-0.2);
        bolster.translate(-0.4, fitY(-0.4, floorY + 0.42), z + side * 0.19);
        add("leather", bolster);
        const thigh = new THREE.BoxGeometry(0.34, 0.07, 0.05);
        thigh.translate(-0.12, floorY + 0.19, z + side * 0.2);
        add("leather", thigh);
      }
      const headrest = new THREE.BoxGeometry(0.1, 0.14, 0.2);
      headrest.rotateZ(-0.2);
      headrest.translate(-0.44, fitY(-0.44, floorY + 0.76), z);
      add("leather", headrest);
      const seam = new THREE.BoxGeometry(0.135, 0.02, 0.29);
      seam.rotateZ(-0.2);
      seam.translate(-0.37, fitY(-0.37, floorY + 0.48), z);
      add("stitching", seam);
      const belt = new THREE.BoxGeometry(0.03, 0.5, 0.055);
      belt.rotateZ(-0.24);
      belt.translate(-0.3, fitY(-0.3, floorY + 0.4), z + (z < 0 ? -0.2 : 0.2));
      add("trim", belt);
    }

    // rear bench, kept inside the tapered tail of the glasshouse
    const rearX = fb - cabLen * 0.6;
    const rearBackX = fb - cabLen * 0.73;
    const rearCushion = new THREE.BoxGeometry(0.44, 0.13, cabinW * 0.78);
    rearCushion.translate(rearX, floorY + 0.14, 0);
    add("leather", rearCushion);
    const rearBack = new THREE.BoxGeometry(0.12, 0.46, cabinW * 0.8);
    rearBack.rotateZ(-0.16);
    rearBack.translate(rearBackX, fitY(rearBackX, floorY + 0.42), 0);
    add("leather", rearBack);
    for (const z of [-0.32, 0, 0.32]) {
      const rearHead = new THREE.BoxGeometry(0.09, 0.12, 0.18);
      rearHead.rotateZ(-0.16);
      rearHead.translate(
        rearBackX - 0.05,
        fitY(rearBackX - 0.05, floorY + 0.7),
        z,
      );
      add("leather", rearHead);
    }

    // door cards with armrests and speaker grilles
    for (const side of [-1, 1]) {
      const zCard = side * (halfCab - 0.03);
      const card = new THREE.BoxGeometry(1.35, 0.3, 0.04);
      card.translate(-0.24, s.belt - 0.06, zCard);
      add("lining", card);
      const arm = new THREE.BoxGeometry(0.46, 0.05, 0.09);
      arm.translate(-0.06, s.belt - 0.14, zCard - side * 0.03);
      add("leather", arm);
      const speaker = new THREE.CylinderGeometry(0.075, 0.075, 0.02, 12);
      speaker.rotateX(Math.PI / 2);
      speaker.translate(-0.56, s.belt - 0.12, zCard - side * 0.01);
      add("trim", speaker);
      const handle = new THREE.BoxGeometry(0.16, 0.035, 0.03);
      handle.translate(0.06, s.belt + 0.02, zCard - side * 0.02);
      add("chrome", handle);
    }

    // headliner, sun visors, rear-view mirror
    const head = new THREE.BoxGeometry(fr - rb - 0.1, 0.02, cabinW * 0.86);
    head.translate((fr + rb) / 2, s.roof - 0.07, 0);
    add("lining", head);
    for (const side of [-1, 1]) {
      const visor = new THREE.BoxGeometry(0.2, 0.025, 0.32);
      visor.rotateZ(0.1);
      visor.translate(fb - 0.2, s.roof - 0.12, side * 0.3);
      add("lining", visor);
    }
    const mirrorArm = new THREE.CylinderGeometry(0.012, 0.012, 0.09, 6);
    mirrorArm.translate(fb - 0.12, s.roof - 0.14, 0);
    add("trim", mirrorArm);
    const mirror = new THREE.BoxGeometry(0.03, 0.075, 0.2);
    mirror.translate(fb - 0.13, s.roof - 0.19, 0);
    add("trim", mirror);

    // steering wheel: rim, hub, spoke set, column
    const rimGeo = new THREE.TorusGeometry(0.165, 0.024, 6, 18);
    rimGeo.rotateY(Math.PI / 2);
    rimGeo.rotateZ(0.22);
    rimGeo.translate(fb - 0.44, s.belt + 0.02, driverZ);
    add("leather", rimGeo);
    const hub = new THREE.CylinderGeometry(0.055, 0.06, 0.05, 12);
    hub.rotateZ(Math.PI / 2);
    hub.translate(fb - 0.43, s.belt + 0.02, driverZ);
    add("trim", hub);
    for (const [dz, dy] of [
      [0, 0.115],
      [-0.115, -0.05],
      [0.115, -0.05],
    ]) {
      const spoke =
        Math.abs(dz) < 0.01
          ? new THREE.BoxGeometry(0.026, 0.11, 0.026)
          : new THREE.BoxGeometry(0.026, 0.026, 0.11);
      spoke.translate(
        fb - 0.435,
        s.belt + 0.02 + dy * (Math.abs(dz) < 0.01 ? 0.5 : 0.35),
        driverZ + dz * (Math.abs(dz) < 0.01 ? 0 : 0.5),
      );
      add("trim", spoke);
    }
    const column = new THREE.CylinderGeometry(0.045, 0.05, 0.22, 8);
    column.rotateZ(Math.PI / 2);
    column.translate(fb - 0.34, s.belt + 0.01, driverZ);
    add("trim", column);

    // rear glass shade band, louvre slats and parcel shelf
    const rearGlassShade = new THREE.BoxGeometry(
      rb - rr - 0.06,
      0.09,
      cabinW * 0.82,
    );
    rearGlassShade.rotateZ(-0.5);
    rearGlassShade.translate((rr + rb) / 2, s.roof - 0.12, 0);
    add("trim", rearGlassShade);
    for (let i = 0; i < 5; i++) {
      const slat = new THREE.BoxGeometry(0.36, 0.016, 0.018);
      slat.rotateZ(-0.5);
      slat.translate(rr - 0.02 - i * 0.05, s.roof - 0.07 - i * 0.055, 0);
      add("trim", slat);
    }
    const shelf = new THREE.BoxGeometry(rb - rr + 0.28, 0.03, cabinW * 0.86);
    shelf.translate((rr + rb) / 2 - 0.06, floorY + 0.36, 0);
    add("lining", shelf);
    for (const side of [-1, 1]) {
      const rev = new THREE.BoxGeometry(0.02, 0.05, 0.12);
      rev.translate(fb - cabLen * 0.9, s.belt - 0.02, side * halfCab * 0.72);
      add("plate", rev);
    }

    // Fine cockpit hardware: the larger forms above establish the silhouette;
    // these smaller pieces give a close camera the visual language of a real
    // performance-car cabin instead of one solid dark block.
    for (const z of [driverZ - 0.12, driverZ + 0.02, driverZ + 0.16]) {
      const gauge = new THREE.TorusGeometry(0.055, 0.009, 5, 14);
      gauge.rotateY(Math.PI / 2);
      gauge.translate(fb - 0.455, s.belt + 0.065, z);
      add("brushedMetal", gauge);
    }
    for (const z of [driverZ - 0.12, driverZ + 0.02, driverZ + 0.16]) {
      const needle = new THREE.BoxGeometry(0.012, 0.012, 0.045);
      needle.rotateY(-0.28);
      needle.translate(fb - 0.47, s.belt + 0.065, z + 0.016);
      add("stitching", needle);
    }
    for (const z of [-0.13, -0.02, 0.09, 0.2]) {
      const vent = new THREE.BoxGeometry(0.018, 0.025, 0.075);
      vent.translate(fb - 0.285, s.belt + 0.105, z);
      add("brushedMetal", vent);
    }
    for (const z of [-0.2, -0.06, 0.08, 0.22]) {
      const screenKey = new THREE.BoxGeometry(0.012, 0.018, 0.06);
      screenKey.translate(fb - 0.285, s.belt - 0.145, z);
      add("screen", screenKey);
    }

    // Driver footwell: rubber mat, accelerator/brake pedals, and a dead pedal.
    const mat = new THREE.BoxGeometry(0.5, 0.025, 0.42);
    mat.translate(fb - 0.54, floorY + 0.025, driverZ);
    add("rubber", mat);
    for (const [x, z, w] of [
      [fb - 0.47, driverZ - 0.12, 0.052],
      [fb - 0.47, driverZ + 0.01, 0.045],
      [fb - 0.47, driverZ + 0.15, 0.06],
    ]) {
      const pedal = new THREE.BoxGeometry(0.035, 0.14, w);
      pedal.rotateZ(-0.12);
      pedal.translate(x, floorY + 0.13, z);
      add("brushedMetal", pedal);
    }

    // Console switchgear and twin cupholders with a contrasting surround.
    for (const z of [-0.105, 0.105]) {
      const cup = new THREE.TorusGeometry(0.07, 0.012, 5, 16);
      cup.rotateX(Math.PI / 2);
      cup.translate((fb + rb) / 2 - 0.05, s.belt - 0.095, z);
      add("brushedMetal", cup);
    }
    const consoleAccent = new THREE.BoxGeometry(0.58, 0.018, 0.018);
    consoleAccent.translate((fb + rb) / 2 - 0.22, s.belt - 0.095, 0);
    add("ambient", consoleAccent);

    for (const z of [driverZ - 0.19, driverZ + 0.19, 0.14, -0.14]) {
      const rail = new THREE.BoxGeometry(0.46, 0.025, 0.025);
      rail.translate(-0.2, floorY + 0.065, z);
      add("brushedMetal", rail);
    }
    for (const z of [driverZ - 0.23, driverZ + 0.23]) {
      const buckle = new THREE.BoxGeometry(0.06, 0.08, 0.04);
      buckle.translate(-0.04, floorY + 0.17, z);
      add("stitching", buckle);
    }

    // A soft ambient line under the dashboard and door cards adds depth without
    // adding lights or extra render passes, so performance mode stays cheap.
    const dashLight = new THREE.BoxGeometry(0.72, 0.012, 0.018);
    dashLight.translate(fb - 0.3, s.belt - 0.205, 0);
    add("ambient", dashLight);
    for (const side of [-1, 1]) {
      const doorLight = new THREE.BoxGeometry(0.62, 0.012, 0.014);
      doorLight.translate(-0.2, s.belt - 0.2, side * (halfCab - 0.055));
      add("ambient", doorLight);
    }

    // Interior details for close cameras.
    // Steering wheel badge and grips.
    const badge = new THREE.CylinderGeometry(0.03, 0.03, 0.02, 12);
    badge.rotateZ(Math.PI / 2);
    badge.translate(fb - 0.43, s.belt + 0.02, driverZ);
    add("chrome", badge);
    for (const zOff of [-0.1, 0.1]) {
      const grip = new THREE.BoxGeometry(0.02, 0.08, 0.025);
      grip.translate(fb - 0.42, s.belt + 0.055, driverZ + zOff);
      add("leather", grip);
    }
    // Handbrake lever.
    const hb = new THREE.CylinderGeometry(0.012, 0.014, 0.18, 8);
    hb.rotateZ(0.3);
    hb.translate((fb + rb) / 2 - 0.18, s.belt - 0.05, driverZ - 0.05);
    add("trim", hb);
    const hbKnob = new THREE.SphereGeometry(0.024, 8, 6);
    hbKnob.translate((fb + rb) / 2 - 0.25, s.belt + 0.03, driverZ - 0.05);
    add("leather", hbKnob);
    // Sill plates.
    for (const side of [-1, 1]) {
      const sill = new THREE.BoxGeometry(1.1, 0.012, 0.08);
      sill.translate(-0.2, floorY + 0.01, side * (halfCab - 0.02));
      add("brushedMetal", sill);
    }
    // Dome light.
    const dome = new THREE.BoxGeometry(0.12, 0.015, 0.22);
    dome.translate((fr + rr) / 2, s.roof - 0.085, 0);
    add("ambient", dome);
    // Defrost lines and tweeter.
    const defrost = new THREE.BoxGeometry(0.01, 0.01, cabinW * 0.7);
    defrost.translate(fb - 0.12, s.belt + 0.18, 0);
    add("trim", defrost);
    const tweeter = new THREE.CylinderGeometry(0.025, 0.025, 0.015, 10);
    tweeter.rotateX(Math.PI / 2);
    tweeter.translate(fb - 0.3, s.belt + 0.12, -0.38);
    add("trim", tweeter);
    // Glovebox seam.
    const glove = new THREE.BoxGeometry(0.012, 0.16, 0.34);
    glove.translate(fb - 0.22, s.belt - 0.18, 0.34);
    add("trim", glove);
    // Seat piping.
    for (const z of [driverZ, 0.33]) {
      const pipe = new THREE.BoxGeometry(0.46, 0.015, 0.015);
      pipe.rotateZ(-0.06);
      pipe.translate(-0.1, floorY + 0.21, z);
      add("stitching", pipe);
    }
    // Door trim and switch pads.
    for (const side of [-1, 1]) {
      const zCard = side * (halfCab - 0.03);
      const pad = new THREE.BoxGeometry(0.24, 0.04, 0.02);
      pad.translate(0.12, s.belt - 0.02, zCard - side * 0.02);
      add("trim", pad);
      const sw = new THREE.BoxGeometry(0.02, 0.025, 0.06);
      sw.translate(0.22, s.belt - 0.05, zCard - side * 0.02);
      add("brushedMetal", sw);
    }
  }

  if (!simple) {
    // Exterior details: door shut lines, fender vents, signal repeaters.
    for (const side of [-1, 1]) {
      const flank = side * (W / 2 - 0.004);
      const shutA = new THREE.BoxGeometry(wb * 0.34, 0.012, 0.012);
      shutA.translate(-wb * 0.05, s.belt - 0.12, flank);
      add("trim", shutA);
      const shutB = new THREE.BoxGeometry(wb * 0.3, 0.012, 0.012);
      shutB.translate(wb * 0.22, s.belt - 0.12, flank);
      add("trim", shutB);
    }
    for (const side of [-1, 1]) {
      for (const x of [-wb / 2 + 0.12, wb / 2 - 0.12]) {
        const vent = new THREE.BoxGeometry(0.12, 0.06, 0.018);
        vent.translate(x, s.belt - 0.28, side * (W / 2 + 0.012));
        add("trim", vent);
      }
    }
    for (const side of [-1, 1]) {
      const rep = new THREE.BoxGeometry(0.06, 0.025, 0.018);
      rep.translate(half * 0.55, s.belt - 0.08, side * (W / 2 + 0.018));
      add("signal", rep);
    }
  }

  // ── front end ─────────────────────────────────────────────
  const frontX = half - 0.005;
  const grilleStyle = s.grille || "mesh";
  const grilleY = s.belt - 0.4;
  if (grilleStyle === "kidney") {
    // Signature twin kidney: upright, canted inward, chrome surround with
    // vertical double slats — the way a modern BMW front actually reads.
    for (const side of [-1, 1]) {
      const frame = new THREE.BoxGeometry(0.05, 0.3, 0.2);
      frame.rotateY(side * 0.1);
      frame.translate(frontX + 0.012, grilleY, side * 0.145);
      add("chrome", frame);
      const inset = new THREE.BoxGeometry(0.04, 0.26, 0.165);
      inset.rotateY(side * 0.1);
      inset.translate(frontX + 0.036, grilleY, side * 0.145);
      add("trim", inset);
      for (const k of [-0.048, 0.048]) {
        const slat = new THREE.BoxGeometry(0.02, 0.24, 0.02);
        slat.translate(frontX + 0.058, grilleY, side * 0.145 + k);
        add("chrome", slat);
      }
    }
    const lower = new THREE.BoxGeometry(0.055, 0.11, W * 0.56);
    lower.translate(frontX + 0.01, 0.34, 0);
    add("trim", lower);
  } else if (grilleStyle === "panamericana") {
    const frame = new THREE.BoxGeometry(0.06, 0.36, 1.0);
    frame.translate(frontX + 0.005, grilleY, 0);
    add("chrome", frame);
    const back = new THREE.BoxGeometry(0.035, 0.31, 0.95);
    back.translate(frontX + 0.03, grilleY, 0);
    add("trim", back);
    for (let i = 0; i < 9; i++) {
      const slat = new THREE.BoxGeometry(0.026, 0.29, 0.03);
      slat.translate(frontX + 0.052, grilleY, -0.4 + i * 0.1);
      add("chrome", slat);
    }
  } else if (grilleStyle === "blade") {
    const slot = new THREE.BoxGeometry(0.05, 0.14, 1.05);
    slot.translate(frontX + 0.005, grilleY - 0.05, 0);
    add("trim", slot);
    for (const side of [-1, 1]) {
      const intake = new THREE.BoxGeometry(0.05, 0.22, 0.32);
      intake.translate(frontX + 0.005, 0.32, side * 0.62);
      add("trim", intake);
    }
  } else if (grilleStyle === "ev") {
    // Closed EV face: no radiator, just a slim lower intake and a chrome lip.
    const slot = new THREE.BoxGeometry(0.05, 0.1, W * 0.46);
    slot.translate(frontX + 0.01, grilleY - 0.13, 0);
    add("trim", slot);
    const lip = new THREE.BoxGeometry(0.03, 0.02, W * 0.5);
    lip.translate(frontX + 0.035, grilleY - 0.06, 0);
    add("chrome", lip);
    for (const side of [-1, 1]) {
      const fog = new THREE.BoxGeometry(0.04, 0.05, 0.16);
      fog.translate(frontX + 0.02, grilleY - 0.16, side * W * 0.33);
      add("trim", fog);
    }
  } else {
    const mesh = new THREE.BoxGeometry(0.06, 0.3, 0.92);
    mesh.translate(frontX + 0.005, grilleY - 0.02, 0);
    add("trim", mesh);
    for (let i = 0; i < 5; i++) {
      const rib = new THREE.BoxGeometry(0.02, 0.28, 0.03);
      rib.translate(frontX + 0.04, grilleY - 0.02, -0.34 + i * 0.17);
      add("carbon", rib);
    }
  }

  // Brand badge on the nose, centralised so it clears every grille style.
  const noseBadge = new THREE.CylinderGeometry(0.05, 0.05, 0.016, 16);
  noseBadge.rotateZ(Math.PI / 2);
  noseBadge.translate(frontX + 0.056, grilleY + 0.16, 0);
  add("chrome", noseBadge);
  if (!simple) {
    // dark heat-exchanger visible through the grille aperture
    const cooler = new THREE.BoxGeometry(0.03, 0.24, W * 0.42);
    cooler.translate(frontX - 0.12, grilleY, 0);
    add("trim", cooler);
    const plateF = new THREE.BoxGeometry(0.025, 0.12, 0.4);
    plateF.translate(frontX + 0.02, grilleY - 0.3, 0);
    add("plate", plateF);
  }

  // headlights
  const lightY = s.belt - 0.2;
  const lightZ = W * 0.33;
  const style = s.lights || "ring";
  if (style === "ring") {
    for (const side of [-1, 1]) {
      const housing = new THREE.BoxGeometry(0.05, 0.115, 0.4);
      housing.translate(frontX - 0.006, lightY, side * lightZ);
      add("trim", housing);
      const lens = new THREE.BoxGeometry(0.012, 0.096, 0.37);
      lens.translate(frontX + 0.048, lightY, side * lightZ);
      add("glass", lens);
      for (const zOff of [-0.076, 0.076]) {
        const ring = new THREE.TorusGeometry(0.052, 0.0075, 5, 16);
        ring.rotateY(Math.PI / 2);
        ring.translate(frontX + 0.056, lightY, side * lightZ + zOff);
        add("head", ring);
      }
      const brow = new THREE.BoxGeometry(0.02, 0.011, 0.31);
      brow.translate(frontX + 0.058, lightY + 0.05, side * lightZ);
      add("head", brow);
    }
  } else if (style === "bar") {
    // Full-width LED blade with slim outer lamps (EV signature)
    for (const side of [-1, 1]) {
      const lamp = new THREE.BoxGeometry(0.05, 0.085, 0.34);
      lamp.translate(frontX + 0.02, lightY, side * lightZ);
      add("trim", lamp);
      const lens = new THREE.BoxGeometry(0.035, 0.042, 0.3);
      lens.translate(frontX + 0.05, lightY, side * lightZ);
      add("head", lens);
    }
    const strip = new THREE.BoxGeometry(0.032, 0.024, W * 0.74);
    strip.translate(frontX + 0.048, lightY, 0);
    add("head", strip);
  } else if (style === "slash") {
    for (const side of [-1, 1]) {
      const housing = new THREE.BoxGeometry(0.06, 0.16, 0.5);
      housing.translate(frontX + 0.02, lightY, side * lightZ);
      add("trim", housing);
      const bar = new THREE.BoxGeometry(0.04, 0.05, 0.42);
      bar.translate(frontX + 0.055, lightY, side * lightZ);
      add("head", bar);
      const tick = new THREE.BoxGeometry(0.04, 0.13, 0.05);
      tick.translate(frontX + 0.055, lightY + 0.05, side * (lightZ + 0.16));
      add("head", tick);
    }
  } else if (style === "quad") {
    for (const side of [-1, 1]) {
      const housing = new THREE.BoxGeometry(0.06, 0.2, 0.5);
      housing.translate(frontX + 0.02, lightY, side * lightZ);
      add("trim", housing);
      for (const zOff of [-0.15, 0, 0.15]) {
        const dot = new THREE.CylinderGeometry(0.055, 0.055, 0.035, 12);
        dot.rotateZ(Math.PI / 2);
        dot.translate(frontX + 0.055, lightY, side * lightZ + zOff);
        add("head", dot);
      }
    }
  } else if (style === "double") {
    // Twin-U LED signature: two squared-off light rings per side, so the
    // fastback reads nothing like the ring-lamp base car at night.
    for (const side of [-1, 1]) {
      const housing = new THREE.BoxGeometry(0.05, 0.155, 0.5);
      housing.translate(frontX - 0.004, lightY, side * lightZ);
      add("trim", housing);
      for (const zOff of [-0.115, 0.115]) {
        const lens = new THREE.BoxGeometry(0.014, 0.125, 0.2);
        lens.translate(frontX + 0.045, lightY, side * lightZ + zOff);
        add("glass", lens);
        for (const yOff of [-0.044, 0.044]) {
          const rail = new THREE.BoxGeometry(0.022, 0.015, 0.17);
          rail.translate(frontX + 0.056, lightY + yOff, side * lightZ + zOff);
          add("head", rail);
        }
        const hook = new THREE.BoxGeometry(0.022, 0.075, 0.015);
        hook.translate(
          frontX + 0.056,
          lightY,
          side * lightZ + zOff + Math.sign(zOff) * 0.085,
        );
        add("head", hook);
      }
    }
  } else if (style === "blade") {
    // Slim wraparound blade: a thin LED line that kicks down at the outer
    // corner, the Maranello family face.
    for (const side of [-1, 1]) {
      const housing = new THREE.BoxGeometry(0.045, 0.085, 0.44);
      housing.translate(frontX + 0.012, lightY + 0.01, side * lightZ);
      add("trim", housing);
      const bar = new THREE.BoxGeometry(0.03, 0.018, 0.38);
      bar.translate(frontX + 0.05, lightY + 0.022, side * lightZ);
      add("head", bar);
      const kick = new THREE.BoxGeometry(0.03, 0.07, 0.018);
      kick.translate(frontX + 0.05, lightY - 0.02, side * (lightZ + 0.19));
      add("head", kick);
    }
  } else if (style === "round") {
    for (const side of [-1, 1]) {
      const housing = new THREE.CylinderGeometry(0.15, 0.15, 0.06, 16);
      housing.rotateZ(Math.PI / 2);
      housing.translate(frontX + 0.015, lightY, side * lightZ);
      add("trim", housing);
      for (const zOff of [-0.07, 0.07]) {
        const lens = new THREE.CylinderGeometry(0.065, 0.065, 0.03, 14);
        lens.rotateZ(Math.PI / 2);
        lens.translate(frontX + 0.05, lightY, side * lightZ + zOff);
        add("head", lens);
      }
    }
  } else {
    // laser slashes
    for (const side of [-1, 1]) {
      const housing = new THREE.BoxGeometry(0.05, 0.1, 0.44);
      housing.translate(frontX + 0.02, lightY, side * lightZ);
      add("trim", housing);
      const bar = new THREE.BoxGeometry(0.035, 0.035, 0.4);
      bar.rotateX(0.12 * side);
      bar.translate(frontX + 0.05, lightY, side * lightZ);
      add("head", bar);
    }
  }

  // lower splitter + intakes
  const splitter = new THREE.BoxGeometry(0.5, 0.06, W * 0.92);
  splitter.translate(half - 0.22, 0.22, 0);
  add("carbon", splitter);
  for (const side of [-1, 1]) {
    const intake = new THREE.BoxGeometry(0.06, 0.12, 0.3);
    intake.translate(half - 0.02, 0.33, side * W * 0.36);
    add("trim", intake);
    const canard = new THREE.BoxGeometry(0.34, 0.018, 0.1);
    canard.rotateY(side * -0.14);
    canard.translate(half - 0.16, 0.26, side * W * 0.44);
    add("carbon", canard);
  }
  if (!simple) {
    // mesh insert for the central radiator scoop
    const scoop = new THREE.BoxGeometry(0.05, 0.15, W * 0.4);
    scoop.translate(frontX + 0.008, 0.33, 0);
    add("trim", scoop);
    for (const zz of [-0.1, 0, 0.1]) {
      const bar = new THREE.BoxGeometry(0.022, 0.13, 0.022);
      bar.translate(frontX + 0.032, 0.33, zz * W);
      add("carbon", bar);
    }
    for (const zz of [-0.13, 0.13]) {
      const fin = new THREE.BoxGeometry(0.12, 0.014, 0.022);
      fin.translate(half - 0.18, 0.19, zz * W);
      add("carbon", fin);
    }
    const drl = new THREE.BoxGeometry(0.02, 0.02, W * 0.52);
    drl.translate(frontX + 0.05, s.belt - 0.5, 0);
    add("head", drl);
    const shut = new THREE.BoxGeometry(0.014, 0.012, W * 0.36);
    shut.translate(half * 0.6, s.belt - 0.06, 0);
    add("trim", shut);
  }

  // hood vents for low cars
  if (s.type === "super" || s.type === "hyper" || s.type === "muscle") {
    for (const side of [-1, 1]) {
      const vent = new THREE.BoxGeometry(0.5, 0.03, 0.16);
      vent.translate(half * 0.55, s.belt - 0.005, side * 0.28);
      add("carbon", vent);
    }
  }

  // ── rear end ──────────────────────────────────────────────
  const rearX = -half + 0.005;
  const tailY = s.belt - 0.2;
  if (sig === "ev") {
    const bar = new THREE.BoxGeometry(0.05, 0.032, W * 0.9);
    bar.translate(rearX - 0.005, tailY, 0);
    add("tail", bar);
    for (const side of [-1, 1]) {
      const cap = new THREE.BoxGeometry(0.05, 0.058, 0.16);
      cap.translate(rearX - 0.005, tailY, side * W * 0.4);
      add("tail", cap);
    }
  } else if (sig === "bmw") {
    if (s.lights === "double") {
      // The fastback gets stacked twin blades instead of the base car's
      // L-shaped drop, so the two BMWs read apart in the mirror at night.
      for (const side of [-1, 1]) {
        for (const yOff of [-0.042, 0.042]) {
          const bar = new THREE.BoxGeometry(0.05, 0.026, W * 0.3);
          bar.translate(rearX - 0.005, tailY + 0.03 + yOff, side * W * 0.3);
          add("tail", bar);
        }
      }
      const bridge = new THREE.BoxGeometry(0.04, 0.014, W * 0.42);
      bridge.translate(rearX - 0.005, tailY + 0.03, 0);
      add("tail", bridge);
    } else {
      // horizontal blade + vertical drop, the G20-style L signature
      for (const side of [-1, 1]) {
        const horiz = new THREE.BoxGeometry(0.05, 0.055, W * 0.26);
        horiz.translate(rearX - 0.005, tailY + 0.055, side * W * 0.315);
        add("tail", horiz);
        const drop = new THREE.BoxGeometry(0.05, 0.15, 0.05);
        drop.translate(rearX - 0.005, tailY - 0.02, side * W * 0.415);
        add("tail", drop);
      }
      const bridge = new THREE.BoxGeometry(0.04, 0.018, W * 0.34);
      bridge.translate(rearX - 0.005, tailY + 0.055, 0);
      add("tail", bridge);
    }
  } else if (sig === "merc") {
    for (const side of [-1, 1]) {
      const lamp = new THREE.BoxGeometry(0.05, 0.048, W * 0.3);
      lamp.translate(rearX - 0.005, tailY, side * W * 0.28);
      add("tail", lamp);
    }
  } else {
    const bar = new THREE.BoxGeometry(0.05, 0.05, W * 0.66);
    bar.translate(rearX - 0.005, tailY, 0);
    add("tail", bar);
  }
  if (sig !== "ev" && sig !== "bmw") {
    const housing = new THREE.BoxGeometry(0.04, 0.11, W * 0.86);
    housing.translate(rearX - 0.02, tailY + 0.005, 0);
    add("trim", housing);
    const bar = new THREE.BoxGeometry(0.03, 0.03, W * 0.8);
    bar.translate(rearX + 0.004, tailY + 0.035, 0);
    add("tail", bar);
    for (const side of [-1, 1]) {
      const tip = new THREE.BoxGeometry(0.03, 0.058, 0.12);
      tip.translate(rearX + 0.004, tailY, side * W * 0.42);
      add("tail", tip);
    }
  }
  for (const side of [-1, 1]) {
    const reverse = new THREE.BoxGeometry(0.04, 0.05, 0.08);
    reverse.translate(rearX - 0.01, 0.48, side * W * 0.34);
    add("plate", reverse);
    const reflector = new THREE.BoxGeometry(0.035, 0.03, 0.12);
    reflector.translate(rearX - 0.012, 0.33, side * W * 0.38);
    add("signal", reflector);
  }
  if (!simple) {
    for (const side of [-1, 1]) {
      const rev = new THREE.BoxGeometry(0.03, 0.035, 0.07);
      rev.translate(rearX - 0.028, 0.55, side * W * 0.16);
      add("plate", rev);
    }
    const tailLow = new THREE.BoxGeometry(0.035, 0.03, W * 0.7);
    tailLow.translate(rearX - 0.02, 0.42, 0);
    add("tail", tailLow);
  }
  const badge = new THREE.CylinderGeometry(0.052, 0.052, 0.014, 20);
  badge.rotateZ(Math.PI / 2);
  badge.translate(rearX - 0.02, s.belt - 0.06, 0);
  add("chrome", badge);
  const plateGeo = new THREE.BoxGeometry(0.03, 0.13, 0.42);
  plateGeo.translate(rearX - 0.02, 0.5, 0);
  add("plate", plateGeo);
  const diffuser = new THREE.BoxGeometry(0.3, 0.1, W * 0.82);
  diffuser.translate(-half + 0.16, 0.24, 0);
  add("carbon", diffuser);
  if (
    !simple &&
    (s.type === "super" ||
      s.type === "hyper" ||
      s.type === "coupe" ||
      s.type === "muscle")
  ) {
    for (const zz of [-0.28, -0.14, 0, 0.14, 0.28]) {
      const fin = new THREE.BoxGeometry(0.26, 0.08, 0.02);
      fin.translate(-half + 0.16, 0.22, zz * W);
      add("carbon", fin);
    }
  }
  const drive = def.drive || "RWD";
  const exhaustCount = s.exhaust ?? (drive === "FWD" ? 1 : 2);
  if (exhaustCount > 0) {
    const tipR = drive === "AWD" ? 0.042 : drive === "FWD" ? 0.04 : 0.048;
    const off =
      exhaustCount === 1
        ? [0]
        : exhaustCount >= 4
          ? [-0.28, -0.16, 0.16, 0.28]
          : [-0.28, 0.28];
    for (const zN of off) {
      const pipe = new THREE.CylinderGeometry(tipR, tipR * 1.06, 0.16, 10);
      pipe.rotateZ(Math.PI / 2);
      pipe.translate(-half - 0.04, 0.3, zN * W);
      add("chrome", pipe);
      if (!simple) {
        const bore = new THREE.CylinderGeometry(
          tipR * 0.62,
          tipR * 0.62,
          0.05,
          8,
        );
        bore.rotateZ(Math.PI / 2);
        bore.translate(-half - 0.11, 0.3, zN * W);
        add("trim", bore);
      }
    }
  }

  // spoiler
  const spoilerId = cosmetic.spoiler || s.wing || "lip";
  const spoilerDef = SPOILERS.find((sp) => sp.id === spoilerId) || SPOILERS[1];
  if (spoilerDef.id === "lip" || spoilerDef.id === "none") {
    if (spoilerDef.id === "lip") {
      const lip = new THREE.BoxGeometry(0.22, 0.04, W * 0.68);
      lip.translate(-half + 0.13, s.belt + 0.02, 0);
      add("carbon", lip);
    }
  } else if (spoilerDef.id === "duck") {
    const duck = new THREE.BoxGeometry(0.34, 0.075, W * 0.76);
    duck.rotateZ(-0.16);
    duck.translate(-half + 0.2, s.belt + 0.07, 0);
    add("paint", duck);
  } else if (spoilerDef.id === "gt") {
    const wing = new THREE.BoxGeometry(0.4, 0.035, W * 0.86);
    wing.translate(-half + 0.28, s.belt + 0.34, 0);
    add("carbon", wing);
    for (const side of [-1, 1]) {
      const strut = new THREE.BoxGeometry(0.07, 0.33, 0.05);
      strut.translate(-half + 0.27, s.belt + 0.17, side * W * 0.32);
      add("carbon", strut);
    }
  }

  // ── neon underglow ────────────────────────────────────────
  let neonMesh = null;
  const neonDef = NEONS.find((n) => n.id === (cosmetic.neon || "none"));
  if (neonDef && neonDef.hex) {
    const neonMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(neonDef.hex).multiplyScalar(1.5),
      transparent: true,
      opacity: 0.7,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    const geo = new THREE.PlaneGeometry(W * 1.3, L * 1.1);
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, 0.05, 0);
    neonMesh = new THREE.Mesh(geo, neonMat);
    neonMesh.renderOrder = 2;
  }

  // ── assemble ──────────────────────────────────────────────
  const root = new THREE.Group();
  const model = new THREE.Group();
  model.rotation.y = -Math.PI / 2;
  root.add(model);

  // The car's shadow while it is moving. The directional shadow map is refreshed
  // on a cadence to keep the depth pass off the frame budget, which put a driving
  // car's mapped shadow metres behind the car, so above a walk the car is taken
  // out of that map and this footprint carries it instead — welded to the body, so
  // it cannot lag. See Vehicle._updateShadowBlob.
  const blobSpec = { w: W * 1.5, l: L * 1.3, y: 0.045, opacity: 0.6 };
  let blob = null;
  if (!fleet) {
    const blobGeo = new THREE.PlaneGeometry(blobSpec.w, blobSpec.l);
    blobGeo.rotateX(-Math.PI / 2);
    blob = new THREE.Mesh(
      blobGeo,
      new THREE.MeshBasicMaterial({
        map: contactShadowTexture(),
        transparent: true,
        opacity: blobSpec.opacity,
        depthWrite: false,
        color: 0x000000,
      }),
    );
    blob.position.y = blobSpec.y;
    blob.renderOrder = 1;
    root.add(blob);
  }

  const bodyPivot = new THREE.Group();
  bodyPivot.position.y = 0.5 + rideHeight;
  model.add(bodyPivot);

  const matMap = {
    paint,
    trim,
    carbon,
    chrome,
    glass,
    head,
    tail,
    signal,
    rim,
    tire: tireMat,
    brake: brakeMat,
    caliper: caliperMat,
    interior,
    leather,
    stitching,
    lining,
    screen,
    rubber,
    brushedMetal,
    ambient,
    plate,
  };

  for (const [key, geos] of batches) {
    const mat = matMap[key];
    if (!mat || !geos.length) continue;
    const prepared = geos.map((g) => {
      if (!g.index) return g;
      const flat = g.toNonIndexed();
      g.dispose();
      return flat;
    });
    let merged;
    try {
      merged =
        prepared.length === 1 ? prepared[0] : mergeGeometries(prepared, false);
    } catch (err) {
      console.warn("car merge failed", key, err);
      continue;
    }
    if (!merged) continue;
    merged.translate(0, -0.5 - rideHeight, 0);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.userData.bodyPart = key;
    mesh.castShadow = !simple;
    mesh.receiveShadow = false;
    bodyPivot.add(mesh);
    if (prepared.length > 1) prepared.forEach((g) => g.dispose());
  }

  if (neonMesh) {
    bodyPivot.add(neonMesh);
    neonMesh.position.y = -0.5 - rideHeight;
  }

  // ── damage hood ────────────────────────────────────────────
  // A car driven to 0% condition pops its bonnet. The body is one merged skin,
  // so the opened panel and the bay beneath it are a separate assembly that
  // stays switched off until the engine dies — an invisible group costs no draw
  // call, which matters on a split screen with four of these.
  //
  // Profile space is x forward / y up / z across, and the sheet lies roughly
  // flat at `belt` from the cowl (x = half * 0.18) out to the nose. The hinge
  // therefore sits at the cowl, and a positive turn about z lifts the front edge.
  let hood = null;
  if (!simple) {
    const hingeX = half * 0.18;
    const hoodLen = half * 0.46;
    const hoodW = W * 0.84;
    const bayY = s.belt - 0.5 - rideHeight + 0.05;
    const hoodGroup = new THREE.Group();
    hoodGroup.visible = false;
    bodyPivot.add(hoodGroup);

    // The bay fills the space the closed hood used to occupy. It is a shade
    // proud of the body line because the sheet is crowned through the middle,
    // and anything lower showed the intact hood through the gap.
    const bay = new THREE.Mesh(
      new THREE.BoxGeometry(hoodLen, 0.34, hoodW),
      lining,
    );
    bay.position.set(hingeX + hoodLen / 2, bayY - 0.16, 0);
    hoodGroup.add(bay);
    const block = new THREE.Mesh(
      new THREE.BoxGeometry(hoodLen * 0.5, 0.2, hoodW * 0.62),
      trim,
    );
    block.position.set(hingeX + hoodLen * 0.5, bayY + 0.03, 0);
    hoodGroup.add(block);
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(
        new THREE.BoxGeometry(hoodLen * 0.9, 0.07, 0.06),
        carbon,
      );
      rail.position.set(hingeX + hoodLen / 2, bayY + 0.02, side * hoodW * 0.42);
      hoodGroup.add(rail);
    }

    const hinge = new THREE.Group();
    hinge.position.set(hingeX, bayY + 0.02, 0);
    hoodGroup.add(hinge);
    const panel = new THREE.Mesh(
      new THREE.BoxGeometry(hoodLen, 0.055, hoodW),
      paint,
    );
    panel.position.set(hoodLen / 2, 0, 0);
    panel.castShadow = true;
    hinge.add(panel);
    hood = { group: hoodGroup, hinge };
  }

  // wheels
  const wheels = [];
  const rimGeo = fleet
    ? fleetRimGeometry(rimData.id, wheelR * 0.69)
    : wheelRimGeometry(rimData.id, wheelR * 0.69);
  const tireAssets = fleet
    ? fleetTireAssets(wheelR - 0.09, 0.095, 22, {
        color: 0x08090a,
        roughness: 0.94,
        metalness: 0.02,
      })
    : null;
  const tireGeo = tireAssets
    ? tireAssets.geo
    : new THREE.TorusGeometry(wheelR - 0.09, 0.095, 8, 22);
  const rimDepth = rimData.id === "deep" ? 0.2 : 0.13;
  const rimFaceZ = rimDepth * 0.5;
  let discFront, discRear, discHat, discCap, calFront, calRear;
  if (!simple) {
    discFront = new THREE.CylinderGeometry(
      wheelR * 0.62,
      wheelR * 0.62,
      0.03,
      20,
    );
    discFront.rotateX(Math.PI / 2);
    discRear = new THREE.CylinderGeometry(
      wheelR * 0.5,
      wheelR * 0.5,
      0.026,
      18,
    );
    discRear.rotateX(Math.PI / 2);
    discHat = new THREE.CylinderGeometry(
      wheelR * 0.32,
      wheelR * 0.32,
      0.07,
      12,
    );
    discHat.rotateX(Math.PI / 2);
    discCap = new THREE.CylinderGeometry(
      wheelR * 0.14,
      wheelR * 0.14,
      0.035,
      12,
    );
    discCap.rotateX(Math.PI / 2);
    calFront = new THREE.BoxGeometry(0.1, 0.26, 0.12);
    calFront.translate(wheelR * 0.62, 0, 0.01);
    calRear = new THREE.BoxGeometry(0.085, 0.2, 0.1);
    calRear.translate(wheelR * 0.5, 0, 0.01);
  }

  for (const front of [true, false]) {
    for (const side of [-1, 1]) {
      const steer = new THREE.Group();
      steer.position.set(
        front ? wb / 2 : -wb / 2,
        wheelR,
        side * (W / 2 - 0.1),
      );
      const spin = new THREE.Group();
      steer.add(spin);

      if (!fleet) {
        const tire = new THREE.Mesh(tireGeo, tireMat);
        tire.castShadow = !simple;
        spin.add(tire);
      }

      // A fleet rim is instanced by the traffic system like the tyres, so it
      // keeps no mesh on the car at all.
      const rimMesh = fleet ? null : new THREE.Mesh(rimGeo, rim);
      if (rimMesh) spin.add(rimMesh);

      if (!simple) {
        const disc = new THREE.Mesh(front ? discFront : discRear, brakeMat);
        disc.position.z = -0.02;
        spin.add(disc);
        const hat = new THREE.Mesh(discHat, brakeMat);
        hat.position.z = -0.06;
        spin.add(hat);
        const caliper = new THREE.Mesh(front ? calFront : calRear, caliperMat);
        caliper.position.z = -0.03;
        caliper.rotation.z = 0.6;
        spin.add(caliper);
        const cap = new THREE.Mesh(discCap, chrome);
        cap.position.z = rimFaceZ;
        spin.add(cap);
      }

      if (side < 0) spin.rotation.y = Math.PI;

      model.add(steer);
      wheels.push({
        steer,
        spin,
        front,
        side,
        radius: wheelR,
        x: front ? wb / 2 : -wb / 2,
        z: side * (W / 2 - 0.1),
        rim: rimMesh,
        rimAssets: fleet ? { geo: rimGeo, mat: rim } : null,
        tire: tireAssets,
      });
    }
  }

  // Damage read-out: a handful of flush fender/bumper patches that setDent()
  // crumples and darkens the paint against. Hidden at rest, deterministic, and
  // shared with the paint material so it never leaks or adds a draw at level 0.
  const dents = [];
  if (!simple) {
    const dentDefs = [
      { x: half - 0.14, y: 0.5, z: W / 2 - 0.03, sy: 0.3, ax: 0.5 },
      { x: half - 0.14, y: 0.5, z: -(W / 2 - 0.03), sy: 0.3, ax: -0.5 },
      { x: -half + 0.14, y: 0.55, z: W / 2 - 0.03, sy: 0.32, ax: 0.4 },
      { x: -half + 0.14, y: 0.55, z: -(W / 2 - 0.03), sy: 0.32, ax: -0.4 },
    ];
    for (const d of dentDefs) {
      const g = new THREE.BoxGeometry(0.46, d.sy, 0.05);
      const m = new THREE.Mesh(g, paint);
      m.castShadow = true;
      const by = d.y - 0.5 - rideHeight;
      m.position.set(d.x, by, d.z);
      m.userData.base = { x: d.x, y: by, z: d.z, nz: Math.sign(d.z), ax: d.ax };
      m.visible = false;
      bodyPivot.add(m);
      dents.push(m);
    }
  }

  function setDent(level) {
    const lv = Math.min(1, Math.max(0, level || 0));
    paint.color.copy(paintBase.color).multiplyScalar(1 - 0.5 * lv);
    paint.roughness = paintBase.roughness + 0.35 * lv;
    paint.clearcoat = paintBase.clearcoat * (1 - 0.85 * lv);
    for (const m of dents) {
      const b = m.userData.base;
      m.visible = lv > 0.01;
      m.position.set(b.x + lv * 0.05, b.y + lv * 0.03, b.z - b.nz * lv * 0.09);
      m.rotation.set(b.ax * lv, 0, (b.nz > 0 ? 0.3 : -0.3) * lv);
      m.scale.set(1, 1 + lv * 0.15, 1);
    }
  }

  return {
    root,
    model,
    body: bodyPivot,
    wheels,
    materials,
    setDent,
    hood,
    shadowBlob: blob,
    blobSpec,
    neonMesh,
    dims: { length: L, width: W, height: H, wheelbase: wb, wheelR },
    rideHeight,
  };
}

export function disposeCarModel(car) {
  car.root.traverse((o) => {
    if (o.isMesh) {
      o.geometry?.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => m?.dispose());
    }
  });
}
