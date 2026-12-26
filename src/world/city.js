// City world: generates renderable districts, roads, landmarks, parkour towers,
// scheduled ambience, and spatial colliders consumed by navigation and physics.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  ROAD_LINES,
  RING,
  ROAD_WIDTH,
  WORLD_BOUNDS,
  GARAGE,
  DEALER,
  LANDMARKS,
  COAST_BRIDGES,
  AVENUES,
  GREEN_CELLS,
} from "../data.js";
import { mulberry32, clamp, lerp, createCanvas } from "../util.js";
import { buildBusModel, BUS_DEF, COACH_DEF } from "../game/traffic.js";
import {
  APEX_TOWER,
  APEX_TOWER_DOORS,
  APEX_TOWER_DOOR_FRAME,
  APEX_TOWER_FURNITURE,
  createTowerWallColliders,
  createTowerInteriorColliders,
  createTowerDoorCollider,
  createTowerDoorController,
  syncTowerDoorCollider,
} from "./apex-tower.js";

const BLOCK_HALF = 64;
const CELL = 60;
const N_BLOCKS = 11;
// Collision cells are addressed by number, not by a "ix,iz" string: the query
// runs sixty to a hundred times a frame — once per wheel of every traffic car,
// rival and the player — and each of those used to fabricate several short
// strings, which is garbage the collector has to clear eventually, in a pause
// nobody can explain.
const cellKey = (ix, iz) => (ix + 512) * 1024 + (iz + 512);
// A timetable board is a 2048-pixel canvas repainted once a second while the
// live countdowns run. Past this distance the type is smaller than a readable
// glyph on screen, so the repaint and its texture upload wait until the driver
// is close enough to read the board.
const BOARD_READ_RANGE = 190;

// Flatten the avenue polylines once: everything that has to know whether a
// point is on a boulevard (surface grip, kerb trimming, building pruning)
// reads these segments.
const AVENUE_SEGS = [];
for (const a of AVENUES) {
  for (let i = 0; i < a.pts.length - 1; i++) {
    const [x0, z0] = a.pts[i];
    const [x1, z1] = a.pts[i + 1];
    AVENUE_SEGS.push({ x0, z0, x1, z1, half: a.width / 2, id: a.id });
  }
}

function distToSeg(px, pz, s) {
  const dx = s.x1 - s.x0,
    dz = s.z1 - s.z0;
  const t = clamp(
    ((px - s.x0) * dx + (pz - s.z0) * dz) / (dx * dx + dz * dz || 1),
    0,
    1,
  );
  return Math.hypot(px - (s.x0 + dx * t), pz - (s.z0 + dz * t));
}

function avenueDist(x, z) {
  let d = Infinity;
  for (const s of AVENUE_SEGS) {
    const v = distToSeg(x, z, s);
    if (v < d) {
      d = v;
      if (d < 1) break;
    }
  }
  return d;
}

// Signed distance to the nearest boulevard edge: negative on the carriageway.
function avenueClearance(x, z) {
  let best = Infinity;
  for (const s of AVENUE_SEGS) {
    const v = distToSeg(x, z, s) - s.half;
    if (v < best) {
      best = v;
      if (best < -40) return best;
    }
  }
  return best;
}

// Harbour cable bridges share one profile so the ramp, deck and lookout
// heights line up exactly with groundHeightAt().
const BRIDGE_DECK = { x0: 1107, x1: 1337, half: 10.5, y: 1.9 };
const BRIDGE_RAMP = { x0: 1029, x1: 1107 };
const BRIDGE_ISLAND = { x0: 1337, x1: 1390, half: 32 };

const SIGNAL_LINES = ROAD_LINES.filter((l) => Math.abs(l) <= 560);
const SIGNAL_CYCLE = 22;
const SIGNAL_GREEN_T = 8.6;
const SIGNAL_AMBER_T = 2.2;
// Where the painted stop line sits on each approach, measured back from the
// junction centre. It is the line drivers must stay behind, so it is returned by
// signalAt rather than being guessed at from the centre.
const SIGNAL_STOP_LINE = 23.6;
const SIGNAL_RED = new THREE.Color(0xff2b1c).multiplyScalar(3.4);
// Every red beacon, gate lamp and tower warning light in the city is painted
// with this one material, so switching it dark is what takes the red lights out
// of a race without hiding the fixtures themselves.
const TAIL_RED = new THREE.Color(0xff2a2a).multiplyScalar(1.8);
const TAIL_DARK = new THREE.Color(0x1b1d22);
const SIGNAL_AMBER = new THREE.Color(0xffab24).multiplyScalar(2.6);
const SIGNAL_GREEN = new THREE.Color(0x36ff8c).multiplyScalar(2.8);
const SIGNAL_DARK = new THREE.Color(0x0c0e10);
const SIGNAL_OFF = new THREE.Color(0x0c0e10);

// Scheduled jet movements. These are seconds of accumulated world time — the
// same unit `update()` feeds dt in, and the clock is seeded from the device
// clock — so 3600 of them is one hour on the in-game timeline. Every field works
// both halves of its own timetable on the same 45-minute grid, with its
// departures on a quarter-hour and its landings twenty minutes past them, so a
// board can print clean times and the strip is never asked for both at once.
const PLANE_SLOT_SEC = 2700; // 45 min: one movement a field, out and in
const PLANE_FIELD_NUDGE = 900; // 15 min between the three fields' phases
const PLANE_LAND_PHASE = 1200; // 20 min past a field's departures it takes one in
// The places a scheduled jet is drawn to and from. The board walks this list in
// step with the slot number, so a given slot always reads the same city and the
// arrivals column is the reciprocal of the departures column.
const FLIGHT_DESTS = [
  "NORTHGATE",
  "HARBOUR VIEW",
  "SILVERLAKE",
  "PORT ALDER",
  "EASTMERE",
  "KESTREL BAY",
  "OLD TOWN",
  "GRANITE FALLS",
  "MARLOWE",
  "WESTON PARK",
  "SEVERN CROSS",
  "AURORA FLATS",
];

// ── Airfield extents ────────────────────────────────────────────────────────
// Every one of the three fields owns TWO city blocks side by side, so a field
// measures 286 m along x by 126 m along z instead of one cramped 126 m square.
// The street that used to run between the two blocks is gone: the field swallows
// it, the apron is poured over the whole site, and the perimeter wall is solid on
// every face but the gated one. A lane that ends in a fence is worse than no lane,
// so the same box is what the routing graph and the maps are told to leave alone —
// see `AIRFIELD_SITES`, which nav.js and hud.js both read.
// All numbers are metres, LOCAL to the field centre. The runway axis is +x, so a
// departure rolls east and climbs toward +x, which is what `_updatePlanes` does.
const FIELD_L = 286; // two blocks, end to end
const FIELD_HL = FIELD_L / 2; // 143
const FIELD_D = 126; // one block deep, so no cross street is lost
const FIELD_HD = FIELD_D / 2; // 63
const WALL_T = 2.5; // perimeter wall band, laid inside the site line
const GATE_W = 14; // gated vehicle opening in the west face of the wall
// ── The passenger half: one 40 m strip, a parallel taxiway and four gates ─────
// The strip is 200 m long — longer than two single-block runways laid end to end —
// and stops at local x 66 so the ramp can have the rest of the field. Its
// centre is at z -38, so it spans -58..-18 and the edge lights stay inside the
// perimeter wall.
const RWY_B = {
  axis: "x",
  w: 40,
  l: 200,
  x: -34,
  z: -38,
  digits: ["27", "09"],
};
// The taxiway the departures line up on, 2 m south of the strip. Its centre is 19 m
// clear of the gate row's tail line, which is exactly a 16.8 m half-span plus 2 m,
// so a jet can taxi past a parked airframe without putting a wingtip through it.
const TWY_B = { axis: "x", w: 16, l: 200, x: -34, z: -8 };
// Gate row: five stands nose-in on the terminal. A jet from `_airlinerParts()` is
// 48.9 m long and 48.1 m wide over everything, and at yaw 0 its LENGTH runs along
// z and its SPAN along x, so 0.7 is the largest scale the apron depth allows
// (airframe from z 10.8 to 45, terminal face at 46.5) while 38 m centres keep every
// wingtip clear of its neighbour. Four of them are painted gates with a bridge;
// the fifth, -7, is the arrival stand the timetabled landing parks on.
const STAND_B = { z: 28.8, slots: [-121, -83, -45, 45], lead: 44, s: 0.7 };
// Departure hold: the west end of the strip, lined up on the centreline facing east,
// so the roll uses the whole 200 m and the jet lifts off past the far threshold.
const HOLD_B = { x: -118, z: -38, yaw: Math.PI / 2 };
// How far the roll runs before rotation, in local metres along +x.
const ROLL_B = 175;
// The route an outbound jet walks. It lives on gate stand -121 — the westernmost
// gate, which therefore carries no scenery airframe — nose out, so it leaves under
// its own power instead of waiting for a push-back. From the stand it runs south
// down the gate's own lead-in paint to the taxiway, holds short at the strip edge,
// and only crosses onto the centreline when nothing is rolling out. Headings are
// in the field's frame, where the airframe's nose points along +z: 0 is +z, PI/2
// is +x, and PI or -PI is -z. The line-up leg therefore ends at -3PI/2, which is
// the departure heading written the short way round: a plain PI/2 there makes the
// jet swing two hundred and seventy degrees instead of ninety.
const STAGE_B = { x: -121, z: 22, yaw: Math.PI };
const STAGE_LEGS = [
  { to: [-121, -8], yaw: -Math.PI, sec: 24 },
  { to: [HOLD_B.x, HOLD_B.z], yaw: (-3 * Math.PI) / 2, sec: 18 },
];
// Where the arrival leaves the strip: 63 m past its touchdown point and exactly
// 30 m west of its stand, so the turn onto the taxiway is one 45° diagonal that
// runs the way its heading swings — a jet cornering sideways is the worst thing
// an animation like this can do.
const EXIT_B = { x: -37, z: -38 };
// The arrival stand. It keeps the gate row's 38 m pitch to the -45 jet, but sits
// 7 m north of the painted row: on the row itself the wingtip reached over the
// south perimeter wall, so the timetabled landing parked half inside the fence.
const ARRIVE_B = { x: -7, z: 22, s: STAND_B.s };
// The hardstanding between the taxiway and the gate line. The gap is 11.7 m, so
// 0.22 is the largest airframe that can sit in it without reaching over the
// taxiway edge on one side or the gate tails on the other, and the centres are
// chosen to stand clear of every gate lead-in line and of the arrival's taxi path.
const GA_B = { z: 5.85, s: 0.22, slots: [-110, -70, -34, 30, 58] };

// The city blocks each big field owns, as `x,z` cell keys. The block loop claims
// every one of them as airside land — no sidewalk slab, no buildings, no street
// furniture. The field CENTRES are not here: a centre sits on the street the field
// swallowed, which is not a block cell.
const FIELD_CELLS = new Set([
  "160,800",
  "320,800",
  "0,800",
  "0,640",
  "160,-800",
  "320,-800",
]);

// Every airfield site in the city as a WORLD axis-aligned box: centre plus the half
// extents. `hw`/`hd` are already turned by the field's own yaw, so this is what a
// tree planter has to test — the north-west boulevard used to run within thirty
// metres of an apron and drop saplings inside the fence. Exported because the
// routing graph has to drop the legs the fields swallowed, and the maps have to
// stop drawing a street that now ends in a wall.
export const AIRFIELD_SITES = [
  { x: 240, z: 800, hw: FIELD_HL, hd: FIELD_HD },
  { x: 0, z: 720, hw: FIELD_HD, hd: FIELD_HL },
  { x: 240, z: -800, hw: FIELD_HL, hd: FIELD_HD },
];

export function inAirfieldSite(x, z, pad = 4) {
  for (const s of AIRFIELD_SITES) {
    if (Math.abs(x - s.x) < s.hw + pad && Math.abs(z - s.z) < s.hd + pad)
      return true;
  }
  return false;
}

// How far each facade albedo drops after dark. Glass towers go nearly black so
// the sky reflection and lit windows carry them; masonry and render hold onto
// more of their colour under street lamps.
const FACADE_NIGHT = {
  glass: 0.42,
  metal: 0.62,
  modern: 0.88,
  brick: 0.86,
  old: 0.86,
};

// Street-lamp pooling grid: only the nine cells around the driver are searched.
const LAMP_CELL = 90;
const LAMP_RADIUS2 = 60 * 60;
const lampCellKey = (ix, iz) => (ix + 512) * 4096 + (iz + 512);

function signalPhase(t, second) {
  const c =
    (((t + (second ? SIGNAL_CYCLE / 2 : 0)) % SIGNAL_CYCLE) + SIGNAL_CYCLE) %
    SIGNAL_CYCLE;
  if (c < SIGNAL_GREEN_T) return "green";
  if (c < SIGNAL_GREEN_T + SIGNAL_AMBER_T) return "amber";
  return "red";
}

function facadeCanvas(style, seed, variant = 0) {
  const rnd = mulberry32(seed);
  const { canvas, ctx } = createCanvas(256, 384);
  const { canvas: eCanvas, ctx: ectx } = createCanvas(256, 384);
  ectx.fillStyle = "#000";
  ectx.fillRect(0, 0, 256, 384);

  // Palettes are authored for daylight: at noon the sun is the main light and
  // the facade albedo has to carry real tone. Night dims the base colour per
  // style in update() so lit windows still read as the bright part of a tower.
  // Three variants per style: one shared facade texture made every tower on a
  // street read as the same building, no matter how the UVs were shifted.
  const palettes = {
    glass: [
      {
        base: "#2a3b4c",
        win: "#3a5670",
        lit: "#cfe7ff",
        cols: 3,
        rows: 3,
        band: true,
      },
      {
        base: "#33424e",
        win: "#45627a",
        lit: "#d8ecff",
        cols: 4,
        rows: 4,
        band: true,
      },
      {
        base: "#26333d",
        win: "#2f465c",
        lit: "#c4e0ff",
        cols: 2,
        rows: 3,
        band: true,
      },
    ],
    modern: [
      {
        base: "#8c9299",
        win: "#26313d",
        lit: "#ffd79e",
        cols: 2,
        rows: 3,
        band: false,
      },
      {
        base: "#9c968b",
        win: "#2a2f36",
        lit: "#ffcf92",
        cols: 3,
        rows: 4,
        band: false,
      },
      {
        base: "#7f858c",
        win: "#232c36",
        lit: "#ffe0b0",
        cols: 2,
        rows: 4,
        band: false,
      },
    ],
    brick: [
      {
        base: "#63443c",
        win: "#242c36",
        lit: "#ffc579",
        cols: 2,
        rows: 3,
        band: false,
      },
      {
        base: "#6f4a39",
        win: "#1f2731",
        lit: "#ffbe6a",
        cols: 3,
        rows: 3,
        band: false,
      },
      {
        base: "#57443f",
        win: "#28303a",
        lit: "#ffcd8c",
        cols: 2,
        rows: 4,
        band: false,
      },
    ],
    metal: [
      {
        base: "#4c525a",
        win: "#212a34",
        lit: "#b9dcff",
        cols: 4,
        rows: 2,
        band: false,
      },
      {
        base: "#565a52",
        win: "#232b30",
        lit: "#cfe6ff",
        cols: 3,
        rows: 2,
        band: false,
      },
      {
        base: "#414b55",
        win: "#1d242c",
        lit: "#aed4ff",
        cols: 5,
        rows: 3,
        band: false,
      },
    ],
    old: [
      {
        base: "#6d675c",
        win: "#232b35",
        lit: "#ffd79e",
        cols: 2,
        rows: 3,
        band: false,
      },
      {
        base: "#786f5f",
        win: "#262d36",
        lit: "#ffe0ae",
        cols: 3,
        rows: 3,
        band: false,
      },
      {
        base: "#635f56",
        win: "#202830",
        lit: "#ffcb8a",
        cols: 2,
        rows: 4,
        band: false,
      },
    ],
  };
  const list = palettes[style] || palettes.modern;
  const p = list[variant % list.length];
  ctx.fillStyle = p.base;
  ctx.fillRect(0, 0, 256, 384);

  // subtle facade grain
  for (let i = 0; i < 1200; i++) {
    const g = Math.floor(rnd() * 30);
    ctx.fillStyle = `rgba(${g},${g},${g},0.06)`;
    ctx.fillRect(rnd() * 256, rnd() * 384, 2, 2);
  }

  // floor separation lines
  ctx.strokeStyle = "rgba(0,0,0,0.28)";
  ctx.lineWidth = 2;
  for (let r = 0; r <= p.rows; r++) {
    const y = (r / p.rows) * 384;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(256, y);
    ctx.stroke();
  }

  const cols = p.cols,
    rows = p.rows;
  const cellW = 256 / cols,
    cellH = 384 / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const padX = p.band ? 3 : 9;
      const padY = 9;
      const x = c * cellW + padX;
      const y = r * cellH + padY;
      const w = cellW - padX * 2;
      const h = cellH - padY * 2;

      ctx.fillStyle = p.win;
      ctx.fillRect(x, y, w, h);
      // window reflection gradient
      const grd = ctx.createLinearGradient(x, y, x + w, y + h);
      grd.addColorStop(0, "rgba(150,190,224,0.22)");
      grd.addColorStop(0.5, "rgba(70,105,130,0.05)");
      grd.addColorStop(1, "rgba(10,15,20,0.20)");
      ctx.fillStyle = grd;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = "rgba(8,12,16,0.75)";
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, w, h);

      // random lit windows, emissive only: the albedo has to stay an unlit
      // window during the day, or every building looks occupied at noon.
      const litRoll = rnd();
      if (litRoll < 0.42) {
        const warm = rnd();
        const litColor = warm < 0.65 ? p.lit : "#a9d6ff";
        ectx.fillStyle = litColor;
        ectx.globalAlpha = 0.45 + rnd() * 0.55;
        ectx.fillRect(x + 2, y + 2, w - 4, h - 4);
        ectx.globalAlpha = 1;
        // blinds
        if (rnd() < 0.4) {
          ectx.fillStyle = "rgba(0,0,0,0.45)";
          ectx.fillRect(x + 2, y + 2, w - 4, (h - 4) * 0.4);
        }
      }
    }
  }

  // mullions for glass towers
  if (style === "glass") {
    ctx.strokeStyle = "rgba(10,14,20,0.65)";
    ctx.lineWidth = 3;
    for (let c = 0; c <= cols; c++) {
      const x = (c / cols) * 256;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 384);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  // Facades carry the densest set of straight lines in the frame — mullions,
  // window rows, blinds — and a tower is read at a steep oblique angle from the
  // street, so this sampler needs the same help the ground textures get. At 4 the
  // verticals broke into a shimmer that changed shape every time the car turned.
  // three.js clamps this to whatever the GPU actually supports.
  tex.anisotropy = 8;
  const eTex = new THREE.CanvasTexture(eCanvas);
  eTex.wrapS = eTex.wrapT = THREE.RepeatWrapping;
  eTex.colorSpace = THREE.SRGBColorSpace;
  return { map: tex, emissive: eTex };
}

function asphaltTexture(seed = 7, sz = 1024) {
  // Doubling the source costs nothing per frame — the road still samples one
  // texel per screen pixel per mip — but it doubles the mipmap chain, so the
  // aggregate and the tar seams stay readable a level deeper in instead of
  // averaging to flat grey. Feature sizes scale with the canvas to keep the
  // world scale of each blotch; the grain gets both denser and finer, which is
  // what the low chase camera actually resolves on the tarmac.
  const SZ = sz;
  const K = SZ / 512;
  // Counts follow the area, not the side length: a tile twice as wide has to
  // carry four times the blotches and grain, or the same square of road would
  // come out sparser at the higher resolution and the detail win would be the
  // only difference between the two.
  const A = (K * K) / 4;
  const { canvas, ctx } = createCanvas(SZ, SZ);
  const rnd = mulberry32(seed);
  ctx.fillStyle = "#24282d";
  ctx.fillRect(0, 0, SZ, SZ);
  // Large repair blotches come first: fine grain alone mipmaps down to a flat
  // grey by the time it reaches the chase camera, and the street loses all
  // sense of scale. These read as repaved patches a few metres across.
  for (let i = 0; i < Math.round(12 * A); i++) {
    const x = rnd() * SZ,
      y = rnd() * SZ;
    const r = (44 + rnd() * 130) * K;
    const dark = rnd() < 0.6;
    const g2 = ctx.createRadialGradient(x, y, 0, x, y, r);
    g2.addColorStop(0, dark ? "rgba(14,16,19,0.24)" : "rgba(84,88,94,0.18)");
    g2.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g2;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = 0; i < Math.round(52000 * A); i++) {
    const v = 20 + Math.floor(rnd() * 45);
    ctx.fillStyle = `rgba(${v},${v + 2},${v + 4},${0.25 + rnd() * 0.4})`;
    const s = rnd() < 0.92 ? 1 : 2;
    ctx.fillRect(rnd() * SZ, rnd() * SZ, s, s);
  }
  for (let i = 0; i < Math.round(26 * A); i++) {
    ctx.strokeStyle = `rgba(12,14,16,${0.18 + rnd() * 0.2})`;
    ctx.lineWidth = (1 + rnd() * 2) * K;
    ctx.beginPath();
    let x = rnd() * SZ,
      y = rnd() * SZ;
    ctx.moveTo(x, y);
    for (let k = 0; k < 5; k++) {
      x += (rnd() - 0.5) * 60 * K;
      y += (rnd() - 0.5) * 60 * K;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  // 2200 m of road at 58 repeats put one texture tile every 38 m, which is
  // blurred into flat grey by the time it reaches the chase camera. Finer
  // tiling keeps the aggregate and tar seams readable within a few car lengths.
  tex.repeat.set(96, 96);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function concreteTexture(seed = 13, sz = 512) {
  // Footways and kerb runs sit in the lower half of the frame at a few metres,
  // so this is the surface the eye actually resolves. Doubling the source buys
  // real close-range grain for free: the shader still fetches one texel per
  // screen pixel per mip, so the frame cost is identical and only the boot-time
  // canvas work and memory grow.
  const SZ = sz;
  const K = SZ / 512;
  const A = K * K;
  const { canvas, ctx } = createCanvas(SZ, SZ);
  const rnd = mulberry32(seed);
  ctx.fillStyle = "#868b90";
  ctx.fillRect(0, 0, SZ, SZ);
  for (let i = 0; i < Math.round(20000 * A); i++) {
    const v = 110 + Math.floor(rnd() * 50);
    ctx.fillStyle = `rgba(${v},${v},${v},0.25)`;
    ctx.fillRect(rnd() * SZ, rnd() * SZ, 2, 2);
  }
  ctx.strokeStyle = "rgba(40,44,48,0.35)";
  ctx.lineWidth = 4 * K;
  for (let i = 0; i <= 4; i++) {
    const p = (i / 4) * SZ;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, SZ);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(SZ, p);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function grassTexture(seed = 21, sz = 256) {
  const SZ = sz;
  const { canvas, ctx } = createCanvas(SZ, SZ);
  const rnd = mulberry32(seed);
  ctx.fillStyle = "#2c3a28";
  ctx.fillRect(0, 0, SZ, SZ);
  for (let i = 0; i < Math.round(9000 * (SZ / 256) ** 2); i++) {
    const g = 40 + Math.floor(rnd() * 45);
    ctx.fillStyle = `rgba(${Math.floor(g * 0.6)},${g},${Math.floor(g * 0.5)},0.4)`;
    ctx.fillRect(rnd() * SZ, rnd() * SZ, 2, 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(30, 30);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function pavingStripTexture(seed = 41, sz = 256) {
  // Plaza and forecourt paving, driven at a hand's width from the bonnet.
  const SZ = sz;
  const K = SZ / 256;
  const { canvas, ctx } = createCanvas(SZ, SZ);
  const rnd = mulberry32(seed);
  ctx.fillStyle = "#8d9198";
  ctx.fillRect(0, 0, SZ, SZ);
  for (let i = 0; i < Math.round(8800 * K * K); i++) {
    const v = 120 + Math.floor(rnd() * 40);
    ctx.fillStyle = `rgba(${v},${v},${v},0.22)`;
    ctx.fillRect(rnd() * SZ, rnd() * SZ, 2, 2);
  }
  ctx.strokeStyle = "rgba(48,52,56,0.4)";
  ctx.lineWidth = 4 * K;
  for (let i = 0; i <= 2; i++) {
    const p = (i / 2) * SZ;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, SZ);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(SZ, p);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function glowTexture() {
  const { canvas, ctx } = createCanvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,220,160,0.55)");
  g.addColorStop(0.6, "rgba(255,180,90,0.14)");
  g.addColorStop(1, "rgba(255,160,60,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

function signTexture(text, sub, color = "#ffb020") {
  const { canvas, ctx } = createCanvas(1024, 160);
  ctx.clearRect(0, 0, 1024, 160);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = color;
  ctx.shadowBlur = 32;
  ctx.fillStyle = "#ffffff";
  ctx.font = 'italic 900 82px Bahnschrift, "Segoe UI", sans-serif';
  ctx.fillText(text, 512, sub ? 64 : 82);
  ctx.shadowBlur = 16;
  ctx.fillStyle = color;
  if (sub) {
    ctx.font = '600 26px Bahnschrift, "Segoe UI", sans-serif';
    ctx.letterSpacing = "8px";
    ctx.fillText(sub, 512, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function billboardTexture() {
  const { canvas, ctx } = createCanvas(512, 256);
  const g = ctx.createLinearGradient(0, 0, 512, 256);
  g.addColorStop(0, "#131a24");
  g.addColorStop(1, "#070a0e");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = "#ffb020";
  ctx.lineWidth = 4;
  ctx.strokeRect(14, 14, 484, 228);
  // chevrons
  ctx.fillStyle = "rgba(255,176,32,0.16)";
  for (let i = 0; i < 5; i++) {
    ctx.beginPath();
    const x = 40 + i * 92;
    ctx.moveTo(x, 200);
    ctx.lineTo(x + 44, 150);
    ctx.lineTo(x + 88, 200);
    ctx.lineTo(x + 66, 200);
    ctx.lineTo(x + 44, 174);
    ctx.lineTo(x + 22, 200);
    ctx.closePath();
    ctx.fill();
  }
  ctx.textAlign = "center";
  ctx.fillStyle = "#ffffff";
  ctx.font = 'italic 900 74px Bahnschrift, "Segoe UI", sans-serif';
  ctx.fillText("APEX", 256, 88);
  ctx.fillStyle = "#ffb020";
  ctx.font = 'italic 900 52px Bahnschrift, "Segoe UI", sans-serif';
  ctx.fillText("NIGHTS", 256, 140);
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.font = '600 18px Bahnschrift, "Segoe UI", sans-serif';
  ctx.fillText("THE CITY IS YOUR TRACK", 256, 190);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// Compact street-sign faces drawn on one square canvas each so a few
// InstancedMeshes can carry all the signage without new materials per prop.
function signFaceTexture(kind) {
  const { canvas, ctx } = createCanvas(128, 128);
  ctx.fillStyle = "#0b0d10";
  ctx.fillRect(0, 0, 128, 128);
  if (kind === "speed") {
    ctx.fillStyle = "#f2f3f0";
    ctx.fillRect(6, 6, 116, 116);
    ctx.strokeStyle = "#c62a1e";
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.arc(64, 64, 44, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#14181c";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = '900 52px Bahnschrift, "Segoe UI", sans-serif';
    ctx.fillText("50", 64, 66);
  } else if (kind === "noentry") {
    ctx.fillStyle = "#c62a1e";
    ctx.fillRect(6, 6, 116, 116);
    ctx.fillStyle = "#f2f3f0";
    ctx.fillRect(26, 54, 76, 20);
  } else if (kind === "giveway") {
    ctx.fillStyle = "#f2f3f0";
    ctx.beginPath();
    ctx.moveTo(14, 20);
    ctx.lineTo(114, 20);
    ctx.lineTo(64, 112);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#c62a1e";
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.moveTo(14, 20);
    ctx.lineTo(114, 20);
    ctx.lineTo(64, 112);
    ctx.closePath();
    ctx.stroke();
  } else if (kind === "dir") {
    ctx.fillStyle = "#1d4d8f";
    ctx.fillRect(6, 6, 116, 116);
    ctx.fillStyle = "#f2f3f0";
    ctx.fillRect(56, 30, 16, 68);
    ctx.beginPath();
    ctx.moveTo(64, 20);
    ctx.lineTo(86, 46);
    ctx.lineTo(42, 46);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function scaleBoxUVs(geo, w, h, d, offset = 0) {
  const uv = geo.attributes.uv;
  const faces = [
    [d, h],
    [d, h],
    [w, d],
    [w, d],
    [w, h],
    [w, h],
  ];
  for (let f = 0; f < 6; f++) {
    const [du, dv] = faces[f];
    for (let k = 0; k < 4; k++) {
      const i = f * 4 + k;
      uv.setXY(i, uv.getX(i) * (du / 6) + offset, uv.getY(i) * (dv / 10.8));
    }
  }
  uv.needsUpdate = true;
}

function slabGeometry(w, d, x, y, z, uvScale = 1) {
  const geo = new THREE.PlaneGeometry(w, d);
  geo.rotateX(-Math.PI / 2);
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * (w / 8) * uvScale, uv.getY(i) * (d / 8) * uvScale);
  }
  geo.translate(x, y, z);
  return geo;
}

export class World {
  constructor(
    scene,
    renderer,
    sky,
    quality = "medium",
    leanGpu = false,
    chunkScale = null,
  ) {
    this.scene = scene;
    this.renderer = renderer;
    this.sky = sky;
    this.quality = quality;
    // An integrated GPU is draw-call bound, not fill bound: frame time barely
    // moves from 100% to 13% of pixels, while the city alone submits ~835 of the
    // ~1036 calls per frame. Coarser spatial cells merge more geometry into each
    // submit, spending free triangle fill to buy back CPU draw time. Measured at
    // a fixed downtown view, scale 8 cuts the frame's draw calls 630 -> 450 and
    // the shadow casters 597 -> 241 for the same shadow triangles and identical
    // opaque pixels; past 8 the call count plateaus. Discrete hardware keeps the
    // fine cells whose tighter frustum culling it can actually use.
    this._chunkScale = chunkScale != null ? chunkScale : leanGpu ? 8 : 1;
    this._mergeBatches =
      new URLSearchParams(window.location.search).get("merge") !== "0";
    this.group = new THREE.Group();
    this.group.name = "city";
    scene.add(this.group);
    this.colliders = [];
    this.hash = new Map();
    this.lampPositions = [];
    this.lampLightIds = [];
    this.night = 0;
    this._lastMaterialNight = null;
    this._lampTimer = 0;
    this._glowTimer = 0;
    this.performanceRelief = 0;
    this._time = 0;
    this.blocks = [];
    this.buildings = [];
    this.landmarkLights = [];
    this.props = [];
    this.ramps = [];
    this.decks = [];
    this.bridges = [];
    this.fuelStops = [];
    this.garageStops = [];
    this.airfieldGates = [];
    this.terminalDoors = [];
    this.planes = [];
    this.flightFields = [];
    this._boardTick = -1;
    // The flight clock is the wall clock. A board that prints 14:30 has to mean
    // half past two by the player's own watch, so the timetable is seeded from the
    // device time at load and runs on the frame clock from there.
    const _at = new Date();
    this._planeClock =
      _at.getHours() * 3600 + _at.getMinutes() * 60 + _at.getSeconds();
    this.planeDepartures = {
      every: PLANE_FIELD_NUDGE,
      nextIn: PLANE_FIELD_NUDGE,
      count: 0,
      takeoffs: 0,
      takeoffEvery: PLANE_FIELD_NUDGE,
      nextTakeoffIn: PLANE_FIELD_NUDGE,
      arrivals: 0,
      landEvery: PLANE_FIELD_NUDGE,
      nextLandingIn: PLANE_FIELD_NUDGE,
    };

    this._initMaterials();
    this._buildGround();
    this._buildMarkings();
    this._buildAvenues();
    this._buildCity();
    this._buildStreetLights();
    this._buildTrafficLights();
    this._buildWaterfront();
    this._buildBridges();
    this._buildLandmarks();
    this._buildCityLandmarks();
    this._buildBackdrop();
    this._buildPark();
    this._buildGreenBlocks();
    this._buildParkingLot();
    this._buildStuntPark();
    this._buildTowerJump();
    // A barrier across each approach keeps a driver out of the tower until they
    // stop at it and the countdown lifts it.
    this.parkourCourses = [
      {
        // The tower is a demanding climb with sixteen switchbacks over four
        // floors and a tight completion clock.
        id: "stunt",
        name: "APEX PARKOUR TOWER",
        start: this.stuntStart,
        gates: this.stuntGates,
        limit: 90,
        tip: "Climb to the rooftop",
        hint: "Reach the roof before the clock runs out",
        reward: 20000,
        bestKey: "parkourBest",
        finish: "ROOFTOP REACHED",
        barrier: this.stuntBarrier,
        barrierMesh: this.stuntBarrierMesh,
        inspection: this.stuntInspection,
        _open: false,
      },
      {
        // This route combines a launch gap with a long tower climb and has a
        // separate, more generous completion clock.
        id: "jump",
        name: "SKYLINE TOWER JUMP",
        start: this.towerJumpStart,
        gates: this.towerJumpGates,
        limit: 130,
        tip: "Small tower, then the big one",
        hint: "Launch the gap · climb to the crown",
        reward: 25000,
        bestKey: "jumpBest",
        finish: "TOWER CROWN",
        barrier: this.jumpBarrier,
        barrierMesh: this.jumpBarrierMesh,
        inspection: this.jumpInspection,
        _open: false,
      },
    ];
    this._buildProps();
    this._buildSigns();
    this._buildRoadDetail();
    this._buildRingMotorway();
    this._buildStreetFurniture();
    this._buildGreenery();
    this._buildLampLights();
    this._buildCollisionHash();
    this._buildFuelStops();
    this._addLandmarkEntrances();
    if (this._mergeBatches) this._consolidateBatches();

    this.dealerTurntable = new THREE.Group();
    this.dealerTurntable.position.set(DEALER.x + 26, 0.12, DEALER.z);
    this.group.add(this.dealerTurntable);
  }

  _initMaterials() {
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    // Roads and pavements are seen at a glancing angle from a low chase camera,
    // which is exactly where anisotropy pays off; the driver's whole view is
    // asphalt, so spend the samples there first.
    const aniso =
      this.quality === "ultra" ||
      this.quality === "high" ||
      this.quality === "medium"
        ? Math.min(16, maxAniso)
        : Math.min(4, maxAniso);
    // The 4K preset doubles every ground source. This is the detail lever that
    // costs no frames: the shader still takes one fetch per screen pixel per
    // mip, so a 2048 tile under the same camera picks the same mip as a 1024
    // one would — the win is that the chain now *has* that level instead of
    // averaging the aggregate into flat grey two metres past the bonnet. The
    // bill arrives once, at boot, in canvas work and memory.
    const ts = this.quality === "ultra" ? 2 : 1;
    const asphalt = asphaltTexture(7, 1024 * ts);
    asphalt.anisotropy = aniso;
    this.asphaltTex = asphalt;
    const concrete = concreteTexture(13, 512 * ts);
    concrete.anisotropy = aniso;
    const grass = grassTexture(21, 256 * ts);
    grass.anisotropy = Math.min(8, aniso);
    this.grassTex = grass;

    const glow = glowTexture();
    this.glowTex = glow;

    this.mats = {
      // The same grain doubles as a bump map: under the low chase camera the
      // directional sun rakes across the tarmac, and the micro relief is what
      // separates it from a flat grey plane.
      asphalt: new THREE.MeshStandardMaterial({
        map: asphalt,
        bumpMap: asphalt,
        bumpScale: 0.45,
        roughness: 0.94,
        metalness: 0.02,
        color: 0xf6f1ea,
      }),
      concrete: new THREE.MeshStandardMaterial({
        map: concrete,
        roughness: 0.9,
        metalness: 0.02,
        color: 0xcbc7c3,
      }),
      concreteDark: new THREE.MeshStandardMaterial({
        color: 0x4e4c4a,
        roughness: 0.95,
      }),
      grass: new THREE.MeshStandardMaterial({
        map: grass,
        roughness: 1,
        color: 0x8fa383,
      }),
      white: new THREE.MeshStandardMaterial({
        color: 0xdad9d6,
        roughness: 0.8,
      }),
      yellow: new THREE.MeshStandardMaterial({
        color: 0xc9a13c,
        roughness: 0.8,
      }),
      roof: new THREE.MeshStandardMaterial({
        color: 0x26292d,
        roughness: 0.95,
      }),
      metalDark: new THREE.MeshStandardMaterial({
        color: 0x24282d,
        roughness: 0.55,
        metalness: 0.7,
      }),
      metalMid: new THREE.MeshStandardMaterial({
        color: 0x555b62,
        roughness: 0.45,
        metalness: 0.75,
      }),
      towerFloor: new THREE.MeshStandardMaterial({
        color: 0x111820,
        roughness: 0.58,
        metalness: 0.28,
      }),
      towerGlass: new THREE.MeshPhysicalMaterial({
        color: 0x31515c,
        roughness: 0.12,
        metalness: 0.18,
        transparent: true,
        opacity: 0.34,
        envMapIntensity: 1.1,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      glassTower: new THREE.MeshPhysicalMaterial({
        color: 0x8fb6c9,
        roughness: 0.08,
        metalness: 0.15,
        transparent: true,
        opacity: 0.34,
        envMapIntensity: 1.5,
        side: THREE.DoubleSide,
      }),
      storefront: new THREE.MeshStandardMaterial({
        color: 0x0a0c0e,
        emissive: 0xffb46a,
        emissiveIntensity: 0,
        roughness: 0.2,
        metalness: 0.4,
      }),
      trunk: new THREE.MeshStandardMaterial({
        color: 0x4a3a2c,
        roughness: 0.95,
      }),
      leaf: new THREE.MeshStandardMaterial({
        color: 0x33502f,
        roughness: 0.9,
        flatShading: true,
      }),
      water: new THREE.MeshPhysicalMaterial({
        color: 0x1d5560,
        roughness: 0.06,
        metalness: 0.25,
        transparent: true,
        opacity: 0.88,
        envMapIntensity: 1.8,
        clearcoat: 1,
        clearcoatRoughness: 0.02,
      }),
      railing: new THREE.MeshStandardMaterial({
        color: 0x8b9299,
        roughness: 0.4,
        metalness: 0.8,
      }),
      lampHead: new THREE.MeshStandardMaterial({
        color: 0x1a1a17,
        emissive: 0xffd9a0,
        emissiveIntensity: 0,
      }),
      wood: new THREE.MeshStandardMaterial({ color: 0x5b4433, roughness: 0.9 }),
      containerA: new THREE.MeshStandardMaterial({
        color: 0x8a3b2e,
        roughness: 0.8,
        metalness: 0.35,
      }),
      containerB: new THREE.MeshStandardMaterial({
        color: 0x2e4a63,
        roughness: 0.8,
        metalness: 0.35,
      }),
      containerC: new THREE.MeshStandardMaterial({
        color: 0x6b6b3a,
        roughness: 0.8,
        metalness: 0.35,
      }),
      hill: new THREE.MeshStandardMaterial({
        color: 0x242c26,
        roughness: 1,
        flatShading: true,
      }),
      mountain: new THREE.MeshStandardMaterial({
        color: 0x1b2230,
        roughness: 1,
        flatShading: true,
      }),
      billboard: null,
      sign: null,
      displayGlass: new THREE.MeshPhysicalMaterial({
        color: 0x9fc6d4,
        roughness: 0.05,
        metalness: 0.1,
        transparent: true,
        opacity: 0.28,
        envMapIntensity: 1.6,
        side: THREE.DoubleSide,
      }),
      neonCyan: new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x25e0ff).multiplyScalar(2.4),
        toneMapped: false,
      }),
      neonAmber: new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xffb020).multiplyScalar(2.2),
        toneMapped: false,
      }),
      neonMagenta: new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xff2fa0).multiplyScalar(2.2),
        toneMapped: false,
      }),
      neonViolet: new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x7c6bff).multiplyScalar(2.2),
        toneMapped: false,
      }),
      tailGlow: new THREE.MeshBasicMaterial({
        color: TAIL_RED.clone(),
        toneMapped: false,
      }),
      pool: new THREE.MeshBasicMaterial({
        map: glow,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        color: 0xffc27a,
        toneMapped: false,
      }),
      // ── street-detail pass: shared materials, reused across every chunk ──
      kerb: new THREE.MeshStandardMaterial({
        color: 0x9ba0a6,
        roughness: 0.88,
        metalness: 0.02,
      }),
      paving: null,
      tactile: new THREE.MeshStandardMaterial({
        color: 0xc4a34a,
        roughness: 0.86,
      }),
      paintWhite: new THREE.MeshStandardMaterial({
        color: 0xeef1f2,
        roughness: 0.66,
      }),
      paintYellow: new THREE.MeshStandardMaterial({
        color: 0xecc64e,
        roughness: 0.66,
      }),
      wear: new THREE.MeshStandardMaterial({
        color: 0x2f3338,
        roughness: 0.98,
        metalness: 0.0,
      }),
      patch: new THREE.MeshStandardMaterial({
        color: 0x1b1e22,
        roughness: 0.99,
        metalness: 0.0,
      }),
      manhole: new THREE.MeshStandardMaterial({
        color: 0x33383d,
        roughness: 0.7,
        metalness: 0.5,
      }),
      gully: new THREE.MeshStandardMaterial({
        color: 0x1c1f22,
        roughness: 0.7,
        metalness: 0.45,
      }),
      furniture: new THREE.MeshStandardMaterial({
        color: 0x2b3034,
        roughness: 0.55,
        metalness: 0.45,
      }),
      furnitureGreen: new THREE.MeshStandardMaterial({
        color: 0x2f4b3c,
        roughness: 0.7,
        metalness: 0.15,
      }),
      cabinet: new THREE.MeshStandardMaterial({
        color: 0x6a7076,
        roughness: 0.68,
        metalness: 0.32,
      }),
      hydrant: new THREE.MeshStandardMaterial({
        color: 0xb23a2a,
        roughness: 0.55,
        metalness: 0.2,
      }),
      signFace: new THREE.MeshStandardMaterial({
        color: 0xdfe3e6,
        roughness: 0.5,
        metalness: 0.1,
      }),
      hedge: new THREE.MeshStandardMaterial({
        color: 0x2c452c,
        roughness: 0.95,
        flatShading: true,
      }),
      bark: new THREE.MeshStandardMaterial({
        color: 0x3d2f22,
        roughness: 0.95,
      }),
      planter: new THREE.MeshStandardMaterial({
        color: 0x6f6252,
        roughness: 0.9,
      }),
      awning: new THREE.MeshStandardMaterial({
        color: 0x1c2733,
        roughness: 0.8,
      }),
    };

    const pavingTex = pavingStripTexture(41, 256 * ts);
    pavingTex.repeat.set(6, 6);
    pavingTex.anisotropy = aniso;
    this.mats.paving = new THREE.MeshStandardMaterial({
      map: pavingTex,
      color: 0xbdbab6,
      roughness: 0.9,
    });

    // Snow sits on the flat world: tarmac, pavements, roofs, grass, hedges and
    // mountain flanks. Registered with each material's own colour so the melt
    // can walk back to exactly what it was — these are shared instances, so a
    // tint left behind would recolour the whole city.
    this.snowTint = -1;
    this._snowCol = new THREE.Color(0xe9f0f7);
    this.snowMats = [];
    for (const key of [
      "asphalt",
      "paving",
      "concrete",
      "concreteDark",
      "grass",
      "roof",
      "white",
      "leaf",
      "hedge",
      "kerb",
      "wood",
      "hill",
      "mountain",
      "planter",
    ]) {
      const m = this.mats[key];
      if (m) this.snowMats.push({ mat: m, base: m.color.clone() });
    }

    this.signMats = {};
    for (const kind of ["speed", "noentry", "giveway", "dir"]) {
      this.signMats[kind] = new THREE.MeshBasicMaterial({
        map: signFaceTexture(kind),
        toneMapped: false,
        side: THREE.DoubleSide,
      });
    }

    this.facadeMats = {};
    for (const style of ["glass", "modern", "brick", "metal", "old"]) {
      // Variant 0 keeps the plain style key so landmark code that asks for
      // `facadeMats.glass` still finds a material.
      for (let v = 0; v < 3; v++) {
        const key = v === 0 ? style : `${style}${v}`;
        const tex = facadeCanvas(
          style,
          style.charCodeAt(0) * 97 + 11 + v * 733,
          v,
        );
        const mat = new THREE.MeshStandardMaterial({
          map: tex.map,
          emissiveMap: tex.emissive,
          emissive: 0xffe0bb,
          emissiveIntensity: 0,
          roughness: style === "glass" ? 0.28 : 0.82,
          metalness: style === "glass" ? 0.55 : 0.06,
          envMapIntensity: style === "glass" ? 1.3 : 0.4,
        });
        this.facadeMats[key] = mat;
      }
    }

    this.mats.billboard = new THREE.MeshBasicMaterial({
      map: billboardTexture(),
      toneMapped: false,
    });
    this.mats.neonSigns = { garage: null, dealer: null };
  }

  _buildGround() {
    const groundGeo = new THREE.PlaneGeometry(6000, 6000);
    groundGeo.rotateX(-Math.PI / 2);
    const ground = new THREE.Mesh(
      groundGeo,
      new THREE.MeshStandardMaterial({
        map: this.grassTex,
        roughness: 1,
        color: 0x515d45,
      }),
    );
    ground.position.y = -0.18;
    ground.receiveShadow = true;
    this.group.add(ground);

    const asphaltGeo = new THREE.PlaneGeometry(2200, 2200);
    asphaltGeo.rotateX(-Math.PI / 2);
    const asphalt = new THREE.Mesh(asphaltGeo, this.mats.asphalt);
    asphalt.position.y = 0;
    asphalt.receiveShadow = true;
    this.group.add(asphalt);
    this.asphaltMesh = asphalt;

    // outer ring road surface is part of the asphalt plane; greenbelt strips
    const beltGeo = [];
    for (const s of [-1, 1]) {
      const g1 = new THREE.PlaneGeometry(120, 1960);
      g1.rotateX(-Math.PI / 2);
      g1.translate(s * 940, 0.01, 0);
      beltGeo.push(g1);
      const g2 = new THREE.PlaneGeometry(1960, 120);
      g2.rotateX(-Math.PI / 2);
      g2.translate(0, 0.01, s * 940);
      beltGeo.push(g2);
    }
    // Cut-outs would be ideal; keep it simple by covering only corners.
    const belt = new THREE.Mesh(
      mergeGeometries(
        beltGeo.map((g) => {
          const uv = g.attributes.uv;
          for (let i = 0; i < uv.count; i++)
            uv.setXY(i, uv.getX(i) * 16, uv.getY(i) * 16);
          return g;
        }),
        false,
      ),
      this.mats.grass,
    );
    belt.position.y = 0.005;
    belt.receiveShadow = true;
    // this.group.add(belt);
  }

  _addBatch(batches, key, geo, cast = true, receive = true) {
    // Shadow flags belong to the batch, not to the material. Keying the bucket
    // by material alone let the first caller decide for every later one, so the
    // thin cable stays and railings that asked out of the shadow pass were swept
    // into the caster anyway — hundreds of needles re-submitted each refresh.
    const bk = `${key}|${cast ? "c" : "n"}${receive ? "r" : "n"}`;
    let b = batches.get(bk);
    if (!b) {
      b = { key, geos: [], cast, receive };
      batches.set(bk, b);
    }
    b.geos.push(geo);
    return b;
  }

  _flushBatches(batches, opts = {}) {
    const result = [];
    const baseChunk = opts.chunkSize || 300;
    for (const b of batches.values()) {
      if (!b.geos.length) continue;
      const mat = this.mats[b.key] || this.facadeMats[b.key];
      if (!mat) continue;
      // Transparent glass and water keep their fine cells: merging them across a
      // wide area breaks the back-to-front order a single mesh draws its faces
      // in. Opaque batches take the coarse cell — the picture is identical, only
      // the number of submits changes.
      const chunkSize = mat.transparent
        ? baseChunk
        : baseChunk * this._chunkScale;
      // One mesh for the whole city defeats frustum culling and forces every
      // shadow refresh to submit the entire city. Bucket the geometry into
      // spatial cells first so only nearby chunks reach the GPU.
      let cells;
      if (b.geos.length === 1) {
        cells = [b.geos];
      } else {
        cells = new Map();
        for (const geo of b.geos) {
          if (!geo.boundingBox) geo.computeBoundingBox();
          const bb = geo.boundingBox;
          const cx = (bb.min.x + bb.max.x) * 0.5;
          const cz = (bb.min.z + bb.max.z) * 0.5;
          const ck = `${Math.round(cx / chunkSize)},${Math.round(cz / chunkSize)}`;
          let arr = cells.get(ck);
          if (!arr) {
            arr = [];
            cells.set(ck, arr);
          }
          arr.push(geo);
        }
      }
      for (const geos of cells.values()) {
        let merged;
        try {
          merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
        } catch (err) {
          console.warn("merge failed for", b.key, err);
          continue;
        }
        if (!merged) continue;
        const mesh = new THREE.Mesh(merged, mat);
        mesh.castShadow = b.cast && !opts.noShadow;
        mesh.receiveShadow = b.receive;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        // Static, world-space, fire-and-forget: no caller keeps the return and
        // night lighting mutates the shared material, never the mesh. Tagging it
        // lets _consolidateBatches fold same-material cells from different
        // builders into one submit without touching anything dynamic.
        mesh.userData.batched = true;
        mesh.userData.cell = chunkSize;
        (opts.parent || this.group).add(mesh);
        result.push(mesh);
        if (geos.length > 1) geos.forEach((g) => g.dispose());
      }
    }
    return result;
  }

  // Each builder flushes its own batch map, so one material ends up as dozens of
  // separate merged meshes — one per builder per cell. On a submission-bound
  // iGPU those extra draws are the frame cost (measured: halving calls beat
  // halving triangles). Fold the static, opaque batch outputs that share a
  // material, shadow flags and cell into a single mesh. The cell is the same
  // coarse size _flushBatches already used, so frustum culling is unchanged;
  // only the redundant per-builder splits inside a cell disappear. The static
  // decoration a builder added directly (neon, roundels, shells) is folded too,
  // its mesh transform baked into the geometry first. Transparent meshes keep
  // their order; anything pinned by a caller or flagged dynamic is left alone.
  // Night lighting mutates the shared material, which the merge keeps.
  _consolidateBatches() {
    // A mesh a caller keeps a handle on — the barriers, the asphalt slab, anything
    // animated or visibility-toggled — must survive untouched. Pin every Object3D
    // reachable from a named property. The scene/group/sky containers hold the
    // whole tree, so they are not specific references and are skipped.
    const pinned = new Set();
    const pinTree = (o) => {
      if (!o || !o.isObject3D || pinned.has(o)) return;
      pinned.add(o);
      if (o.children) for (const c of o.children) pinTree(c);
    };
    const seen = new Set();
    const pinValue = (v) => {
      if (!v || typeof v !== "object" || seen.has(v)) return;
      seen.add(v);
      if (v.isObject3D) {
        pinTree(v);
        return;
      }
      if (Array.isArray(v)) {
        for (const it of v) pinValue(it);
        return;
      }
      // Only plain data holders (course/flight/jet records) carry mesh references.
      // Class instances like the renderer or a material are cyclic and irrelevant;
      // recursing into them overflows the stack.
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) return;
      for (const k of Object.keys(v)) pinValue(v[k]);
    };
    for (const k of Object.keys(this)) {
      if (k === "group" || k === "scene" || k === "sky") continue;
      pinValue(this[k]);
    }

    const cellSize = 300 * this._chunkScale;
    const center = new THREE.Vector3();
    const groups = new Map();
    // Merged output is added to this.group, so a nested placement is baked into
    // the host's space rather than world space. The host is identity today and
    // this stays correct if it ever is not.
    this.group.updateWorldMatrix(true, true);
    const relToHost = new THREE.Matrix4().copy(this.group.matrixWorld).invert();
    const bake = new THREE.Matrix4();
    const placed = new Map();
    const emptied = new Set();
    const consider = (child) => {
      if (!child.isMesh || child.isInstancedMesh) return false;
      const mat = child.material;
      if (!mat || mat.transparent) return false;
      const geo = child.geometry;
      if (!geo || !geo.attributes || !geo.attributes.position) return false;
      const batched = !!child.userData.batched;
      // Beyond the batch outputs, fold the static decoration too (neon strips,
      // transit roundels, platform shells): placed once, never touched again, and
      // pinned by no caller. Anything dynamic or held by reference is left alone.
      if (!batched && (pinned.has(child) || child.userData.dynamic))
        return false;
      if (!geo.boundingBox) geo.computeBoundingBox();
      const bb = geo.boundingBox;
      center.set(
        (bb.min.x + bb.max.x) * 0.5,
        (bb.min.y + bb.max.y) * 0.5,
        (bb.min.z + bb.max.z) * 0.5,
      );
      let cell;
      if (batched) {
        cell = child.userData.cell || 300;
      } else {
        // Decoration carries its placement on the mesh, not in the geometry: bring
        // the centre into world space so its cell matches the batched opaque chunks.
        child.updateWorldMatrix(true, false);
        bake.copy(child.matrixWorld).premultiply(relToHost);
        center.applyMatrix4(bake);
        cell = cellSize;
      }
      const cx = Math.round(center.x / cell);
      const cz = Math.round(center.z / cell);
      // Attribute signature keeps mergeGeometries inputs compatible: builders
      // that omit uv or index for the same material stay in their own group.
      const attrs = Object.keys(geo.attributes).sort().join(",");
      const key =
        `${mat.uuid}|${child.castShadow ? 1 : 0}|${child.receiveShadow ? 1 : 0}` +
        `|${cx},${cz}|${attrs}|${geo.index ? "i" : "n"}`;
      let arr = groups.get(key);
      if (!arr) {
        arr = [];
        groups.set(key, arr);
      }
      arr.push(child);
      placed.set(child, batched ? null : bake.clone());
      return true;
    };
    // Most builders hang their output straight off the host, and that is the set
    // this pass was written for. The rest of the frame cost lives one or two
    // levels deeper: entrance kits, signage and platform dressing sit in their
    // own small groups, and each of those was a separate submit drawing four to
    // fifty triangles — 215 of them in the city, and 153 of those still inside a
    // downtown view. Descend into the groups no caller owns and fold those too.
    const walk = (node, depth) => {
      for (const child of node.children) {
        // A subtree switched off at build time stays switched off: folding it into
        // a mesh on the host would put it back on screen.
        if (child.visible === false) continue;
        if (child.isMesh) {
          consider(child);
          continue;
        }
        // A group some property holds — the plane fleet, a gate, the turntable —
        // moves or toggles as a unit, so nothing in it may be baked away.
        if (depth === 0 && pinned.has(child)) continue;
        if (child.userData.dynamic) continue;
        if (child.children.length) walk(child, depth + 1);
      }
    };
    walk(this.group, 0);
    for (const meshes of groups.values()) {
      if (meshes.length < 2) continue;
      const geos = [];
      const clones = [];
      for (const m of meshes) {
        if (m.userData.batched) {
          geos.push(m.geometry);
          continue;
        }
        // Bake the mesh transform into a clone so the merged mesh sits at the
        // origin like the batched chunks. The original geometry is left alone: it
        // can be shared with a surviving mesh (cloned neon), and nothing here has
        // reached the GPU yet, so there is no buffer to free. A nested mesh bakes
        // with its host-relative world matrix, not its local one, or the fold
        // would collapse the group's own offset and move the decoration.
        const g = m.geometry.clone();
        g.applyMatrix4(placed.get(m));
        geos.push(g);
        clones.push(g);
      }
      let merged;
      try {
        merged = mergeGeometries(geos, false);
      } catch (err) {
        merged = null;
      }
      if (!merged) {
        clones.forEach((g) => g.dispose());
        continue;
      }
      const first = meshes[0];
      const mesh = new THREE.Mesh(merged, first.material);
      mesh.castShadow = first.castShadow;
      mesh.receiveShadow = first.receiveShadow;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.userData.batched = true;
      mesh.userData.cell = cellSize;
      this.group.add(mesh);
      for (const m of meshes) {
        // Nested decoration lives under its own group; detaching straight from
        // the host would leave it parented and still drawn.
        const host = m.parent;
        if (host) {
          host.remove(m);
          if (host !== this.group) emptied.add(host);
        }
        if (m.userData.batched) m.geometry.dispose();
      }
      clones.forEach((g) => g.dispose());
    }
    // A group this pass emptied still costs a traversal and a cull test every
    // frame, so drop it — but only the ones it actually drained, since a builder
    // can keep its own group to fill later.
    for (const node of emptied)
      if (!node.children.length) this.group.remove(node);
  }

  // Build one InstancedMesh from a list of placements and add it to the world
  // group. Reuses a shared geometry + material so repeated street props cost a
  // single draw call regardless of count.
  _instance(list, geo, mat, cast = false) {
    if (!list.length) return null;
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    const dummy = new THREE.Object3D();
    list.forEach((it, i) => {
      dummy.position.set(it.x, it.y || 0, it.z);
      dummy.rotation.set(0, it.ry || 0, 0);
      const s = it.s === undefined ? 1 : it.s;
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = cast;
    mesh.receiveShadow = false;
    this.group.add(mesh);
    return mesh;
  }

  _buildMarkings() {
    const batches = new Map();
    const yellow = [];

    // Flat quads instead of thin boxes: 2 triangles instead of 12, and merged
    // per spatial chunk so markings are frustum-culled with the rest.
    const dashProto = new THREE.PlaneGeometry(0.16, 3.4).rotateX(-Math.PI / 2);
    const crossProto = new THREE.PlaneGeometry(0.6, 3.2).rotateX(-Math.PI / 2);
    const dash = (x, z, rot = 0) => {
      const g = dashProto.clone();
      if (rot) g.rotateY(rot);
      g.translate(x, 0.022, z);
      this._addBatch(batches, "white", g, false, true);
    };
    const cross = (x, z, rot = 0) => {
      const g = crossProto.clone();
      if (rot) g.rotateY(rot);
      g.translate(x, 0.024, z);
      this._addBatch(batches, "white", g, false, true);
    };
    // Street paint belongs on a street. The three airfields each swallowed one,
    // and the apron is poured over it, so nothing down that centre line gets
    // marked — the paint would only ever be seen from under the concrete.
    const onStreet = (x, z) => !inAirfieldSite(x, z, -2);

    for (const line of ROAD_LINES) {
      // vertical roads (x = line), segments between z intersections
      for (let k = 0; k < ROAD_LINES.length - 1; k++) {
        const z0 = ROAD_LINES[k],
          z1 = ROAD_LINES[k + 1];
        const cz = (z0 + z1) / 2;
        const len = z1 - z0 - ROAD_WIDTH;
        if (onStreet(line, cz)) {
          const yStrip = new THREE.BoxGeometry(0.12, 0.02, len);
          yStrip.translate(line - 0.22, 0.023, cz);
          yellow.push(yStrip);
          const yStrip2 = new THREE.BoxGeometry(0.12, 0.02, len);
          yStrip2.translate(line + 0.22, 0.023, cz);
          yellow.push(yStrip2);
        }

        for (const off of [-11.2, -5.6, 5.6, 11.2]) {
          for (let zz = z0 + 20; zz < z1 - 16; zz += 9) {
            if (!onStreet(line + off, zz)) continue;
            dash(line + off, zz);
          }
        }
      }
      // horizontal roads
      for (let k = 0; k < ROAD_LINES.length - 1; k++) {
        const x0 = ROAD_LINES[k],
          x1 = ROAD_LINES[k + 1];
        const cx = (x0 + x1) / 2;
        const len = x1 - x0 - ROAD_WIDTH;
        if (onStreet(cx, line)) {
          const yStrip = new THREE.BoxGeometry(len, 0.02, 0.12);
          yStrip.translate(cx, 0.023, line - 0.22);
          yellow.push(yStrip);
          const yStrip2 = new THREE.BoxGeometry(len, 0.02, 0.12);
          yStrip2.translate(cx, 0.023, line + 0.22);
          yellow.push(yStrip2);
        }

        for (const off of [-11.2, -5.6, 5.6, 11.2]) {
          for (let xx = x0 + 20; xx < x1 - 16; xx += 9) {
            if (!onStreet(xx, line + off)) continue;
            dash(xx, line + off, Math.PI / 2);
          }
        }
      }
    }

    // Ring road lane dashes
    const ringLaneOffsets = [-8.5, 0, 8.5];
    for (const s of [-1, 1]) {
      for (
        let a = -ROAD_LINES[ROAD_LINES.length - 1];
        a < ROAD_LINES[ROAD_LINES.length - 1];
        a += 9
      ) {
        for (const off of ringLaneOffsets) {
          if (off === 0) continue;
          dash(a, s * RING + off, Math.PI / 2);
          dash(s * RING + off, a);
        }
      }
    }

    // Crosswalks
    for (const x of ROAD_LINES) {
      for (const z of ROAD_LINES) {
        for (let s = 0; s < 4; s++) {
          for (let i = 0; i < 7; i++) {
            const spread = -12.6 + i * 4.2;
            let px = 0,
              pz = 0,
              rot = 0;
            if (s === 0) {
              px = x + spread;
              pz = z - 20;
            }
            if (s === 1) {
              px = x + spread;
              pz = z + 20;
            }
            if (s === 2) {
              px = x - 20;
              pz = z + spread;
              rot = Math.PI / 2;
            }
            if (s === 3) {
              px = x + 20;
              pz = z + spread;
              rot = Math.PI / 2;
            }
            if (Math.abs(px) > 900 || Math.abs(pz) > 900) continue;
            cross(px, pz, rot);
          }
        }
      }
    }

    // 520 m cells, not 260. From the parkour tower or the viaduct deck the view
    // is call-bound rather than triangle-bound — over a thousand separate
    // facades are submitted at once — and a facade cell that is 900 m away is
    // one rounded silhouette behind the fog whatever its cell size. Halving the
    // mesh count is the cheapest frame time there is; the cost is that a cell
    // at the near edge draws a little tarmac you cannot see.
    this._flushBatches(batches, { chunkSize: 520 });

    const yMerged = mergeGeometries(yellow, false);
    const yMesh = new THREE.Mesh(yMerged, this.mats.yellow);
    yMesh.receiveShadow = true;
    this.group.add(yMesh);
    yellow.forEach((g) => g.dispose());

    // lane edge lines on ring
    const edgeGeos = [];
    for (const s of [-1, 1]) {
      const g1 = new THREE.BoxGeometry(1960, 0.02, 0.16);
      g1.translate(0, 0.024, s * RING - 15.4);
      edgeGeos.push(g1);
      const g2 = new THREE.BoxGeometry(1960, 0.02, 0.16);
      g2.translate(0, 0.024, s * RING + 15.4);
      edgeGeos.push(g2);
      const g3 = new THREE.BoxGeometry(0.16, 0.02, 1960);
      g3.translate(s * RING - 15.4, 0.024, 0);
      edgeGeos.push(g3);
      const g4 = new THREE.BoxGeometry(0.16, 0.02, 1960);
      g4.translate(s * RING + 15.4, 0.024, 0);
      edgeGeos.push(g4);
    }
    const edges = new THREE.Mesh(
      mergeGeometries(edgeGeos, false),
      this.mats.white,
    );
    edges.receiveShadow = true;
    this.group.add(edges);
  }

  _buildAvenues() {
    // Paint and kerbs for the diagonal boulevards. The carriageway itself is the
    // bare asphalt plane; the pavements were tiled out of the corridor by
    // _buildCity, so all this pass has to do is dress the surface.
    const b = new Map();
    const Y = 0.027;
    for (const s of AVENUE_SEGS) {
      const dx = s.x1 - s.x0,
        dz = s.z1 - s.z0;
      const len = Math.hypot(dx, dz);
      if (len < 1) continue;
      const ang = Math.atan2(dx, dz);
      const cx = (s.x0 + s.x1) / 2,
        cz = (s.z0 + s.z1) / 2;
      const cos = Math.cos(ang),
        sin = Math.sin(ang);
      const at = (t, off) => ({
        x: cx + sin * t + cos * off,
        z: cz + cos * t - sin * off,
      });
      const stripe = (off, w, key, y = Y) => {
        const g = new THREE.PlaneGeometry(w, len);
        g.rotateX(-Math.PI / 2);
        g.rotateY(ang);
        const p = at(0, off);
        g.translate(p.x, y, p.z);
        this._addBatch(b, key, g, false, true);
      };

      // double-yellow centre line, white edge lines, dashed lane dividers
      stripe(0.34, 0.14, "paintYellow");
      stripe(-0.34, 0.14, "paintYellow");
      stripe(s.half - 1.3, 0.16, "paintWhite");
      stripe(-(s.half - 1.3), 0.16, "paintWhite");
      for (let t = -len / 2 + 7; t < len / 2 - 5; t += 9) {
        for (const off of [s.half * 0.5, -s.half * 0.5]) {
          const p = at(t, off);
          const g = new THREE.PlaneGeometry(0.16, 3.4);
          g.rotateX(-Math.PI / 2);
          g.rotateY(ang);
          g.translate(p.x, Y, p.z);
          this._addBatch(b, "paintWhite", g, false, true);
        }
      }

      // kerb lips, cut at every grid junction and where another boulevard crosses
      for (let t = -len / 2 + 2; t < len / 2 - 2; t += 4) {
        for (const off of [s.half + 0.35, -(s.half + 0.35)]) {
          const p = at(t, off);
          if (Math.abs(p.x) > 1017 || Math.abs(p.z) > 1017) continue;
          if (
            ROAD_LINES.some(
              (l) => Math.abs(p.x - l) < 18 || Math.abs(p.z - l) < 18,
            )
          )
            continue;
          if (avenueClearance(p.x, p.z) < 1.2) continue;
          const g = new THREE.BoxGeometry(0.5, 0.14, 4.05);
          g.rotateY(ang);
          g.translate(p.x, 0.075, p.z);
          this._addBatch(b, "kerb", g, false, true);
        }
      }
    }
    this._flushBatches(b, { chunkSize: 260 });
  }

  _buildGreenBlocks() {
    // Whole blocks of parkland: the reference map is roughly a quarter green,
    // and the cleared plots are also what keeps the extra avenues cheap.
    const rnd = mulberry32(77123);
    const b = new Map();
    const ponds = new Set([
      "-640,-640",
      "-800,160",
      "-320,160",
      "480,800",
      "640,320",
      "-800,-320",
    ]);
    for (const blk of this.blocks) {
      if (blk.kind !== "green") continue;
      const { x, z } = blk;
      this._addBatch(
        b,
        "grass",
        slabGeometry(126, 126, x, 0.055, z, 1),
        false,
        true,
      );

      // footpaths: a cross through the block, offset a little so it is not a
      // carbon copy of the central park
      const offX = (rnd() - 0.5) * 18;
      const offZ = (rnd() - 0.5) * 18;
      const p1 = new THREE.PlaneGeometry(6.5, 126);
      p1.rotateX(-Math.PI / 2);
      p1.translate(x + offX, 0.09, z);
      this._addBatch(b, "paving", p1, false, true);
      const p2 = new THREE.PlaneGeometry(126, 6.5);
      p2.rotateX(-Math.PI / 2);
      p2.translate(x, 0.09, z + offZ);
      this._addBatch(b, "paving", p2, false, true);

      const key = `${x},${z}`;
      if (ponds.has(key)) {
        const R = 9 + rnd() * 5;
        const rim = new THREE.CylinderGeometry(R + 1.3, R + 1.8, 0.55, 26);
        rim.translate(x + offX * 0.4, 0.28, z + offZ * 0.4);
        this._addBatch(b, "kerb", rim, true, true);
        const water = new THREE.CylinderGeometry(R, R, 0.06, 26);
        water.translate(x + offX * 0.4, 0.56, z + offZ * 0.4);
        this._addBatch(b, "water", water, false, false);
        this.colliders.push({
          minX: x + offX * 0.4 - R - 0.5,
          maxX: x + offX * 0.4 + R + 0.5,
          minZ: z + offZ * 0.4 - R - 0.5,
          maxZ: z + offZ * 0.4 + R + 0.5,
          tag: "pond",
        });
      }

      // benches facing the cross paths
      for (const [sx, sz] of [
        [-22, 0],
        [22, 0],
        [0, -22],
        [0, 22],
      ]) {
        if (rnd() < 0.4) continue;
        const bench = new THREE.BoxGeometry(4.6, 0.5, 1.3);
        bench.rotateY(sz === 0 ? Math.PI / 2 : 0);
        bench.translate(x + offX + sx, 0.95, z + offZ + sz);
        this._addBatch(b, "wood", bench, false, true);
      }
    }
    this._flushBatches(b, { chunkSize: 260 });
  }

  _district(cx, cz) {
    if (Math.abs(cx) <= 330 && Math.abs(cz) <= 330) return "downtown";
    if (cx < -300 && cz > 300) return "industrial";
    if (cx > 480) return "waterfront";
    if (Math.abs(cx) < 650 && Math.abs(cz) < 650) return "midtown";
    return "oldtown";
  }

  _rectHitsAvenue(cx, cz, w, d, margin = 1.5) {
    const hw = w / 2,
      hd = d / 2;
    for (const s of AVENUE_SEGS) {
      // Sample the segment: a boulevard can cross a long block without passing
      // near its centre, and a skipped building leaves a clean plaza instead of
      // a facade clipped by the carriageway.
      for (let i = 0; i <= 8; i++) {
        const t = i / 8;
        const px = s.x0 + (s.x1 - s.x0) * t;
        const pz = s.z0 + (s.z1 - s.z0) * t;
        const dx = Math.max(Math.abs(px - cx) - hw, 0);
        const dz = Math.max(Math.abs(pz - cz) - hd, 0);
        if (Math.hypot(dx, dz) < s.half + margin) return true;
      }
    }
    return false;
  }

  _buildCity() {
    const batches = new Map();
    const colliders = [];
    const rnd = mulberry32(4242);
    this.blocks = [];

    const addBuilding = (cx, cz, w, d, h, style, opts = {}) => {
      if (this._rectHitsAvenue(cx, cz, w, d)) return;
      // Neighbouring towers share a style but not a facade sample, so a street
      // reads as a row of different buildings instead of one repeated grid.
      const roll = rnd();
      const facadeKey =
        roll < 0.4 ? style : roll < 0.7 ? `${style}1` : `${style}2`;
      const geo = new THREE.BoxGeometry(w, h, d);
      scaleBoxUVs(geo, w, h, d, rnd());
      geo.translate(cx, h / 2 + 0.05, cz);
      this._addBatch(batches, facadeKey, geo);

      const roof = new THREE.BoxGeometry(w + 0.5, 0.5, d + 0.5);
      roof.translate(cx, h + 0.3, cz);
      this._addBatch(batches, "roof", roof, false, true);

      // rooftop units
      if (rnd() < 0.75) {
        const n = 1 + Math.floor(rnd() * 3);
        for (let i = 0; i < n; i++) {
          const uw = 2 + rnd() * 5,
            ud = 2 + rnd() * 4,
            uh = 0.8 + rnd() * 1.6;
          const ug = new THREE.BoxGeometry(uw, uh, ud);
          ug.translate(
            cx + (rnd() - 0.5) * (w - 8),
            h + 0.55 + uh / 2,
            cz + (rnd() - 0.5) * (d - 8),
          );
          this._addBatch(batches, "metalMid", ug);
        }
      }
      if (h > 55 && rnd() < 0.55) {
        const ag = new THREE.CylinderGeometry(0.12, 0.2, 6 + rnd() * 14, 5);
        ag.translate(
          cx + (rnd() - 0.5) * w * 0.4,
          h + 6,
          cz + (rnd() - 0.5) * d * 0.4,
        );
        this._addBatch(batches, "metalDark", ag);
      }
      if (h > 70 && rnd() < 0.5) {
        const beacon = new THREE.SphereGeometry(0.35, 6, 6);
        beacon.translate(cx, h + 0.8, cz);
        this._addBatch(batches, "tailGlow", beacon, false, false);
      }

      // Rooftop furniture is part of every block: a stair bulkhead, a vent
      // stack and a perimeter rail, so the skyline has depth above the parapet
      // instead of a bare slab.
      {
        const bw = Math.min(7, w * 0.24),
          bd = Math.min(6, d * 0.24),
          bh = 2.6;
        const bx = cx + (rnd() - 0.5) * Math.max(0, w - bw - 2);
        const bz = cz + (rnd() - 0.5) * Math.max(0, d - bd - 2);
        const bulk = new THREE.BoxGeometry(bw, bh, bd);
        bulk.translate(bx, h + 0.55 + bh / 2, bz);
        this._addBatch(batches, facadeKey, bulk);
        const cap = new THREE.BoxGeometry(bw + 0.3, 0.24, bd + 0.3);
        cap.translate(bx, h + 0.55 + bh + 0.1, bz);
        this._addBatch(batches, "metalDark", cap, false, false);
        const vent = new THREE.CylinderGeometry(0.34, 0.4, 1.1, 8);
        vent.translate(bx + bw * 0.8, h + 1.1, bz - bd * 0.7);
        this._addBatch(batches, "metalMid", vent);
        const rr = 0.07,
          ry = h + 1.05;
        const rails = [
          [w, rr, rr, cx, ry, cz - d / 2 + 0.3],
          [w, rr, rr, cx, ry, cz + d / 2 - 0.3],
          [rr, rr, d, cx - w / 2 + 0.3, ry, cz],
          [rr, rr, d, cx + w / 2 - 0.3, ry, cz],
        ];
        for (const [rw, rh, rd, rx, ryy, rz] of rails) {
          const g = new THREE.BoxGeometry(rw, rh, rd);
          g.translate(rx, ryy, rz);
          this._addBatch(batches, "metalDark", g, false, false);
        }
      }

      // ── facade & roof richness (visual only; no colliders, shared mats) ──
      const commercial = style === "glass" || style === "modern";
      const resident = style === "old" || style === "brick";

      // Entrance direction, resolved once so the solid ground-floor plinth can
      // leave that bay open for the door.
      const bcx = Math.round((cx + 800) / 160) * 160 - 800;
      const bcz = Math.round((cz + 800) / 160) * 160 - 800;
      const ox = cx - bcx,
        oz = cz - bcz;
      let doorAlong = Math.abs(oz) >= Math.abs(ox);
      let doorSgn = doorAlong ? (oz >= 0 ? 1 : -1) : ox >= 0 ? 1 : -1;
      if (Math.max(Math.abs(ox), Math.abs(oz)) < 1) {
        doorAlong = rnd() < 0.5;
        doorSgn = rnd() < 0.5 ? -1 : 1;
      }
      const hasDoor = !opts.noDoor && h > 3.2;

      // parapet lip around the roofline on solid low/mid blocks
      if (!commercial && h < 120 && rnd() < 0.72) {
        const pt = 0.4,
          ph2 = 0.85,
          ry = h + 0.55 + ph2 / 2;
        const rw = w + 0.5,
          rd = d + 0.5;
        const pN = new THREE.BoxGeometry(rw, ph2, pt);
        pN.translate(cx, ry, cz - rd / 2 + pt / 2);
        const pS = new THREE.BoxGeometry(rw, ph2, pt);
        pS.translate(cx, ry, cz + rd / 2 - pt / 2);
        const pW = new THREE.BoxGeometry(pt, ph2, rd);
        pW.translate(cx - rw / 2 + pt / 2, ry, cz);
        const pE = new THREE.BoxGeometry(pt, ph2, rd);
        pE.translate(cx + rw / 2 - pt / 2, ry, cz);
        this._addBatch(batches, "concreteDark", pN, false, true);
        this._addBatch(batches, "concreteDark", pS, false, true);
        this._addBatch(batches, "concreteDark", pW, false, true);
        this._addBatch(batches, "concreteDark", pE, false, true);
      }

      // rooftop water tank on a low stand
      if (h < 72 && rnd() < 0.5) {
        const tr = 1.3 + rnd() * 1.1,
          th = tr * 1.7;
        const tx = cx + (rnd() - 0.5) * (w - 6),
          tz = cz + (rnd() - 0.5) * (d - 6);
        const tank = new THREE.CylinderGeometry(tr, tr, th, 8);
        tank.translate(tx, h + 0.9 + th / 2, tz);
        this._addBatch(batches, "metalMid", tank);
        for (const s of [-1, 1]) {
          const leg = new THREE.BoxGeometry(0.2, 0.9, 0.2);
          leg.translate(tx + s * tr * 0.7, h + 0.45, tz);
          this._addBatch(batches, "metalDark", leg, false, false);
        }
      }

      // balcony bands on residential fronts (every other floor, ±Z faces)
      if (resident && h > 16 && h < 70 && rnd() < 0.6) {
        const floors = Math.max(2, Math.round(h / 13));
        for (let fl = 1; fl < floors; fl += 2) {
          const by = fl * (h / floors) + 0.05;
          for (const s of [-1, 1]) {
            const band = new THREE.BoxGeometry(w + 0.7, 0.5, 0.7);
            band.translate(cx, by, cz + s * (d / 2 + 0.15));
            this._addBatch(batches, "concrete", band, false, true);
          }
        }
      }

      // ground-floor shopfront: projecting awning + lit signage strip
      if (commercial && h < 90 && rnd() < 0.7) {
        const alongX = rnd() < 0.5;
        const sgn = rnd() < 0.5 ? -1 : 1;
        const cw = (alongX ? w : d) * (0.5 + rnd() * 0.3);
        const reach = 2.2;
        const canopy = new THREE.BoxGeometry(
          alongX ? cw : reach,
          0.28,
          alongX ? reach : cw,
        );
        const cX = alongX ? cx : cx + sgn * (reach / 2);
        const cZ = alongX ? cz + sgn * (reach / 2) : cz;
        canopy.translate(cX, 3.05, cZ);
        this._addBatch(batches, "awning", canopy, true, false);
        const strip = new THREE.PlaneGeometry(cw * 0.82, 0.95);
        if (alongX) {
          if (sgn < 0) strip.rotateY(Math.PI);
          strip.translate(cx, 3.1, cz + sgn * (d / 2 + 0.08));
        } else {
          strip.rotateY(sgn > 0 ? Math.PI / 2 : -Math.PI / 2);
          strip.translate(cx + sgn * (w / 2 + 0.08), 3.1, cz);
        }
        this._addBatch(batches, "storefront", strip, false, false);
      }

      // ── entrance door on the street-facing wall ──
      // Visual only: the wall already gets a collider below, so no new one here.
      // Doors ride in the shared 'metalDark' / 'metalMid' batches, so the extra
      // geometry costs no draw calls.
      if (hasDoor) {
        const alongX = doorAlong,
          sgn = doorSgn;
        const span = Math.max(4, (alongX ? w : d) - 10);
        const off = (alongX ? d : w) / 2;
        const dw = 1.1 + rnd() * 0.3;
        const dh = 2.2 + rnd() * 0.4;
        const dx = alongX ? cx + (rnd() - 0.5) * span : cx + sgn * (off - 0.02);
        const dz = alongX ? cz + sgn * (off - 0.02) : cz + (rnd() - 0.5) * span;
        const leaf = new THREE.BoxGeometry(
          alongX ? dw : 0.22,
          dh,
          alongX ? 0.22 : dw,
        );
        leaf.translate(dx, dh / 2 + 0.07, dz);
        this._addBatch(batches, "metalDark", leaf, true, false);
        const ft = 0.18;
        for (const s of [-1, 1]) {
          const jamb = new THREE.BoxGeometry(
            alongX ? ft : 0.3,
            dh + 0.34,
            alongX ? 0.3 : ft,
          );
          jamb.translate(
            alongX ? dx + s * (dw / 2 + ft / 2) : dx,
            (dh + 0.34) / 2 + 0.06,
            alongX ? dz : dz + s * (dw / 2 + ft / 2),
          );
          this._addBatch(batches, "metalMid", jamb, false, false);
        }
        const lintel = new THREE.BoxGeometry(
          alongX ? dw + ft * 2 : 0.3,
          0.26,
          alongX ? 0.3 : dw + ft * 2,
        );
        lintel.translate(dx, dh + 0.26, dz);
        this._addBatch(batches, "metalMid", lintel, false, false);
        const step = new THREE.BoxGeometry(
          alongX ? dw + 1.2 : 1.1,
          0.12,
          alongX ? 1.1 : dw + 1.2,
        );
        step.translate(
          alongX ? dx : cx + sgn * (off + 0.45),
          0.12,
          alongX ? cz + sgn * (off + 0.45) : dz,
        );
        this._addBatch(batches, "concreteDark", step, false, true);
        // lit transom above the leaf so entrances read after dark
        if (h < 60 && rnd() < 0.55) {
          const tr = new THREE.PlaneGeometry(dw + 0.5, 0.4);
          if (alongX) {
            if (sgn < 0) tr.rotateY(Math.PI);
            tr.translate(dx, dh + 0.6, cz + sgn * (off + 0.12));
          } else {
            tr.rotateY(sgn > 0 ? Math.PI / 2 : -Math.PI / 2);
            tr.translate(cx + sgn * (off + 0.12), dh + 0.6, dz);
          }
          this._addBatch(batches, "storefront", tr, false, false);
        }
      }

      // Solid ground-floor walls around the footer of every block, with the
      // entrance bay left open so the added doors stay visible.
      {
        const footH = Math.min(3.0, h * 0.55);
        const ft = 0.55;
        const doorFace = !hasDoor
          ? -1
          : doorAlong
            ? doorSgn < 0
              ? 0
              : 1
            : doorSgn < 0
              ? 2
              : 3;
        const foots = [
          [cx, cz - d / 2 - ft / 2 + 0.02, w + ft * 2, ft, 0],
          [cx, cz + d / 2 + ft / 2 - 0.02, w + ft * 2, ft, 1],
          [cx - w / 2 - ft / 2 + 0.02, cz, ft, d + ft * 2, 2],
          [cx + w / 2 + ft / 2 - 0.02, cz, ft, d + ft * 2, 3],
        ];
        for (const [fx, fz, fw, fd, face] of foots) {
          if (face === doorFace) continue;
          const g = new THREE.BoxGeometry(fw, footH, fd);
          g.translate(fx, footH / 2 + 0.05, fz);
          this._addBatch(batches, "concreteDark", g, false, true);
        }
      }

      colliders.push({
        minX: cx - w / 2 - 0.5,
        maxX: cx + w / 2 + 0.5,
        minZ: cz - d / 2 - 0.5,
        maxZ: cz + d / 2 + 0.5,
        tag: opts.tag || "building",
      });
      this.buildings.push({ x: cx, z: cz, w, d, h, style });
    };

    for (let i = 0; i < N_BLOCKS; i++) {
      for (let j = 0; j < N_BLOCKS; j++) {
        const cx = -800 + i * 160;
        const cz = -800 + j * 160;
        const isGarage = Math.abs(cx - -640) < 1 && Math.abs(cz - 480) < 1;
        const isDealer = Math.abs(cx - 640) < 1 && Math.abs(cz - -480) < 1;
        const isPark = Math.abs(cx) < 1 && Math.abs(cz - 160) < 1;
        const isLot = Math.abs(cx - -480) < 1 && Math.abs(cz - 480) < 1;
        const isStunt = Math.abs(cx + 160) < 1 && Math.abs(cz - 800) < 1;
        const isJump = Math.abs(cx - 320) < 1 && Math.abs(cz - 320) < 1;
        const isFuel =
          (Math.abs(cx - 320) < 1 && Math.abs(cz - 640) < 1) ||
          (Math.abs(cx + 160) < 1 && Math.abs(cz + 320) < 1) ||
          (Math.abs(cx - 160) < 1 && Math.abs(cz - 480) < 1) ||
          (Math.abs(cx + 320) < 1 && Math.abs(cz + 480) < 1) ||
          (Math.abs(cx + 320) < 1 && Math.abs(cz + 640) < 1);
        // Each big field owns two blocks side by side, so it claims both the
        // landmark cell and its neighbour — and the street between them, which is
        // fenced in and paved as apron rather than driven through.
        const isField = FIELD_CELLS.has(`${cx},${cz}`);
        const landmark = LANDMARKS.find(
          (l) => Math.abs(cx - l.x) < 1 && Math.abs(cz - l.z) < 1,
        );
        const isGreen = GREEN_CELLS.has(`${cx},${cz}`);
        this.blocks.push({
          x: cx,
          z: cz,
          kind: isField
            ? "airport"
            : isGreen
              ? "green"
              : landmark
                ? landmark.id
                : isPark
                  ? "park"
                  : isStunt
                    ? "stunt"
                    : isJump
                      ? "jump"
                      : isGarage
                        ? "garage"
                        : isDealer
                          ? "dealer"
                          : isLot
                            ? "lot"
                            : isFuel
                              ? "fuel"
                              : "city",
        });
        if (
          isGarage ||
          isDealer ||
          isPark ||
          isLot ||
          isStunt ||
          isJump ||
          isFuel ||
          landmark ||
          isGreen ||
          isField
        )
          continue;

        // A boulevard crossing this block leaves a gap in the pavement: tile the
        // slab and the kerb instead of laying one square over the carriageway.
        const crossing = avenueClearance(cx, cz) < BLOCK_HALF * 1.42;
        if (crossing) {
          const T = 8;
          for (
            let tx = cx - BLOCK_HALF + T / 2;
            tx < cx + BLOCK_HALF;
            tx += T
          ) {
            for (
              let tz = cz - BLOCK_HALF + T / 2;
              tz < cz + BLOCK_HALF;
              tz += T
            ) {
              if (avenueClearance(tx, tz) < 0.6) continue;
              const slab = slabGeometry(T + 0.04, T + 0.04, tx, 0.05, tz, 1);
              this._addBatch(batches, "concrete", slab, false, true);
            }
          }
          // kerb pieces: 8 m chunks with the boulevard mouths removed
          for (let k = 0; k < 16; k++) {
            const o = -BLOCK_HALF + 4 + k * 8;
            for (const s of [-1, 1]) {
              if (avenueClearance(cx + o, cz + s * BLOCK_HALF) >= 0.8) {
                const c1 = new THREE.BoxGeometry(8, 0.1, 0.5);
                c1.translate(cx + o, 0.06, cz + s * BLOCK_HALF);
                this._addBatch(batches, "concreteDark", c1, false, true);
              }
              if (avenueClearance(cx + s * BLOCK_HALF, cz + o) >= 0.8) {
                const c2 = new THREE.BoxGeometry(0.5, 0.1, 8);
                c2.translate(cx + s * BLOCK_HALF, 0.06, cz + o);
                this._addBatch(batches, "concreteDark", c2, false, true);
              }
            }
          }
        } else {
          // sidewalk slab
          const walk = slabGeometry(
            BLOCK_HALF * 2,
            BLOCK_HALF * 2,
            cx,
            0.05,
            cz,
            1,
          );
          this._addBatch(batches, "concrete", walk, false, true);

          // curb
          for (const s of [-1, 1]) {
            const c1 = new THREE.BoxGeometry(BLOCK_HALF * 2, 0.1, 0.5);
            c1.translate(cx, 0.06, cz + s * BLOCK_HALF);
            this._addBatch(batches, "concreteDark", c1, false, true);
            const c2 = new THREE.BoxGeometry(0.5, 0.1, BLOCK_HALF * 2);
            c2.translate(cx + s * BLOCK_HALF, 0.06, cz);
            this._addBatch(batches, "concreteDark", c2, false, true);
          }
        }

        const district = this._district(cx, cz);
        // Building plots run right up to the pavement; a narrow 4 m walk keeps
        // the street wall tight so the widened road carries the scale.
        const sx = BLOCK_HALF * 2 - 8;
        const sz = BLOCK_HALF * 2 - 8;
        const baseX = cx,
          baseZ = cz;
        // A boulevard clips out any plot it touches (addBuilding bails), so a
        // crossed block can end up with no street wall at all. Remember where
        // this block's plots start so the trim below can see what survived.
        const plotFrom = this.buildings.length;

        if (district === "downtown") {
          const count = rnd() < 0.5 ? 1 : 2;
          if (count === 1) {
            const w = sx * (0.7 + rnd() * 0.2);
            const d = sz * (0.7 + rnd() * 0.2);
            const h = 50 + Math.pow(rnd(), 1.4) * 105;
            const style = rnd() < 0.65 ? "glass" : "modern";
            addBuilding(baseX, baseZ, w, d, h, style);
            if (h > 80 && rnd() < 0.6) {
              const h2 = h * (1.16 + rnd() * 0.22);
              addBuilding(baseX, baseZ, w * 0.62, d * 0.62, h2, style, {
                noDoor: true,
              });
              // tiered crown on the tallest towers so the skyline reads far off
              if (h > 110 && rnd() < 0.7) {
                addBuilding(
                  baseX,
                  baseZ,
                  w * 0.4,
                  d * 0.4,
                  h2 * (1.12 + rnd() * 0.18),
                  style,
                  { noDoor: true },
                );
              }
            }
          } else {
            for (const s of [-1, 1]) {
              const w = sx * 0.5,
                d = sz * (0.6 + rnd() * 0.25);
              const h = 40 + rnd() * 95;
              addBuilding(
                baseX + s * sx * 0.24,
                baseZ + (rnd() - 0.5) * 14,
                w,
                d,
                h,
                rnd() < 0.6 ? "glass" : "modern",
              );
            }
          }
        } else if (district === "industrial") {
          const count = 2;
          for (let k = 0; k < count; k++) {
            const s = k === 0 ? -1 : 1;
            const w = sx * 0.54,
              d = sz * (0.64 + rnd() * 0.28);
            const h = 8 + rnd() * 8;
            addBuilding(
              baseX + s * sx * 0.25,
              baseZ + (rnd() - 0.5) * 12,
              w,
              d,
              h,
              rnd() < 0.7 ? "metal" : "brick",
            );
          }
        } else if (district === "waterfront") {
          const n = 2;
          for (let k = 0; k < n; k++) {
            const w = sx * (0.48 + rnd() * 0.14);
            const d = sz * (0.44 + rnd() * 0.2);
            const h = 9 + rnd() * 26;
            const px = baseX + (k === 0 ? -1 : 1) * sx * 0.22;
            const pz = baseZ + (rnd() - 0.5) * sz * 0.3;
            addBuilding(px, pz, w, d, h, rnd() < 0.55 ? "modern" : "brick");
          }
        } else if (district === "midtown") {
          const n = rnd() < 0.6 ? 2 : 3;
          for (let k = 0; k < n; k++) {
            const s = k % 2 === 0 ? -1 : 1;
            const w = sx * (0.44 + rnd() * 0.14);
            const d = sz * (0.42 + rnd() * 0.18);
            const h = 18 + rnd() * 42;
            addBuilding(
              baseX + s * sx * 0.23,
              baseZ + (k === 2 ? 0 : (rnd() - 0.5) * sz * 0.42),
              w,
              d,
              h,
              rnd() < 0.4 ? "modern" : "old",
            );
          }
        } else {
          const n = 2 + Math.floor(rnd() * 3);
          for (let k = 0; k < n; k++) {
            const gx = k % 2 === 0 ? -1 : 1;
            const gz = k < 2 ? -1 : 1;
            const w = sx * (0.38 + rnd() * 0.14);
            const d = sz * (0.38 + rnd() * 0.14);
            const h = 8 + rnd() * 24;
            addBuilding(
              baseX + gx * sx * 0.24,
              baseZ + gz * sz * 0.24,
              w,
              d,
              h,
              rnd() < 0.5 ? "brick" : rnd() < 0.5 ? "old" : "modern",
            );
          }
        }

        const plots = this.buildings.slice(plotFrom);

        // Storefront glow band on street-facing edge.
        // A band is shop signage: it only means something while a shop stands
        // behind it. Blocks cleared by a boulevard, or kept for a pad or lot,
        // kept the geometry anyway, so a dark opaque panel appeared to float
        // across the mouth of the street — indistinguishable from a wall you
        // had to drive through. Test the block for the facade first and spend
        // no geometry when there is nothing to sign.
        if (district !== "industrial" && rnd() < 0.55) {
          const side = Math.floor(rnd() * 4);
          const y = 2.2;
          const bandW = 20 + rnd() * 12;
          const bandSlide = (rnd() - 0.5) * 30;
          const bx =
            side === 2
              ? cx - BLOCK_HALF + 9
              : side === 3
                ? cx + BLOCK_HALF - 9
                : cx + bandSlide;
          const bz =
            side === 0
              ? cz - BLOCK_HALF + 9
              : side === 1
                ? cz + BLOCK_HALF - 9
                : cz + bandSlide;
          if (this._bandHasFacade(plots, side, bx, bz, bandW)) {
            let g;
            if (side === 0) {
              g = new THREE.PlaneGeometry(bandW, 3.2);
              g.translate(bx, y, bz);
            }
            if (side === 1) {
              g = new THREE.PlaneGeometry(bandW, 3.2);
              g.rotateY(Math.PI);
              g.translate(bx, y, bz);
            }
            if (side === 2) {
              g = new THREE.PlaneGeometry(bandW, 3.2);
              g.rotateY(Math.PI / 2);
              g.translate(bx, y, bz);
            }
            if (side === 3) {
              g = new THREE.PlaneGeometry(bandW, 3.2);
              g.rotateY(-Math.PI / 2);
              g.translate(bx, y, bz);
            }
            if (g) this._addBatch(batches, "storefront", g, false, false);
          }
        }

        // Neon accents on taller blocks
        if (
          (district === "downtown" || district === "midtown") &&
          rnd() < 0.32
        ) {
          const key =
            rnd() < 0.5
              ? "neonCyan"
              : rnd() < 0.5
                ? "neonMagenta"
                : "neonAmber";
          const h = 14 + rnd() * 26;
          const g = new THREE.PlaneGeometry(1.2, h);
          const side = Math.floor(rnd() * 4);
          const y = 10 + h / 2 + rnd() * 12;
          if (side === 0) {
            g.translate(cx, y, cz - BLOCK_HALF + 2);
          }
          if (side === 1) {
            g.rotateY(Math.PI);
            g.translate(cx, y, cz + BLOCK_HALF - 2);
          }
          if (side === 2) {
            g.rotateY(Math.PI / 2);
            g.translate(cx - BLOCK_HALF + 2, y, cz);
          }
          if (side === 3) {
            g.rotateY(-Math.PI / 2);
            g.translate(cx + BLOCK_HALF - 2, y, cz);
          }
          // Same rule one storey up: a neon fin needs the wall it is fixed to.
          if (plots.length) this._addBatch(batches, key, g, false, false);
        }
      }
    }

    // The rooftop billboards are gone: their panels sat 15 m above their own
    // support posts, so both halves hung in the air over the street.

    this._flushBatches(batches);
    this.colliders.push(...colliders);
  }

  // Signage only belongs where the shop it signs is. `plots` are this block's
  // surviving building footprints; side 0/1 face along z, 2/3 along x, and the
  // band sits 9 m inside the kerb, so a real facade is a few metres behind it
  // and overlap along the street. An empty pad or a boulevard crossing leaves
  // nothing within reach — and then nothing gets built.
  _bandHasFacade(plots, side, bx, bz, bandW) {
    const alongZ = side === 0 || side === 1;
    const inward = side === 0 || side === 2 ? 1 : -1;
    const n = alongZ ? bz : bx;
    const a = alongZ ? bx : bz;
    for (const b of plots) {
      const face =
        inward > 0
          ? alongZ
            ? b.z - b.d / 2
            : b.x - b.w / 2
          : alongZ
            ? b.z + b.d / 2
            : b.x + b.w / 2;
      const gap = inward > 0 ? face - n : n - face;
      if (gap < -6 || gap > 14) continue;
      const halfA = alongZ ? b.w / 2 : b.d / 2;
      const centre = alongZ ? b.x : b.z;
      if (Math.abs(a - centre) > halfA + bandW / 2 - 2) continue;
      return true;
    }
    return false;
  }

  _buildStreetLights() {
    // No overhead poles: the city is lit by flush ground fixtures, so the
    // streets stay clean and sight lines down the road are unobstructed.
    const dummy = new THREE.Object3D();
    const pushLamp = (x, z) => {
      // the fields keep their own floodlight masts; a kerb fixture inside a
      // closed perimeter wall is a pole standing on an apron
      if (inAirfieldSite(x, z)) return;
      const hx = x + (x > 0 ? -1.9 : 1.9);
      this.lampPositions.push({ x: hx, z });
    };

    for (const line of ROAD_LINES) {
      for (let z = -850; z <= 850; z += 64) {
        const nearIntersection = ROAD_LINES.some((rz) => Math.abs(rz - z) < 22);
        if (nearIntersection) continue;
        pushLamp(line - 10.8, z);
        pushLamp(line + 10.8, z);
      }
      for (let x = -850; x <= 850; x += 64) {
        const nearIntersection = ROAD_LINES.some((rx) => Math.abs(rx - x) < 22);
        if (nearIntersection) continue;
        pushLamp(x, line - 10.8);
        pushLamp(x, line + 10.8);
      }
    }
    // ring highway
    for (let a = -960; a <= 960; a += 70) {
      pushLamp(a, RING - 18);
      pushLamp(a, RING + 18);
      pushLamp(a, -RING - 18);
      pushLamp(a, -RING + 18);
      pushLamp(RING - 18, a);
      pushLamp(RING + 18, a);
      pushLamp(-RING + 18, a);
      pushLamp(-RING - 18, a);
    }

    // diagonal boulevards: kerb strips down both sides so they read as
    // engineered streets, not gaps between buildings
    for (const s of AVENUE_SEGS) {
      const dx = s.x1 - s.x0,
        dz = s.z1 - s.z0;
      const len = Math.hypot(dx, dz);
      if (len < 1) continue;
      const ang = Math.atan2(dx, dz);
      const sin = Math.sin(ang),
        cos = Math.cos(ang);
      const cx = (s.x0 + s.x1) / 2,
        cz = (s.z0 + s.z1) / 2;
      for (let t = -len / 2 + 8; t < len / 2 - 6; t += 56) {
        for (const off of [s.half + 2.4, -(s.half + 2.4)]) {
          const x = cx + sin * t + cos * off;
          const z = cz + cos * t - sin * off;
          if (Math.abs(x) > 1005 || Math.abs(z) > 1005) continue;
          if (
            ROAD_LINES.some((l) => Math.abs(x - l) < 22 || Math.abs(z - l) < 22)
          )
            continue;
          pushLamp(x, z);
        }
      }
    }

    // flush light strips embedded in the kerb
    const stripGeo = new THREE.BoxGeometry(0.22, 0.06, 1.6);
    const strips = new THREE.InstancedMesh(
      stripGeo,
      this.mats.lampHead,
      this.lampPositions.length,
    );
    this.lampPositions.forEach((p, i) => {
      dummy.position.set(p.x, 0.09, p.z);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      strips.setMatrixAt(i, dummy.matrix);
    });
    strips.instanceMatrix.needsUpdate = true;
    this.group.add(strips);

    // light pools on the ground (additive), only visible at night
    const poolGeo = new THREE.PlaneGeometry(16, 16);
    poolGeo.rotateX(-Math.PI / 2);
    const poolMesh = new THREE.InstancedMesh(
      poolGeo,
      this.mats.pool,
      this.lampPositions.length,
    );
    this.lampPositions.forEach((p, i) => {
      dummy.position.set(p.x, 0.035, p.z);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      poolMesh.setMatrixAt(i, dummy.matrix);
    });
    poolMesh.instanceMatrix.needsUpdate = true;
    this.group.add(poolMesh);
    this.poolMesh = poolMesh;

    // glowing kerb halos
    const pos = new Float32Array(this.lampPositions.length * 3);
    this.lampPositions.forEach((p, i) => {
      pos[i * 3] = p.x;
      pos[i * 3 + 1] = 0.32;
      pos[i * 3 + 2] = p.z;
    });
    const pg = new THREE.BufferGeometry();
    pg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.lampPoints = new THREE.Points(
      pg,
      new THREE.PointsMaterial({
        map: this.glowTex,
        color: 0xffd2a0,
        size: 7.5,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.group.add(this.lampPoints);
  }

  _buildTrafficLights() {
    // Working signal heads on the core grid: one head per approach, mounted on
    // the far-right corner with an arm over the lane. Bulbs live in a single
    // InstancedMesh whose per-instance colours are repainted every phase.
    const batches = new Map();
    const groups = [];
    const bulbXf = [];
    const POLE_H = 6.3;
    const HEAD_Y = 5.65;
    const corner = 13.2;
    const arm = 7.1;

    for (const ix of SIGNAL_LINES) {
      for (const iz of SIGNAL_LINES) {
        const group = {
          x: ix,
          z: iz,
          offset: ((((ix * 7 + iz * 13) % 97) + 97) % 97) * 0.19,
          heads: { ns: [], ew: [] },
          nsState: null,
          ewState: null,
        };
        const approaches = [
          { fx: 0, fz: 1, axis: "ns" },
          { fx: 0, fz: -1, axis: "ns" },
          { fx: 1, fz: 0, axis: "ew" },
          { fx: -1, fz: 0, axis: "ew" },
        ];
        for (const ap of approaches) {
          const rx = ap.fz;
          const rz = -ap.fx;
          const px = ix + ap.fx * corner + rx * corner;
          const pz = iz + ap.fz * corner + rz * corner;
          const hx = px - rx * arm;
          const hz = pz - rz * arm;

          const pole = new THREE.CylinderGeometry(0.1, 0.13, POLE_H, 6);
          pole.translate(px, POLE_H / 2, pz);
          this._addBatch(batches, "metalDark", pole);
          const armGeo = new THREE.BoxGeometry(
            Math.abs(rx) * arm + 0.14,
            0.14,
            Math.abs(rz) * arm + 0.14,
          );
          armGeo.translate((px + hx) / 2, 6.08, (pz + hz) / 2);
          this._addBatch(batches, "metalDark", armGeo);

          const alongZ = ap.fz !== 0;
          const head = new THREE.BoxGeometry(
            alongZ ? 0.48 : 0.34,
            1.24,
            alongZ ? 0.34 : 0.48,
          );
          head.translate(hx, HEAD_Y, hz);
          this._addBatch(batches, "metalDark", head);

          const base = bulbXf.length;
          for (let k = 0; k < 3; k++) {
            bulbXf.push({
              x: hx - ap.fx * 0.19,
              y: HEAD_Y + 0.4 - k * 0.4,
              z: hz - ap.fz * 0.19,
            });
          }
          group.heads[ap.axis].push(base);

          this.colliders.push({
            minX: px - 0.22,
            maxX: px + 0.22,
            minZ: pz - 0.22,
            maxZ: pz + 0.22,
            tag: "signal",
          });
        }
        groups.push(group);
      }
    }

    this._flushBatches(batches);

    const bulbGeo = new THREE.SphereGeometry(0.14, 6, 4);
    const bulbMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });
    const bulbs = new THREE.InstancedMesh(bulbGeo, bulbMat, bulbXf.length);
    bulbs.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(bulbXf.length * 3),
      3,
    );
    const dummy = new THREE.Object3D();
    bulbXf.forEach((p, i) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.updateMatrix();
      bulbs.setMatrixAt(i, dummy.matrix);
      bulbs.setColorAt(i, SIGNAL_OFF);
    });
    bulbs.instanceMatrix.needsUpdate = true;
    bulbs.instanceColor.needsUpdate = true;
    bulbs.frustumCulled = false;
    this.group.add(bulbs);
    this.signalBulbs = bulbs;
    this.signalGroups = groups;
    this._signalClock = 0;
    this._signalTimer = 0;

    for (const g of groups) {
      g.nsState = signalPhase(g.offset, 0);
      g.ewState = signalPhase(g.offset, 1);
      this._paintSignal(g);
    }
    bulbs.instanceColor.needsUpdate = true;
  }

  _paintSignal(group) {
    const paint = (starts, state) => {
      for (const base of starts) {
        this.signalBulbs.setColorAt(
          base,
          state === "red" ? SIGNAL_RED : SIGNAL_DARK,
        );
        this.signalBulbs.setColorAt(
          base + 1,
          state === "amber" ? SIGNAL_AMBER : SIGNAL_DARK,
        );
        this.signalBulbs.setColorAt(
          base + 2,
          state === "green" ? SIGNAL_GREEN : SIGNAL_DARK,
        );
      }
    };
    paint(group.heads.ns, group.nsState);
    paint(group.heads.ew, group.ewState);
  }

  // Race layout puts start/finish dressing on the grid, so the signal heads are
  // switched off while an event runs; traffic ignores them too.
  setRaceMode(on) {
    on = !!on;
    if (on === !!this.raceMode) return;
    this.raceMode = on;
    // The light poles stand in the carriageway at the junction corners, which
    // puts them inside the race corridor — the only solid thing between a kerb
    // barrier and a signal head, and the one squeeze a sprint driver can be
    // wedged in and fail the event on. Street furniture is out of the collision
    // hash for the length of an event. The height band is how collideCircle
    // already ignores a barrier belonging to another deck, so muting a collider
    // is two numbers rather than a rebuild of the index.
    for (const c of this.colliders) {
      if (c.tag !== "signal") continue;
      if (on) {
        c.y0 = 1e4;
        c.y1 = 1e4 + 1;
      } else {
        delete c.y0;
        delete c.y1;
      }
    }
    // The rooftop beacons and the airfield gate lamps are not signal heads, so
    // hiding the bulbs used to leave half a city of red dots burning through
    // every race. One shared material turns them all off.
    if (this.mats && this.mats.tailGlow) {
      this.mats.tailGlow.color.copy(on ? TAIL_DARK : TAIL_RED);
    }
    if (!this.signalBulbs) return;
    this.signalBulbs.visible = !on;
    if (!on) {
      for (const g of this.signalGroups) this._paintSignal(g);
      this.signalBulbs.instanceColor.needsUpdate = true;
    }
  }

  _updateSignals(dt) {
    if (this.raceMode) return;
    if (!this.signalGroups || !this.signalGroups.length) return;
    this._signalClock += dt;
    this._signalTimer -= dt;
    if (this._signalTimer > 0) return;
    this._signalTimer = 0.2;
    let dirty = false;
    for (const g of this.signalGroups) {
      const ns = signalPhase(this._signalClock + g.offset, 0);
      const ew = signalPhase(this._signalClock + g.offset, 1);
      if (ns !== g.nsState || ew !== g.ewState) {
        g.nsState = ns;
        g.ewState = ew;
        this._paintSignal(g);
        dirty = true;
      }
    }
    if (dirty) this.signalBulbs.instanceColor.needsUpdate = true;
  }

  /** Signal governing a car at (x,z) heading (dirX,dirZ): { state, x, z, dist, line }. */
  signalAt(x, z, dirX, dirZ) {
    if (this.raceMode) return null;
    if (!this.signalGroups || !this.signalGroups.length) return null;
    const alongZ = Math.abs(dirZ) >= Math.abs(dirX);
    let lane = null;
    let best = 9;
    for (const l of SIGNAL_LINES) {
      const d = Math.abs((alongZ ? x : z) - l);
      if (d < best) {
        best = d;
        lane = l;
      }
    }
    if (lane === null) return null;
    const pos = alongZ ? z : x;
    const dir = alongZ ? dirZ : dirX;
    let stop = null;
    let stopDist = Infinity;
    for (const l of SIGNAL_LINES) {
      const d = (l - pos) * Math.sign(dir || 1);
      if (d > 4 && d < stopDist) {
        stopDist = d;
        stop = l;
      }
    }
    if (stop === null || stopDist > 70) return null;
    const ix = alongZ ? lane : stop;
    const iz = alongZ ? stop : lane;
    let g = null;
    for (const grp of this.signalGroups) {
      if (grp.x === ix && grp.z === iz) {
        g = grp;
        break;
      }
    }
    if (!g) return null;
    // Every driver on the grid asks this once a frame and reads the answer
    // straight away, so the same record is refilled instead of a fresh one being
    // made per question.
    const out =
      this._sigOut ||
      (this._sigOut = { state: "", x: 0, z: 0, dist: 0, line: 0 });
    out.state = alongZ ? g.nsState : g.ewState;
    out.x = ix;
    out.z = iz;
    out.dist = stopDist;
    // Run-up still owed to the painted line, from the car's own centre. A
    // driver aims at this, not at the junction: stopping on the centre distance
    // parks the nose in the mouth of the crossing.
    out.line = stopDist - SIGNAL_STOP_LINE;
    return out;
  }

  _buildWaterfront() {
    const waterGeo = new THREE.PlaneGeometry(2400, 3600);
    const waterMat = new THREE.ShaderMaterial({
      uniforms: {
        time: { value: 0 },
        sunDir: { value: new THREE.Vector3(0.5, 0.4, 0.2) },
        sunColor: { value: new THREE.Color("#ffb27a") },
        horizon: { value: new THREE.Color("#9a7a6e") },
        deep: { value: new THREE.Color("#05141d") },
        night: { value: 0.2 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorld;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vWorld;
        uniform float time;
        uniform vec3 sunDir;
        uniform vec3 sunColor;
        uniform vec3 horizon;
        uniform vec3 deep;
        uniform float night;
        void main() {
          vec3 V = normalize(cameraPosition - vWorld);
          float fres = pow(1.0 - max(dot(V, vec3(0.0, 1.0, 0.0)), 0.0), 3.0);
          float w1 = sin(vWorld.x * 0.055 + time * 0.9) * 0.5 + 0.5;
          float w2 = cos(vWorld.z * 0.043 - time * 0.7) * 0.5 + 0.5;
          vec3 base = deep + vec3(0.02, 0.06, 0.08) * (w1 * w2);
          vec3 col = mix(base, horizon * (0.42 + night * 0.12), 0.18 + fres * 0.55);
          vec3 R = reflect(-normalize(sunDir), normalize(vec3(w1 - 0.5, 1.0, w2 - 0.5)));
          float spec = pow(max(dot(R, V), 0.0), 90.0);
          col += sunColor * spec * (0.65 - night * 0.45);
          float dist = length(vWorld.xz - cameraPosition.xz);
          // Keep distance haze blue rather than washing the sea out to the sky tint.
          vec3 far = mix(vec3(0.028, 0.092, 0.14), horizon * (0.5 - night * 0.2), 0.3);
          col = mix(col, far, smoothstep(260.0, 1700.0, dist) * 0.7);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.waterMat = waterMat;
    // The bay sits only a few centimetres above the grass plane; bias it forward
    // in depth so the two huge planes do not z-fight at distance.
    waterMat.polygonOffset = true;
    waterMat.polygonOffsetFactor = -2;
    waterMat.polygonOffsetUnits = -6;
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.rotation.x = -Math.PI / 2;
    // Sits just above the grass plane so the bay reads as open sea rather than
    // a dark field beyond the seawall.
    water.position.set(2320, -0.04, 0);
    this.group.add(water);

    // seawall + promenade railing
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(10, 1.4, 2700),
      this.mats.concreteDark,
    );
    wall.position.set(1118, 0.3, 0);
    wall.castShadow = true;
    wall.receiveShadow = true;
    this.group.add(wall);
    // Leave a mouth at every bridge entrance so the approach ramps can pass.
    const mouths = COAST_BRIDGES.map((bz) => [bz - 11, bz + 11]).sort(
      (a, b) => a[0] - b[0],
    );
    let wallFrom = -1350;
    for (const [m0, m1] of mouths) {
      if (m0 > wallFrom)
        this.colliders.push({
          minX: 1112,
          maxX: 1126,
          minZ: wallFrom,
          maxZ: m0,
          tag: "seawall",
        });
      wallFrom = m1;
    }
    this.colliders.push({
      minX: 1112,
      maxX: 1126,
      minZ: wallFrom,
      maxZ: 1350,
      tag: "seawall",
    });

    const walk = new THREE.Mesh(
      new THREE.BoxGeometry(90, 0.16, 2700),
      this.mats.concrete,
    );
    walk.position.set(1063, 0.06, 0);
    walk.receiveShadow = true;
    this.group.add(walk);

    const railGeos = [];
    for (const s of [-1, 1]) {
      const rail = new THREE.BoxGeometry(0.12, 0.12, 2680);
      rail.translate(1108, 1.25, 0);
      railGeos.push(rail);
      for (let z = -1320; z <= 1320; z += 18) {
        const post = new THREE.BoxGeometry(0.08, 1.2, 0.08);
        post.translate(1108, 0.7, z);
        railGeos.push(post);
      }
    }
    const rails = new THREE.Mesh(
      mergeGeometries(railGeos, false),
      this.mats.railing,
    );
    this.group.add(rails);

    // container stacks along the docks
    const rnd = mulberry32(300);
    const batches = new Map();
    for (let k = 0; k < 26; k++) {
      const x = 1020 + rnd() * 60;
      const z = -1250 + rnd() * 2500;
      if (Math.abs(z) < 120) continue;
      const w = 6,
        d = 2.5,
        h = 2.6;
      const geo = new THREE.BoxGeometry(w, h, d);
      geo.translate(x, 1.3, z);
      const key =
        rnd() < 0.4 ? "containerA" : rnd() < 0.5 ? "containerB" : "containerC";
      this._addBatch(batches, key, geo);
      if (rnd() < 0.35) {
        const g2 = new THREE.BoxGeometry(w, h, d);
        g2.translate(x, 3.9, z);
        this._addBatch(batches, key, g2);
      }
      this.colliders.push({
        minX: x - 3,
        maxX: x + 3,
        minZ: z - 1.4,
        maxZ: z + 1.4,
        tag: "container",
      });
    }
    // docks
    for (const z of [-420, 640]) {
      const pier = new THREE.Mesh(
        new THREE.BoxGeometry(100, 0.5, 26),
        this.mats.wood,
      );
      pier.position.set(1170, 0.15, z);
      pier.receiveShadow = true;
      this.group.add(pier);
    }
    this._flushBatches(batches);
  }

  _buildBridges() {
    const b = new Map();
    const add = (k, g, c = true, r = true) => this._addBatch(b, k, g, c, r);

    for (const bz of COAST_BRIDGES) this._cableBridge(bz, add);

    // ── downtown skybridges ──────────────────────────────────
    const links = [
      { axis: "x", road: 80, at: -160 },
      { axis: "x", road: 80, at: 160 },
      { axis: "x", road: 80, at: 0 },
      { axis: "x", road: 240, at: -160 },
      { axis: "x", road: -240, at: 0 },
      { axis: "z", road: 80, at: -160 },
      { axis: "z", road: 80, at: 160 },
      { axis: "z", road: 80, at: 0 },
      { axis: "z", road: -80, at: 0 },
      { axis: "z", road: -240, at: 0 },
    ];
    for (const l of links) {
      const along = 46;
      const y = 12 + (0.3 + (l.at + 240) / 640) * 8;
      const x = l.axis === "x" ? l.road : l.at;
      const z = l.axis === "x" ? l.at : l.road;
      const w = l.axis === "x" ? along : 6.4;
      const d = l.axis === "x" ? 6.4 : along;
      add("concrete", new THREE.BoxGeometry(w, 0.5, d).translate(x, y, z));
      add(
        "metalDark",
        new THREE.BoxGeometry(w, 3.5, d).translate(x, y + 2.0, z),
      );
      add(
        "roof",
        new THREE.BoxGeometry(w + 0.6, 0.4, d + 0.6).translate(x, y + 3.95, z),
      );
      // glass flanks
      if (l.axis === "x") {
        add(
          "glassTower",
          new THREE.BoxGeometry(w, 3.1, 0.16).translate(x, y + 2.0, z - 3.3),
          false,
          false,
        );
        add(
          "glassTower",
          new THREE.BoxGeometry(w, 3.1, 0.16).translate(x, y + 2.0, z + 3.3),
          false,
          false,
        );
      } else {
        add(
          "glassTower",
          new THREE.BoxGeometry(0.16, 3.1, d).translate(x - 3.3, y + 2.0, z),
          false,
          false,
        );
        add(
          "glassTower",
          new THREE.BoxGeometry(0.16, 3.1, d).translate(x + 3.3, y + 2.0, z),
          false,
          false,
        );
      }
      // night strip under the deck
      if (l.axis === "x")
        add(
          "neonCyan",
          new THREE.BoxGeometry(w, 0.12, 0.28).translate(x, y - 0.35, z),
          false,
          false,
        );
      else
        add(
          "neonCyan",
          new THREE.BoxGeometry(0.28, 0.12, d).translate(x, y - 0.35, z),
          false,
          false,
        );
    }

    this._centralViaduct(add);

    this._flushBatches(b);
  }

  /** Cable-stayed viaduct down the downtown spine road (x = 80). */
  _centralViaduct(add) {
    const X = 80; // road centre-line: blocks sit on multiples of 160, roads at ±80, ±240, …
    const halfW = 9;
    const y = 26;
    const z0 = -560,
      z1 = 560;
    const run = 300;
    const towers = [-280, 0, 280];
    const legX = 13.5; // pylon legs stay inside the 64…96 road corridor

    const cable = (x1c, y1c, z1c, x2c, y2c, z2c) => {
      const l = Math.hypot(x2c - x1c, y2c - y1c, z2c - z1c);
      const g = new THREE.CylinderGeometry(0.085, 0.085, l, 4);
      g.translate(0, l / 2, 0);
      const dir = new THREE.Vector3(
        x2c - x1c,
        y2c - y1c,
        z2c - z1c,
      ).normalize();
      g.applyQuaternion(
        new THREE.Quaternion().setFromUnitVectors(
          new THREE.Vector3(0, 1, 0),
          dir,
        ),
      );
      g.translate(x1c, y1c, z1c);
      return g;
    };

    // ── deck ────────────────────────────────────────────────
    const len = z1 - z0;
    const mid = (z0 + z1) / 2;
    add(
      "concrete",
      new THREE.BoxGeometry(halfW * 2, 1.2, len).translate(X, y - 0.6, mid),
    );
    add(
      "concreteDark",
      new THREE.BoxGeometry(halfW * 2 - 3, 1.6, len - 6).translate(
        X,
        y - 1.9,
        mid,
      ),
    );
    const road = new THREE.PlaneGeometry(halfW * 2 - 1.2, len - 2);
    road.rotateX(-Math.PI / 2);
    {
      const uv = road.attributes.uv;
      for (let i = 0; i < uv.count; i++)
        uv.setXY(i, uv.getX(i) * 2, uv.getY(i) * 40);
    }
    road.translate(X, y + 0.02, mid);
    add("asphalt", road, false, true);
    for (const s of [-1, 1]) {
      add(
        "metalDark",
        new THREE.BoxGeometry(0.5, 1.15, len).translate(
          X + s * (halfW - 0.25),
          y + 0.6,
          mid,
        ),
      );
      add(
        "neonCyan",
        new THREE.BoxGeometry(0.16, 0.12, len - 2).translate(
          X + s * (halfW - 0.25),
          y + 1.24,
          mid,
        ),
        false,
        false,
      );
      this.colliders.push({
        minX: s > 0 ? X + halfW - 0.6 : X - halfW,
        maxX: s > 0 ? X + halfW : X - halfW + 0.6,
        minZ: z0,
        maxZ: z1,
        y0: y - 0.9,
        y1: y + 1.6,
        tag: "viaduct",
      });
    }
    this.decks.push({
      minX: X - halfW + 0.4,
      maxX: X + halfW - 0.4,
      minZ: z0,
      maxZ: z1,
      y,
    });
    this.colliders.push({
      minX: X - halfW,
      maxX: X + halfW,
      minZ: z0,
      maxZ: z1,
      y0: y - 2.1,
      y1: y + 0.18,
      tag: "bridge-slab",
    });

    // lane paint: double amber centre line + dashed white lane edges
    add(
      "neonAmber",
      new THREE.BoxGeometry(0.14, 0.02, len - 6).translate(
        X - 0.28,
        y + 0.05,
        mid,
      ),
      false,
      false,
    );
    add(
      "neonAmber",
      new THREE.BoxGeometry(0.14, 0.02, len - 6).translate(
        X + 0.28,
        y + 0.05,
        mid,
      ),
      false,
      false,
    );
    for (let z = z0 + 8; z < z1 - 8; z += 12) {
      for (const s of [-1, 1]) {
        add(
          "white",
          new THREE.BoxGeometry(0.16, 0.02, 5).translate(
            X + s * 4.6,
            y + 0.05,
            z,
          ),
          false,
          false,
        );
      }
    }

    // ── pylons straddling the street, with fan stays ─────────
    for (const tz of towers) {
      for (const s of [-1, 1]) {
        const lx = X + s * legX;
        add(
          "concreteDark",
          new THREE.BoxGeometry(1.7, 4.2, 1.7).translate(lx, 2.1, tz),
        );
        add(
          "metalMid",
          new THREE.BoxGeometry(1.25, 58, 1.25).translate(lx, 31, tz),
        );
        add(
          "neonCyan",
          new THREE.BoxGeometry(0.35, 1.2, 0.35).translate(lx, 57.4, tz),
          false,
          false,
        );
        this.colliders.push({
          minX: lx - 0.85,
          maxX: lx + 0.85,
          minZ: tz - 0.85,
          maxZ: tz + 0.85,
          tag: "viaduct",
        });
      }
      add(
        "metalMid",
        new THREE.BoxGeometry(legX * 2 + 3, 1.9, 1.9).translate(X, 58.4, tz),
      );
      add(
        "metalMid",
        new THREE.BoxGeometry(legX * 2 + 3, 1.4, 1.4).translate(X, 46, tz),
      );
      add(
        "neonCyan",
        new THREE.BoxGeometry(legX * 2 + 1.4, 0.18, 0.18).translate(
          X,
          58.4,
          tz,
        ),
        false,
        false,
      );

      for (const s of [-1, 1]) {
        for (const dir of [-1, 1]) {
          for (let i = 1; i <= 7; i++) {
            const span = i * 13;
            const az = tz + dir * span;
            if (az < z0 + 6 || az > z1 - 6) continue;
            add(
              "metalDark",
              cable(
                X + s * (legX - 0.5),
                57.2,
                tz,
                X + s * (halfW - 1.2),
                y + 0.5,
                az,
              ),
              false,
            );
          }
        }
      }
    }

    // ── approach ramps ──────────────────────────────────────
    const ramp = (zc, yaw) => {
      const ang = Math.atan2(y, run);
      const slope = Math.hypot(y, run);
      const slab = new THREE.BoxGeometry(halfW * 2, 0.9, slope + 2);
      slab.rotateX(-ang);
      slab.rotateY(yaw);
      slab.translate(X, y / 2 - 0.3, zc);
      add("concrete", slab);
      const surf = new THREE.PlaneGeometry(halfW * 2 - 1.2, slope - 2);
      surf.rotateX(-Math.PI / 2 - ang);
      surf.rotateY(yaw);
      surf.translate(X, y / 2 + 0.16, zc);
      add("asphalt", surf, false, true);
      for (const s of [-1, 1]) {
        const par = new THREE.BoxGeometry(0.5, 1.15, slope + 2);
        par.rotateX(-ang);
        par.rotateY(yaw);
        par.translate(X + s * (halfW - 0.25), y / 2 + 0.3, zc);
        add("metalDark", par);
        const lip = new THREE.BoxGeometry(0.16, 0.12, slope);
        lip.rotateX(-ang);
        lip.rotateY(yaw);
        lip.translate(X + s * (halfW - 0.25), y / 2 + 1.05, zc);
        add("neonCyan", lip, false, false);
      }
      const dirZ = yaw === 0 ? 1 : -1;
      const segs = 12;
      for (let i = 0; i < segs; i++) {
        const zA = zc + dirZ * (-run / 2 + (i * run) / segs);
        const zB = zc + dirZ * (-run / 2 + ((i + 1) * run) / segs);
        const hA = (y * i) / segs;
        const hB = (y * (i + 1)) / segs;
        for (const s of [-1, 1]) {
          this.colliders.push({
            minX: s > 0 ? X + halfW - 0.6 : X - halfW,
            maxX: s > 0 ? X + halfW : X - halfW + 0.6,
            minZ: Math.min(zA, zB),
            maxZ: Math.max(zA, zB),
            y0: Math.min(hA, hB) - 0.9,
            y1: Math.max(hA, hB) + 1.6,
            tag: "viaduct",
          });
        }
      }
      this.ramps.push({
        x: X,
        z: zc,
        yaw,
        w: halfW * 2,
        d: run,
        h: y,
        base: 0,
      });
      this.colliders.push({
        cx: X,
        cz: zc,
        hx: halfW,
        hz: run / 2,
        yaw,
        rampRise: y,
        slabThickness: 0.9,
        tag: "bridge-slab",
      });
    };
    ramp(z0 - run / 2, 0);
    ramp(z1 + run / 2, Math.PI);

    // deck lamps
    for (let z = z0 + 20; z < z1; z += 60) {
      for (const s of [-1, 1]) {
        add(
          "metalDark",
          new THREE.CylinderGeometry(0.11, 0.14, 5.2, 6).translate(
            X + s * (halfW - 1.1),
            y + 2.6,
            z,
          ),
        );
        add(
          "neonAmber",
          new THREE.BoxGeometry(0.55, 0.14, 0.7).translate(
            X + s * (halfW - 1.35),
            y + 5.2,
            z,
          ),
          false,
          false,
        );
      }
    }

    this.viaduct = { x: X, halfW, y, z0, z1, run, towers };
  }

  /** Drivable harbour span: promenade ramp → cable deck → lookout island. */
  _cableBridge(bz, add) {
    const { x0, x1, half, y } = BRIDGE_DECK;
    const bx = (x0 + x1) / 2;
    const len = x1 - x0;

    // paved driveway from the eastern ring road to the ramp mouth
    const drive = new THREE.PlaneGeometry(BRIDGE_RAMP.x0 - 892, 23);
    drive.rotateX(-Math.PI / 2);
    {
      const uv = drive.attributes.uv;
      for (let i = 0; i < uv.count; i++)
        uv.setXY(i, uv.getX(i) * 16, uv.getY(i) * 3);
    }
    drive.translate((892 + BRIDGE_RAMP.x0) / 2, 0.03, bz);
    add("asphalt", drive, false, true);

    // deck slab + girder
    add(
      "concrete",
      new THREE.BoxGeometry(len, 1.1, half * 2).translate(bx, y - 0.55, bz),
    );
    add(
      "concreteDark",
      new THREE.BoxGeometry(len - 8, 1.0, half * 1.3).translate(
        bx,
        y - 1.6,
        bz,
      ),
    );
    for (const s of [-1, 1]) {
      add(
        "metalDark",
        new THREE.BoxGeometry(len, 0.55, 0.5).translate(
          bx,
          y + 0.32,
          bz + s * (half - 0.3),
        ),
      );
      add(
        "neonCyan",
        new THREE.BoxGeometry(len - 2, 0.12, 0.16).translate(
          bx,
          y - 0.35,
          bz + s * (half + 0.06),
        ),
      );
    }

    // towers + stays
    const towerX = [bx - 66, bx + 66];
    for (const tx of towerX) {
      for (const s of [-1, 1]) {
        add(
          "metalMid",
          new THREE.BoxGeometry(2.2, 34, 2.2).translate(tx, 17, bz + s * 9.2),
        );
        const pier = new THREE.CylinderGeometry(2.6, 3.2, 14, 12);
        pier.translate(tx, -3, bz + s * 9.2);
        add("concreteDark", pier);
      }
      add(
        "metalMid",
        new THREE.BoxGeometry(2.2, 2.2, 20.6).translate(tx, 30, bz),
      );
      add(
        "neonCyan",
        new THREE.BoxGeometry(0.5, 0.5, 18).translate(tx, 33.4, bz),
      );
    }
    const cable = (x1c, y1c, z1c, x2c, y2c, z2c) => {
      const l = Math.hypot(x2c - x1c, y2c - y1c, z2c - z1c);
      const g = new THREE.CylinderGeometry(0.09, 0.09, l, 4);
      g.translate(0, l / 2, 0);
      const dir = new THREE.Vector3(
        x2c - x1c,
        y2c - y1c,
        z2c - z1c,
      ).normalize();
      g.applyQuaternion(
        new THREE.Quaternion().setFromUnitVectors(
          new THREE.Vector3(0, 1, 0),
          dir,
        ),
      );
      g.translate(x1c, y1c, z1c);
      return g;
    };
    for (const tx of towerX) {
      for (const side of [-1, 1]) {
        for (let i = 1; i <= 6; i++) {
          const dx = i * 12.5;
          add(
            "metalDark",
            cable(
              tx,
              31.5,
              bz + side * 8.4,
              tx + side * dx * 0.98,
              2.05,
              bz + side * (9.2 + dx * 0.06),
            ),
            false,
          );
          add(
            "metalDark",
            cable(
              tx,
              31.5,
              bz + side * 8.4,
              tx - side * dx * 0.98,
              2.05,
              bz + side * (9.2 + dx * 0.06),
            ),
            false,
          );
        }
      }
    }

    // ── approach ramp ──────────────────────────────────────
    const rampLen = BRIDGE_RAMP.x1 - BRIDGE_RAMP.x0;
    const ang = Math.atan2(y, rampLen);
    const slopeLen = Math.hypot(y, rampLen);
    const thick = 0.32;
    const cx =
      (BRIDGE_RAMP.x0 + BRIDGE_RAMP.x1) / 2 + (Math.sin(ang) * thick) / 2;
    const cy = y / 2 - (Math.cos(ang) * thick) / 2;
    const rampGeo = new THREE.BoxGeometry(slopeLen, thick, half * 2);
    rampGeo.rotateZ(ang);
    rampGeo.translate(cx, cy, bz);
    add("concrete", rampGeo);
    for (const s of [-1, 1]) {
      const off = thick / 2 + 0.45;
      const par = new THREE.BoxGeometry(slopeLen, 0.9, 0.4);
      par.rotateZ(ang);
      par.translate(
        cx - Math.sin(ang) * off,
        cy + Math.cos(ang) * off,
        bz + s * (half - 0.2),
      );
      add("metalDark", par);
      const strip = new THREE.BoxGeometry(slopeLen - 4, 0.1, 0.14);
      strip.rotateZ(ang);
      const so = off + 0.46;
      strip.translate(
        cx - Math.sin(ang) * so,
        cy + Math.cos(ang) * so,
        bz + s * (half + 0.02),
      );
      add("neonCyan", strip, false, false);
      this.colliders.push({
        minX: BRIDGE_RAMP.x0,
        maxX: BRIDGE_DECK.x1,
        minZ: bz + s * half - 0.35,
        maxZ: bz + s * half + 0.35,
        tag: "bridge",
      });
    }
    for (const px of [BRIDGE_RAMP.x0 + 24, BRIDGE_RAMP.x0 + 54]) {
      const ph = Math.max(0.7, ((px - BRIDGE_RAMP.x0) / rampLen) * y - 0.35);
      add(
        "concreteDark",
        new THREE.BoxGeometry(4, ph, half * 2 - 1.4).translate(px, ph / 2, bz),
      );
    }

    // ── lookout island ─────────────────────────────────────
    const { x0: ix0, x1: ix1, half: ih } = BRIDGE_ISLAND;
    const icx = (ix0 + ix1) / 2;
    const iw = ix1 - ix0;
    add(
      "concrete",
      new THREE.BoxGeometry(iw, 1.1, ih * 2).translate(icx, y - 0.55, bz),
    );
    add(
      "concreteDark",
      new THREE.BoxGeometry(iw - 6, 6, ih * 2 - 8).translate(icx, -2.1, bz),
    );
    const parapet = 1.0;
    add(
      "metalDark",
      new THREE.BoxGeometry(0.5, parapet, ih * 2).translate(
        ix1 - 0.3,
        y + parapet / 2,
        bz,
      ),
    );
    add(
      "neonCyan",
      new THREE.BoxGeometry(0.14, 0.1, ih * 2 - 2).translate(
        ix1 + 0.02,
        y - 0.3,
        bz,
      ),
      false,
      false,
    );
    for (const s of [-1, 1]) {
      add(
        "metalDark",
        new THREE.BoxGeometry(iw, parapet, 0.5).translate(
          icx,
          y + parapet / 2,
          bz + s * (ih - 0.3),
        ),
      );
      const sh = ih - half;
      add(
        "metalDark",
        new THREE.BoxGeometry(0.5, parapet, sh).translate(
          ix0 + 0.3,
          y + parapet / 2,
          bz + s * (half + sh / 2),
        ),
      );
      add(
        "neonCyan",
        new THREE.BoxGeometry(iw - 2, 0.1, 0.14).translate(
          icx,
          y - 0.3,
          bz + s * (ih + 0.02),
        ),
        false,
        false,
      );
    }
    // lookout furniture: lamp masts and a low viewing bench
    const px = ix0 + 36;
    for (const [lx, lz] of [
      [ix0 + 20, -23],
      [ix0 + 20, 23],
      [ix1 - 12, -23],
      [ix1 - 12, 23],
    ]) {
      add(
        "metalMid",
        new THREE.CylinderGeometry(0.22, 0.28, 7, 8).translate(
          lx,
          y + 3.5,
          bz + lz,
        ),
      );
      add(
        "neonCyan",
        new THREE.BoxGeometry(1.5, 0.16, 1.5).translate(lx, y + 7.05, bz + lz),
        false,
        false,
      );
    }
    add(
      "concreteDark",
      new THREE.BoxGeometry(24, 0.9, 3).translate(px, y + 0.45, bz + 26),
      false,
      true,
    );
    add(
      "wood",
      new THREE.BoxGeometry(24, 0.28, 1.3).translate(px, y + 1.02, bz + 26.6),
      false,
      true,
    );
    this.colliders.push({
      minX: px - 12,
      maxX: px + 12,
      minZ: bz + 24.5,
      maxZ: bz + 27.5,
      tag: "bridge",
    });

    // island parapet colliders
    this.colliders.push({
      minX: ix1 - 0.7,
      maxX: ix1,
      minZ: bz - ih,
      maxZ: bz + ih,
      tag: "bridge",
    });
    for (const s of [-1, 1]) {
      const zNear = bz + s * (ih - 0.7),
        zFar = bz + s * ih;
      this.colliders.push({
        minX: ix0,
        maxX: ix1,
        minZ: Math.min(zNear, zFar),
        maxZ: Math.max(zNear, zFar),
        tag: "bridge",
      });
      const sn = bz + s * half,
        sf = bz + s * ih;
      this.colliders.push({
        minX: ix0,
        maxX: ix0 + 0.7,
        minZ: Math.min(sn, sf),
        maxZ: Math.max(sn, sf),
        tag: "bridge",
      });
    }

    // drivable surfaces + player bounds
    this.ramps.push({
      x: (BRIDGE_RAMP.x0 + BRIDGE_RAMP.x1) / 2,
      z: bz,
      yaw: Math.PI / 2,
      w: half * 2,
      d: rampLen,
      h: y,
    });
    this.colliders.push({
      cx: (BRIDGE_RAMP.x0 + BRIDGE_RAMP.x1) / 2,
      cz: bz,
      hx: half,
      hz: rampLen / 2,
      yaw: Math.PI / 2,
      rampRise: y,
      slabThickness: thick,
      tag: "bridge-slab",
    });
    this.colliders.push({
      minX: x0,
      maxX: ix0,
      minZ: bz - half,
      maxZ: bz + half,
      y0: y - 2,
      y1: y + 0.18,
      tag: "bridge-slab",
    });
    this.decks.push({
      minX: x0,
      maxX: ix0 + 1,
      minZ: bz - half,
      maxZ: bz + half,
      y,
    });
    this.decks.push({ minX: ix0, maxX: ix1, minZ: bz - ih, maxZ: bz + ih, y });
    this.bridges.push({
      z: bz,
      minX: BRIDGE_RAMP.x0 + 4,
      maxX: ix1,
      halfZ: ih + 2,
    });
  }

  /** Bridge corridor containing (x, z), or null. */
  bridgeAt(x, z) {
    if (!this.bridges || x < 1000) return null;
    for (const br of this.bridges) {
      if (x >= br.minX && x <= br.maxX && Math.abs(z - br.z) <= br.halfZ)
        return br;
    }
    return null;
  }

  _buildLandmarks() {
    const batches = new Map();
    const add = (key, geo, cast = true, receive = true) =>
      this._addBatch(batches, key, geo, cast, receive);

    // ── APEX GARAGE ─────────────────────────────────────────
    const gx = -640,
      gz = 480;
    // forecourt
    const fore = new THREE.PlaneGeometry(124, 62);
    fore.rotateX(-Math.PI / 2);
    fore.translate(gx, 0.065, gz - 33);
    add("concrete", fore, false, true);
    // parking bay lines
    for (let i = 0; i < 3; i++) {
      const line = new THREE.BoxGeometry(0.16, 0.02, 26);
      line.translate(gx - 34 + i * 28, 0.08, gz - 52);
      add("yellow", line, false, true);
    }
    // building shell
    const wallH = 11;
    add(
      "metalDark",
      (() => {
        const g = new THREE.BoxGeometry(18, wallH, 76);
        g.translate(gx - 54, wallH / 2, gz + 25);
        return g;
      })(),
    );
    add(
      "metalDark",
      (() => {
        const g = new THREE.BoxGeometry(18, wallH, 76);
        g.translate(gx + 54, wallH / 2, gz + 25);
        return g;
      })(),
    );
    add(
      "metalDark",
      (() => {
        const g = new THREE.BoxGeometry(124, wallH, 16);
        g.translate(gx, wallH / 2, gz + 54);
        return g;
      })(),
    );
    add(
      "metalDark",
      (() => {
        const g = new THREE.BoxGeometry(36, wallH, 16);
        g.translate(gx - 45, wallH / 2, gz - 6);
        return g;
      })(),
    );
    add(
      "metalDark",
      (() => {
        const g = new THREE.BoxGeometry(36, wallH, 16);
        g.translate(gx + 45, wallH / 2, gz - 6);
        return g;
      })(),
    );
    add(
      "metalDark",
      (() => {
        const g = new THREE.BoxGeometry(124, 4.2, 16);
        g.translate(gx, wallH - 2.1, gz - 6);
        return g;
      })(),
    );
    // roof
    add(
      "roof",
      (() => {
        const g = new THREE.BoxGeometry(124, 0.8, 76);
        g.translate(gx, wallH + 0.2, gz + 25);
        return g;
      })(),
    );
    // interior floor + ceiling lights
    const floor = new THREE.PlaneGeometry(108, 68);
    floor.rotateX(-Math.PI / 2);
    floor.translate(gx, 0.09, gz + 26);
    add("concreteDark", floor, false, true);
    for (let i = 0; i < 4; i++) {
      const strip = new THREE.BoxGeometry(60, 0.12, 1.2);
      strip.translate(gx, 9.8, gz + 12 + i * 14);
      add("lampHead", strip, false, false);
    }
    // lift platform
    add(
      "metalMid",
      (() => {
        const g = new THREE.BoxGeometry(18, 0.4, 10);
        g.translate(gx + 22, 0.35, gz + 26);
        return g;
      })(),
    );
    add(
      "metalMid",
      (() => {
        const g = new THREE.BoxGeometry(1.2, 4.6, 1.2);
        g.translate(gx + 14, 2.4, gz + 26);
        return g;
      })(),
    );
    add(
      "metalMid",
      (() => {
        const g = new THREE.BoxGeometry(1.2, 4.6, 1.2);
        g.translate(gx + 30, 2.4, gz + 26);
        return g;
      })(),
    );
    // workbench
    add(
      "wood",
      (() => {
        const g = new THREE.BoxGeometry(26, 1.2, 3);
        g.translate(gx - 28, 0.7, gz + 52);
        return g;
      })(),
    );
    add(
      "metalDark",
      (() => {
        const g = new THREE.BoxGeometry(22, 2.2, 2);
        g.translate(gx - 28, 2.3, gz + 53);
        return g;
      })(),
    );
    this._flushBatches(batches);

    const gLowSign = new THREE.Mesh(
      new THREE.PlaneGeometry(44, 6.8),
      new THREE.MeshBasicMaterial({
        map: signTexture(
          "APEX GARAGE",
          "PERFORMANCE · TUNING · DETAILING",
          "#ffb020",
        ),
        transparent: true,
        toneMapped: false,
        depthWrite: false,
      }),
    );
    gLowSign.position.set(gx, 8.3, gz - 14.4);
    gLowSign.rotation.y = Math.PI;
    this.group.add(gLowSign);

    const neonStrip = new THREE.Mesh(
      new THREE.BoxGeometry(104, 0.22, 0.22),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xffb020).multiplyScalar(2.4),
        toneMapped: false,
      }),
    );
    neonStrip.position.set(gx, wallH + 0.7, gz - 14.1);
    this.group.add(neonStrip);
    const neonStrip2 = neonStrip.clone();
    neonStrip2.position.set(gx - 62.6, wallH * 0.5, gz - 13.8);
    neonStrip2.rotation.z = Math.PI / 2;
    neonStrip2.scale.set(1, 1, 1);
    this.group.add(neonStrip2);

    this._parkedLight(0xffc27a, 26, 70, 1.6, gx, 8, gz + 26);
    this._parkedLight(0xffd9a8, 18, 55, 1.8, gx, 7.2, gz - 44);

    this.colliders.push(
      {
        minX: gx - 62,
        maxX: gx - 45,
        minZ: gz - 15,
        maxZ: gz + 62,
        tag: "garage",
      },
      {
        minX: gx + 45,
        maxX: gx + 62,
        minZ: gz - 15,
        maxZ: gz + 62,
        tag: "garage",
      },
      {
        minX: gx - 62,
        maxX: gx + 62,
        minZ: gz + 46,
        maxZ: gz + 62,
        tag: "garage",
      },
      {
        minX: gx - 63,
        maxX: gx - 27,
        minZ: gz - 14,
        maxZ: gz + 2,
        tag: "garage",
      },
      {
        minX: gx + 27,
        maxX: gx + 63,
        minZ: gz - 14,
        maxZ: gz + 2,
        tag: "garage",
      },
      {
        minX: gx - 38,
        maxX: gx - 18,
        minZ: gz + 50,
        maxZ: gz + 55,
        tag: "garage",
      },
      {
        minX: gx + 12,
        maxX: gx + 32,
        minZ: gz + 19,
        maxZ: gz + 33,
        tag: "lift",
      },
    );
    this._mapFootprint(gx, gz + 25, 124, 76, 11, "metal");

    // ── APEX MOTORS ────────────────────────────────────────
    const dx = 640,
      dz = -480;
    const dealerBatches = new Map();
    const add2 = (key, geo, cast = true, receive = true) =>
      this._addBatch(dealerBatches, key, geo, cast, receive);
    const showFloor = new THREE.PlaneGeometry(110, 64);
    showFloor.rotateX(-Math.PI / 2);
    showFloor.translate(dx - 8, 0.07, dz);
    add2("concrete", showFloor, false, true);
    // platform
    const platform = new THREE.Mesh(
      new THREE.CylinderGeometry(10, 10, 0.3, 40),
      this.mats.concreteDark,
    );
    platform.position.set(DEALER.x + 26, 0.2, DEALER.z);
    platform.receiveShadow = true;
    this.group.add(platform);
    const platformRing = new THREE.Mesh(
      new THREE.TorusGeometry(9.6, 0.09, 6, 60),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x25e0ff).multiplyScalar(2.2),
        toneMapped: false,
      }),
    );
    platformRing.rotation.x = Math.PI / 2;
    platformRing.position.set(DEALER.x + 26, 0.38, DEALER.z);
    this.group.add(platformRing);

    // glass showroom
    const bw = 84,
      bd = 92,
      bh = 13;
    add2(
      "metalDark",
      (() => {
        const g = new THREE.BoxGeometry(bw, 0.9, bd);
        g.translate(dx + 18, 12.6, dz);
        return g;
      })(),
    );
    for (const s of [-1, 1]) {
      add2(
        "metalDark",
        (() => {
          const g = new THREE.BoxGeometry(0.9, bh, bd);
          g.translate(dx + 18 + (s * bw) / 2, bh / 2, dz);
          return g;
        })(),
      );
      add2(
        "metalDark",
        (() => {
          const g = new THREE.BoxGeometry(bw, bh, 0.9);
          g.translate(dx + 18, bh / 2, dz + (s * bd) / 2);
          return g;
        })(),
      );
    }
    const glassWest = new THREE.Mesh(
      new THREE.BoxGeometry(0.3, 10, bd - 10),
      this.mats.displayGlass,
    );
    glassWest.position.set(dx - 24, 5.4, dz);
    this.group.add(glassWest);
    const glassN = new THREE.Mesh(
      new THREE.BoxGeometry(bw - 10, 10, 0.3),
      this.mats.displayGlass,
    );
    glassN.position.set(dx + 18, 5.4, dz - bd / 2 + 5);
    this.group.add(glassN);
    const glassS = glassN.clone();
    glassS.position.z = dz + bd / 2 - 5;
    this.group.add(glassS);
    const dealerCeil = new THREE.Mesh(
      new THREE.BoxGeometry(bw - 12, 0.1, bd - 12),
      this.mats.lampHead,
    );
    dealerCeil.position.set(dx + 18, 11.9, dz);
    this.group.add(dealerCeil);
    this._flushBatches(dealerBatches);

    const dSign = new THREE.Mesh(
      new THREE.PlaneGeometry(44, 6.8),
      new THREE.MeshBasicMaterial({
        map: signTexture(
          "APEX MOTORS",
          "FINE PERFORMANCE AUTOMOBILES",
          "#25e0ff",
        ),
        transparent: true,
        toneMapped: false,
        depthWrite: false,
      }),
    );
    dSign.position.set(dx - 24.6, 9.2, dz);
    dSign.rotation.y = -Math.PI / 2;
    this.group.add(dSign);
    const dNeon = new THREE.Mesh(
      new THREE.BoxGeometry(0.22, 0.22, bd - 8),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x25e0ff).multiplyScalar(2.4),
        toneMapped: false,
      }),
    );
    dNeon.position.set(dx - 24.4, 12.9, dz);
    this.group.add(dNeon);

    this._parkedLight(0xbfe9ff, 24, 80, 1.5, dx + 18, 9, dz);

    this.colliders.push({
      minX: dx - 25,
      maxX: dx + 60,
      minZ: dz - 46,
      maxZ: dz + 46,
      tag: "dealer",
    });
    this._mapFootprint(dx + 18, dz, 84, 92, 13, "glass");
  }

  _makeSign(text, sub, color, x, y, z, ry, w = 44, h = 6.9) {
    const mat = new THREE.MeshBasicMaterial({
      map: signTexture(text, sub, color),
      transparent: true,
      toneMapped: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(x, y, z);
    mesh.rotation.y = ry;
    this.group.add(mesh);
    return mesh;
  }

  _buildCityLandmarks() {
    this._buildBigFields();
    this._buildBusTerminal();
    this._buildMarket();
    this._buildTower();
    this._buildMall();
    this._buildSubwayStations();
  }

  _mapFootprint(x, z, w, d, h = 10, style = "modern") {
    this.buildings.push({ x, z, w, d, h, style, poi: true });
  }

  // Perimeter wall around an airfield site, laid in the field's OWN frame: the
  // site is the local box x ±hl, z ±hd and the whole thing turns by `yaw`, so one
  // helper serves a field pointing anywhere. Solid on every face except one gated
  // vehicle opening on the west face (that is how a car gets onto the apron).
  // Nothing crosses the fence any more: the street each field swallowed is paved
  // as apron, so the wall has no gap to keep for traffic and the routing graph
  // drops those legs — see `AIRFIELD_SITES`.
  // The band is a ground-level collider only: it gets y0/y1 so a car on the
  // parkour tower deck above the apron is never stopped by it.
  _perimeterWall(cx, cz, yaw, hl, hd, add, name, opts = {}) {
    const H = 4.6,
      t = WALL_T;
    const cos = Math.cos(yaw),
      sin = Math.sin(yaw);
    const toWorld = (x, z) => ({
      x: cx + x * cos - z * sin,
      z: cz + x * sin + z * cos,
    });
    const put = (w, h, d, x, y, z, k, cast = true) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) g.rotateY(yaw);
      const p = toWorld(x, z);
      g.translate(p.x, y, p.z);
      add(k, g, cast, false);
    };
    const collideRect = (x0, x1, z0, z1, tag) => {
      const pts = [
        toWorld(x0, z0),
        toWorld(x1, z0),
        toWorld(x0, z1),
        toWorld(x1, z1),
      ];
      this.colliders.push({
        minX: Math.min(...pts.map((p) => p.x)),
        maxX: Math.max(...pts.map((p) => p.x)),
        minZ: Math.min(...pts.map((p) => p.z)),
        maxZ: Math.max(...pts.map((p) => p.z)),
        y0: -0.5,
        y1: H + 0.8,
        tag,
      });
    };
    const segments = (lo, hi, holes) => {
      const out = [];
      let cur = lo;
      for (const [a, b] of holes) {
        if (a > cur) out.push([cur, Math.min(a, hi)]);
        if (b > cur) cur = Math.min(b, hi);
      }
      if (cur < hi) out.push([cur, hi]);
      return out;
    };
    // one length of wall: the concrete band, a metal cap and its collider
    const run = (x0, x1, z0, z1) => {
      const w = x1 - x0,
        d = z1 - z0;
      if (w < 0.5 || d < 0.5) return;
      put(w, H, d, (x0 + x1) / 2, H / 2, (z0 + z1) / 2, "concreteDark");
      put(
        w + 0.05,
        0.16,
        d + 0.05,
        (x0 + x1) / 2,
        H + 0.08,
        (z0 + z1) / 2,
        "metalDark",
        false,
      );
      collideRect(x0, x1, z0, z1, "airport-wall");
    };

    for (const [z0, z1] of [
      [-hd, -hd + t],
      [hd - t, hd],
    ])
      run(-hl, hl, z0, z1);
    const mouth = [[-GATE_W / 2, GATE_W / 2]];
    if (opts.carGate) {
      for (const [a, b] of segments(-hd, hd, mouth)) run(hl - t, hl, a, b);
    } else {
      run(hl - t, hl, -hd, hd);
    }
    for (const [a, b] of segments(-hd, hd, mouth)) run(-hl, -hl + t, a, b);
    // floodlit gate jamb so the opening reads at night
    for (const fx of opts.carGate ? [-hl, hl] : [-hl]) {
      for (const s of [-1, 1]) {
        put(
          0.5,
          0.5,
          0.5,
          fx + (fx < 0 ? -1.15 : 1.15),
          7.4,
          s * (GATE_W / 2 + 1.1),
          "neonCyan",
          false,
        );
      }
    }

    this._securityGate(cx, cz, yaw, -hl, add, name, opts);
    if (opts.carGate) {
      // A second gate on the face opposite the fleet's own, so a car has
      // somewhere to come and go. Half a turn of the frame puts the helper's
      // `outside` on the street this face actually looks onto, which means the
      // check-in squares, the cabin and the leaves all mirror without any of
      // their maths having to know which side of the compound they are on.
      this._securityGate(cx, cz, yaw + Math.PI, -hl, add, opts.carGate.name, {
        label: opts.carGate.label,
      });
    }
  }

  // The guarded vehicle gate every airside site has: two concrete pillars, a pair
  // of painted check-in squares (one on the approach, one just inside), a STOP
  // sign, a portable guard cabin and the sliding leaves. The game layer watches
  // `airfieldGates` and clears a car through after it holds still on a square.
  // `gx` is the local x of the face the gate sits in, so the same kit serves a
  // 126 m single-block fence and a 286 m airport wall. `opts.label` restates the
  // hold instruction for the sign, `opts.service` marks a gate whose own fleet may
  // hold it open on a timetable (see `busTimetable`).
  _securityGate(cx, cz, yaw, gx, add, name, opts = {}) {
    const cos = Math.cos(yaw),
      sin = Math.sin(yaw);
    const toWorld = (x, z) => ({
      x: cx + x * cos - z * sin,
      z: cz + x * sin + z * cos,
    });
    const put = (w, h, d, x, y, z, k, cast = true) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) g.rotateY(yaw);
      const p = toWorld(x, z);
      g.translate(p.x, y, p.z);
      add(k, g, cast, false);
    };
    const plate = (w, d, x, z, y, k) => {
      const g = new THREE.PlaneGeometry(w, d);
      g.rotateX(-Math.PI / 2);
      if (yaw) g.rotateY(yaw);
      const p = toWorld(x, z);
      g.translate(p.x, y, p.z);
      add(k, g, false, true);
    };

    const HALF = 7.5,
      OUT = gx - 7.5,
      IN2 = gx + 7.5;

    const collideRect = (x0, x1, z0, z1, tag) => {
      const pts = [
        toWorld(x0, z0),
        toWorld(x1, z0),
        toWorld(x0, z1),
        toWorld(x1, z1),
      ];
      this.colliders.push({
        minX: Math.min(...pts.map((p) => p.x)),
        maxX: Math.max(...pts.map((p) => p.x)),
        minZ: Math.min(...pts.map((p) => p.z)),
        maxZ: Math.max(...pts.map((p) => p.z)),
        tag,
      });
    };

    for (const s of [-1, 1]) {
      put(0.62, 4.2, 0.62, gx, 2.1, s * (HALF + 0.31), "concreteDark");
      put(0.78, 0.18, 0.78, gx, 4.3, s * (HALF + 0.31), "metalDark", false);
    }
    const bar = new THREE.BoxGeometry(0.4, 0.4, GATE_W + 2.2);
    if (yaw) bar.rotateY(yaw);
    const bp = toWorld(gx - 1.15, 0);
    bar.translate(bp.x, 6.4, bp.z);
    add("neonAmber", bar, false, false);

    // check-in squares: one on the approach, one just inside the gate
    for (const sx of [OUT, IN2]) {
      if (opts.service) {
        // Hatched yellow rather than a solid yellow box: a box reads as "stop
        // here and the barrier lifts", the one thing this gate never does.
        plate(6.8, 6.8, sx, 0, 0.081, "paintWhite");
        for (let k = -3; k <= 3; k++)
          plate(6.4, 0.42, sx, k * 0.95, 0.083, "paintYellow");
        continue;
      }
      plate(6.8, 6.8, sx, 0, 0.081, "paintWhite");
      plate(5.6, 5.6, sx, 0, 0.083, "paintYellow");
      plate(0.5, 5.6, sx - 2.4, 0, 0.085, "paintWhite");
      plate(0.5, 5.6, sx + 2.4, 0, 0.085, "paintWhite");
    }
    const stopPos = toWorld(OUT, 5.4);
    this._makeSign(
      opts.service ? "BUS GATE" : "STOP",
      opts.label || "AIRFIELD SECURITY · HOLD 2 S",
      "#ffb020",
      stopPos.x,
      3.1,
      stopPos.z,
      yaw - Math.PI / 2,
      4.2,
      1.5,
    );

    // portable guard cabin just inside the fence, window toward the gate
    const cb = IN2 - 0.5;
    put(3.6, 0.2, 3.2, cb, 0.1, 12.6, "concreteDark", false);
    put(3.1, 2.7, 2.7, cb, 1.5, 12.6, "containerB");
    put(3.3, 0.18, 2.9, cb, 2.94, 12.6, "metalDark", false);
    put(0.09, 1.1, 1.6, cb - 1.56, 1.9, 12.6, "displayGlass", false);
    put(0.95, 2.05, 0.09, cb + 1.3, 1.12, 11.24, "metalDark", false);
    put(1.3, 0.16, 0.8, cb + 1.3, 0.08, 10.75, "concreteDark", false);
    put(1.8, 0.3, 0.08, cb, 2.72, 11.24, "neonAmber", false);
    put(0.26, 0.26, 0.26, cb, 3.06, 12.6, "lampHead", false);
    collideRect(cb - 1.7, cb + 1.7, 11.05, 14.15, "guard-cabin");

    // sliding leaves: merged bars, hi-vis cap, animated along the fence line
    const LEAF = 7.35;
    const leafGeo = () => {
      const parts = [];
      const bar = (w, h, d, x, y, z) => {
        const g = new THREE.BoxGeometry(w, h, d);
        g.translate(x, y, z);
        parts.push(g);
      };
      bar(0.1, 0.1, LEAF, 0, 0.35, 0);
      bar(0.1, 0.1, LEAF, 0, 2.35, 0);
      bar(0.12, 2.35, 0.12, 0, 1.3, -LEAF / 2 + 0.06);
      bar(0.12, 2.35, 0.12, 0, 1.3, LEAF / 2 - 0.06);
      bar(0.07, 0.07, LEAF, 0, 1.35, 0);
      for (let i = -3; i <= 3; i++)
        bar(0.06, 2.05, 0.06, 0, 1.32, i * (LEAF / 7));
      return mergeGeometries(parts, false);
    };
    const capGeo = new THREE.BoxGeometry(0.18, 0.2, LEAF - 0.3);
    capGeo.translate(0, 2.56, 0);
    const mkLeaf = () => {
      const m = new THREE.Mesh(leafGeo(), this.mats.metalMid);
      m.castShadow = true;
      m.receiveShadow = false;
      const cap = new THREE.Mesh(capGeo, this.mats.yellow);
      m.add(cap);
      this.group.add(m);
      return m;
    };
    const gateGroup = new THREE.Group();
    const gp = toWorld(gx, 0);
    gateGroup.position.set(gp.x, 0, gp.z);
    gateGroup.rotation.y = yaw;
    this.group.add(gateGroup);
    // leaves live under a rotated frame, so animating local z slides them
    const leafA = mkLeaf();
    const leafB = mkLeaf();
    gateGroup.add(leafA);
    gateGroup.add(leafB);
    leafA.position.z = LEAF / 2 + 0.05;
    leafB.position.z = -(LEAF / 2 + 0.05);

    // closed-gate collider; removed by update() while the leaves are open
    const gpts = [
      toWorld(gx - 0.35, -HALF),
      toWorld(gx + 0.35, -HALF),
      toWorld(gx - 0.35, HALF),
      toWorld(gx + 0.35, HALF),
    ];
    const collider = {
      minX: Math.min(...gpts.map((p) => p.x)),
      maxX: Math.max(...gpts.map((p) => p.x)),
      minZ: Math.min(...gpts.map((p) => p.z)),
      maxZ: Math.max(...gpts.map((p) => p.z)),
      // Its own tag: a service bus asks for this one by name, so the exemption
      // cannot leak to any other collider and no other vehicle can name it.
      tag: opts.service ? "bus-gate" : "airfield-gate",
    };
    this.colliders.push(collider);

    this.airfieldGates.push({
      name,
      x: gp.x,
      z: gp.z,
      yaw,
      outside: toWorld(OUT, 0),
      inside: toWorld(IN2, 0),
      open: false,
      openAmt: 0,
      blocking: true,
      hold: 0,
      // `holdOpen` is a second, driver-owned reason to keep the leaves retracted:
      // the guard cabin raises them for the terminal's own service bus on a
      // timetable, while `open` is the player's own cleared check-in.
      holdOpen: 0,
      service: !!opts.service,
      // A bus gate belongs to the fleet: no check-in, no car and no player gets
      // across its line, and the collider behind the leaves never comes off.
      busOnly: !!opts.service,
      leafA,
      leafB,
      leafClosed: LEAF / 2 + 0.05,
      leafTravel: LEAF,
      collider,
    });
  }

  // ── Airfield perimeter fence + guarded vehicle gate ───────────────────────
  // Steel picket fence around the apron with one sliding gate on the street
  // side (local west). Two check-in boxes are painted on the ground — one
  // outside, one inside — and the game layer flips `open` after the player
  // stops on either. update() then slides the leaves and swaps the collider.
  // One painted runway designator digit out of seven strokes (three bars, four
  // uprights), so the numbers stay in proportion with the strip they sit on.
  // Everything here is in the strip's own frame: `paint(across, along, u, v, y, k)`
  // where u is measured across the strip and v down its length.
  _rwyDigit(paint, u, y, v, d) {
    const mask = {
      0: "T UR LR B LL UL",
      1: "UR LR",
      2: "T UR M LL B",
      3: "T UR M LR B",
      4: "UL M UR LR",
      5: "T UL M LR B",
      6: "T UL M LL B LR",
      7: "T UR LR",
      8: "T UR LR B LL UL M",
      9: "T UR LR B UL M",
    }[d];
    if (!mask) return;
    const up = 2.9,
      wide = 3.4;
    for (const s of mask.split(" ")) {
      if (s === "T") paint(wide, 1, u, v - up, y, "white", 0.04);
      else if (s === "M") paint(wide, 1, u, v, y, "white", 0.04);
      else if (s === "B") paint(wide, 1, u, v + up, y, "white", 0.04);
      else if (s === "UL") paint(1, up, u, v - up / 2, y, "white", 0.04);
      else if (s === "UR") paint(1, up, u + wide, v - up / 2, y, "white", 0.04);
      else if (s === "LL") paint(1, up, u, v + up / 2, y, "white", 0.04);
      else paint(1, up, u + wide, v + up / 2, y, "white", 0.04);
    }
  }

  // A wide-body runway drawn from its own constants: the dark strip, centreline
  // dashes, a threshold ladder at each end, the designator numbers and the edge
  // light bars. Everything is proportional to r.w/r.l, so enlarging a field is a
  // one-line change in the constants block and the paint stays in proportion.
  // `slab(w, d, x, z, y, key)` and `box(w, h, d, x, y, z, key)` are the caller's
  // batch helpers, both working in the field's own local frame. A strip is
  // described across its own length (r.axis 'z' runs the long way up the field,
  // 'x' runs it east), so the whole design is laid out in strip space and turned
  // onto the field at the end — a real rotation, not a swap of axes, which is why
  // the numbers still read correctly on an east-west strip.
  _runwayStrip(slab, box, cx, cz, r, lights = true) {
    const hw = r.w / 2,
      hl = r.l / 2;
    const alongX = r.axis === "x";
    const at = (u, v) =>
      alongX
        ? { x: cx + r.x + v, z: cz + r.z - u }
        : { x: cx + r.x + u, z: cz + r.z + v };
    const slabAt = (aw, al, u, v, y, k) => {
      const p = at(u, v);
      slab(alongX ? al : aw, alongX ? aw : al, p.x, p.z, y, k);
    };
    const paint = (aw, al, u, v, y, k, h = 0.02) => {
      const p = at(u, v);
      box(alongX ? al : aw, h, alongX ? aw : al, p.x, y, p.z, k);
    };
    slabAt(r.w, r.l, 0, 0, 0.078, "concreteDark");
    for (let v = -hl + 12; v <= hl - 12; v += 11)
      paint(0.6, 7.2, 0, v, 0.092, "white");
    const keys = 7;
    for (const end of [-1, 1]) {
      const vt = end * (hl - 3);
      for (let i = 0; i < keys; i++) {
        paint(
          (r.w / keys) * 0.78,
          6,
          -hw + (r.w * (i + 0.5)) / keys,
          vt,
          0.092,
          "white",
        );
      }
      // designator, read on the approach to that end
      const num =
        end > 0
          ? r.digits
            ? r.digits[0]
            : "12"
          : r.digits
            ? r.digits[1]
            : "30";
      for (let i = 0; i < num.length; i++) {
        this._rwyDigit(
          paint,
          -4.3 + i * 4.6,
          0.094,
          end * (hl - 12),
          Number(num[i]),
        );
      }
    }
    if (!lights) return;
    for (const s of [-1, 1]) {
      for (let v = -hl + 2; v <= hl - 2; v += 8) {
        paint(0.35, 0.35, s * (hw + 1.4), v, 0.1, "lampHead", 0.14);
      }
    }
  }

  // ── Three big fields, one builder ──────────────────────────────────────────
  // Every airport owns two city blocks and a 200 m strip: runway along the back of
  // the site, a parallel taxiway in front of it, four nose-in gates, the terminal
  // on the street side and a ramp at the far end. The street each field swallowed
  // belongs to the airport now — paved as apron, fenced in, and off the routing
  // graph — so the terminal is one building and nothing drives through the middle.
  // Everything below is LOCAL metres: +x runs down the field, +z is toward
  // the street, and the whole plan turns by the site's own yaw.
  _buildBigFields() {
    const sites = [
      { id: "airport", yaw: 0, cargo: true },
      { id: "airfield-south", yaw: Math.PI / 2, cargo: false },
      { id: "airfield-north", yaw: 0, cargo: false },
    ];
    sites.forEach((s, i) => {
      const lm = LANDMARKS.find((l) => l.id === s.id);
      if (lm) this._buildBigField(lm.x, lm.z, s.yaw, lm, s.cargo, i);
    });
    // Three fields on one grid, a quarter of an hour apart. That is what puts a
    // lift-off somewhere on the map every fifteen minutes and keeps any single
    // strip's own departures and landings twenty minutes clear of each other.
    const dep = this.planeDepartures;
    dep.count = this.planes.length;
    dep.takeoffs = sites.length * 2;
    dep.arrivals = sites.length;
  }

  _buildBigField(cx, cz, yaw, lm, cargo, idx) {
    const b = new Map();
    const add = (k, g, c = true, r = true) => this._addBatch(b, k, g, c, r);
    const cos = Math.cos(yaw),
      sin = Math.sin(yaw);
    const swap = Math.abs(sin) > 0.5;
    const toWorld = (x, z) => ({
      x: cx + x * cos - z * sin,
      z: cz + x * sin + z * cos,
    });
    const box = (w, h, d, x, y, z, k) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) g.rotateY(yaw);
      const p = toWorld(x, z);
      g.translate(p.x, y, p.z);
      add(k, g);
    };
    const slab = (w, d, x, z, y, k) => {
      const g = new THREE.PlaneGeometry(w, d);
      g.rotateX(-Math.PI / 2);
      if (yaw) g.rotateY(yaw);
      const p = toWorld(x, z);
      g.translate(p.x, y, p.z);
      add(k, g, false, true);
    };
    const aabb = (x0, x1, z0, z1, tag) => {
      const pts = [
        toWorld(x0, z0),
        toWorld(x1, z0),
        toWorld(x0, z1),
        toWorld(x1, z1),
      ];
      this.colliders.push({
        minX: Math.min(...pts.map((p) => p.x)),
        maxX: Math.max(...pts.map((p) => p.x)),
        minZ: Math.min(...pts.map((p) => p.z)),
        maxZ: Math.max(...pts.map((p) => p.z)),
        tag,
      });
    };
    const footprint = (x, z, w, d, h, style) => {
      const p = toWorld(x, z);
      this._mapFootprint(p.x, p.z, swap ? d : w, swap ? w : d, h, style);
    };
    // A parked airframe is placed in WORLD space, so its heading has to carry the
    // field's own rotation: `lyaw` is the heading inside the field frame.
    const putPlane = (lx, lz, lyaw, s) => {
      const p = toWorld(lx, lz);
      this._addParkedAirliner(add, p.x, p.z, lyaw - yaw, s);
    };
    // one apron floodlight mast — emissive heads, because a real light per mast
    // would be paid for in every fragment on the ground
    const mast = (mx, mz, h = 18) => {
      const pole = new THREE.CylinderGeometry(0.26, 0.4, h, 6);
      const p = toWorld(mx, mz);
      pole.translate(p.x, h / 2, p.z);
      add("metalMid", pole);
      for (const s of [-1, 1]) {
        const head = new THREE.BoxGeometry(0.5, 0.6, 1.9);
        if (yaw) head.rotateY(yaw);
        const hp = toWorld(mx + s * 1.1, mz);
        head.translate(hp.x, h + 0.4, hp.z);
        add("lampHead", head, false, false);
      }
    };

    // Apron slab, then the strips laid on top of it. The plates are paint-deep and
    // the car floats on analytic ground, so none of this is felt through the wheel.
    slab(FIELD_L, FIELD_D, 0, 0, 0.061, "concrete");
    this._runwayStrip(slab, box, 0, 0, RWY_B, true);
    slab(TWY_B.l, TWY_B.w, TWY_B.x, TWY_B.z, 0.073, "concreteDark");
    for (const lx of [-108, -86, 44])
      slab(16, 58, lx, -29, 0.075, "concreteDark");

    // The street the field swallowed is apron now: the slab above is poured over
    // the whole site, so the only paint down the middle is the strip's own.

    // Taxiway centreline the length of the strip, then one lead-in line and a stop
    // bar for every stand.
    const t0 = TWY_B.x - TWY_B.l / 2 + 6,
      t1 = TWY_B.x + TWY_B.l / 2 - 6;
    box(t1 - t0, 0.02, 0.32, (t0 + t1) / 2, 0.079, TWY_B.z, "paintYellow");
    for (const sx of STAND_B.slots) {
      box(0.42, 0.02, 44, sx, 0.086, 8, "paintYellow");
      box(7, 0.02, 0.42, sx, 0.088, 40, "paintYellow");
    }
    // The timetabled landing has a stand but no bridge, so it still gets the
    // lead-in and the stop bar: the paint is what says the jet on it is parked
    // there on schedule rather than left there.
    box(0.42, 0.02, 44, ARRIVE_B.x, 0.086, 8, "paintYellow");
    box(7, 0.02, 0.42, ARRIVE_B.x, 0.088, ARRIVE_B.z + 11.2, "paintYellow");

    // Terminal: one building the width of the field, apron-side glass under a
    // mullion grid, roof plant, and a boarding bridge reaching over each stand.
    const TZ = 52,
      TD = 11,
      TH = 14,
      FACE = TZ - TD / 2;
    for (const [wx, ww] of [[-36.5, 205]]) {
      box(ww, TH, TD, wx, TH / 2, TZ, "metalDark");
      box(ww + 2, 0.8, TD + 2, wx, TH + 0.4, TZ, "roof");
      box(ww - 6, 9, 0.4, wx, 5.2, FACE - 0.25, "displayGlass");
      const n = Math.max(4, Math.round(ww / 11));
      for (let i = 0; i <= n; i++)
        box(
          0.5,
          9.4,
          0.5,
          wx - ww / 2 + (i * ww) / n,
          5.2,
          FACE - 0.3,
          "metalMid",
        );
      for (let i = 0; i < 4; i++)
        box(
          5.6,
          3.2,
          2.6,
          wx - ww / 3.5 + (i * ww) / 5,
          TH + 2,
          TZ,
          "metalMid",
        );
      aabb(wx - ww / 2, wx + ww / 2, FACE, TZ + TD / 2, "airport");
      footprint(wx, TZ, ww, TD, TH, "metal");
    }
    for (const sx of STAND_B.slots) {
      const bx = sx + 6;
      box(2.8, 3.2, 7.5, bx, 4.4, FACE - 3.6, "metalMid");
      box(3.2, 3.4, 3.4, bx, 4.5, FACE - 8.4, "metalDark");
      box(0.5, 2.9, 0.5, bx, 1.45, FACE - 3, "metalMid");
      aabb(bx - 0.25, bx + 0.25, FACE - 3.25, FACE - 2.75, "airport");
      // the jet on the stand, nose-in toward the bridge it boards from. The
      // westernmost gate is the departure staging stand — the jet that lives there
      // is animated, so nothing is batched into its paint.
      if (sx !== STAGE_B.x) putPlane(sx, STAND_B.z, 0, STAND_B.s);
    }
    // The field's own general-aviation row, on the hardstanding between the
    // taxiway and the gate line. Five small airframes, stood in the gaps between
    // the lead-ins so nothing rests on a painted line and no wingtip reaches a
    // neighbour. An apron with four jets on it reads as a drawing of an airport;
    // one with a dozen reads as a place.
    for (const gx of GA_B.slots) {
      box(0.42, 0.02, 11, gx, 0.087, 5.6, "paintYellow");
      putPlane(gx, GA_B.z, 0, GA_B.s);
    }
    const landside = TZ + TD / 2;
    const signP = toWorld(45, landside + 0.7);
    this._makeSign(
      lm.name,
      lm.sub,
      lm.color,
      signP.x,
      12.6,
      signP.z,
      -yaw,
      44,
      7,
    );
    const doorP = toWorld(45, landside + 0.4);
    this.terminalDoors.push({ x: doorP.x, z: doorP.z, yaw: -yaw, name: lm.id });

    // The far end of the field is the ramp: freight and maintenance at APEX CITY,
    // an executive line and one hangar at the two satellite airports.
    for (const [mx, mz] of [
      [70, -56],
      [140, -20],
      [70, 20],
    ])
      mast(mx, mz);
    if (cargo) {
      for (const [hx, hz] of [
        [124, -42],
        [124, -6],
      ]) {
        box(26, 11, 30, hx, 5.5, hz, "metal");
        box(28, 0.9, 32, hx, 11.45, hz, "roof");
        box(0.5, 8.4, 22, hx - 13.4, 4.2, hz, "metalDark");
        for (const s of [-1, 1])
          box(0.6, 8.8, 1.2, hx - 13.2, 4.4, hz + s * 11.4, "metalMid");
        box(6, 3.2, 8, hx - 6, 1.6, hz + 19, "metalMid");
        aabb(hx - 14, hx + 14, hz - 16, hz + 16, "airport");
        aabb(hx - 9, hx - 3, hz + 15, hz + 23, "airport");
        footprint(hx, hz, 26, 30, 11, "metal");
        putPlane(92, hz, Math.PI / 2, 0.5);
      }
      putPlane(92, 26, 0, 0.55);
      box(60, 10, 12, 105, 5, 46, "metalDark");
      box(62, 0.8, 14, 105, 10.4, 46, "roof");
      box(54, 6.5, 0.4, 105, 4.4, 39.7, "displayGlass");
      for (let i = 0; i < 6; i++)
        box(0.5, 7, 0.5, 80 + i * 10, 4.2, 39.6, "metalMid");
      const cs = toWorld(105, 39.4);
      this._makeSign(
        "APEX CARGO RAMP",
        "FREIGHT · EXPRESS · MAINTENANCE",
        "#ffb020",
        cs.x,
        8.6,
        cs.z,
        Math.PI - yaw,
        42,
        6.6,
      );
      aabb(75, 135, 40, 52, "airport");
      footprint(105, 46, 60, 12, 10, "metal");
      for (let i = 0; i < 6; i++) {
        box(
          4.4,
          1.5,
          3.2,
          110 + (i % 3) * 6,
          0.75,
          20 + Math.floor(i / 3) * 6,
          "containerB",
        );
      }
    } else {
      box(26, 12, 34, 124, 6, -34, "metal");
      box(28, 0.9, 36, 124, 12.45, -34, "roof");
      box(0.5, 9, 24, 110.6, 4.5, -34, "metalDark");
      box(6, 3.4, 8, 118, 1.7, -13, "metalMid");
      aabb(110, 138, -51, -17, "airport");
      aabb(115, 121, -17, -9, "airport");
      footprint(124, -34, 26, 34, 12, "metal");
      putPlane(96, -34, Math.PI / 2, 0.6);
      box(56, 9, 12, 105, 4.5, 44, "modern");
      box(58, 0.8, 14, 105, 9.4, 44, "roof");
      box(50, 6, 0.4, 105, 4.2, 37.7, "displayGlass");
      for (let i = 0; i < 5; i++)
        box(0.5, 6.4, 0.5, 83 + i * 11, 4, 37.6, "metalMid");
      const es = toWorld(105, 37.4);
      this._makeSign(
        "APEX EXECUTIVE RAMP",
        "FBO · CHARTER · HANGARAGE",
        "#7cd6ff",
        es.x,
        8,
        es.z,
        Math.PI - yaw,
        40,
        6.4,
      );
      aabb(77, 133, 38, 50, "airport");
      footprint(105, 44, 56, 12, 9, "modern");
      for (const jx of [70, 84, 98, 112]) {
        putPlane(jx, 26, 0, 0.3);
        box(0.42, 0.02, 26, jx, 0.086, 14, "paintYellow");
      }
    }
    for (const tz of [-10, -2]) {
      const tank = new THREE.CylinderGeometry(2.4, 2.4, 12, 12);
      tank.rotateZ(Math.PI / 2);
      if (yaw) tank.rotateY(yaw);
      const tp = toWorld(84, tz);
      tank.translate(tp.x, 2.6, tp.z);
      add("white", tank);
      box(12.4, 0.45, 0.6, 84, 5.3, tz, "metalMid");
    }
    aabb(77, 91, -14, 2, "fuel");

    // Control tower at the ramp end, where it can see both the strip and the gates.
    const tower = toWorld(131, 28);
    for (const [r0, r1, h, y, k] of [
      [2.8, 3.7, 27, 13.5, "concrete"],
      [4.9, 4.3, 4.4, 29.2, "glassTower"],
      [5.5, 5.5, 0.7, 31.7, "metalDark"],
    ]) {
      const g = new THREE.CylinderGeometry(r0, r1, h, 12);
      g.translate(tower.x, y, tower.z);
      add(k, g);
    }
    aabb(127, 135, 24, 32, "airport");
    footprint(131, 28, 7, 7, 32, "modern");

    // windsock on the apron edge where the strip ends
    {
      const p = toWorld(70, -22);
      const pole = new THREE.CylinderGeometry(0.1, 0.14, 5, 6);
      pole.translate(p.x, 2.5, p.z);
      add("metalMid", pole);
      const sock = new THREE.ConeGeometry(1.05, 3.4, 8);
      sock.rotateZ(-Math.PI / 2);
      if (yaw) sock.rotateY(yaw);
      const sp = toWorld(72.4, -22);
      sock.translate(sp.x, 5, sp.z);
      add("yellow", sock);
    }

    // one PointLight per field, and no red beacon anywhere on an airfield: the
    // user asked for the balls gone, and a race flies over these aprons
    const lamp = new THREE.PointLight(0x9fdcff, 0, 88, 1.6);
    const lp = toWorld(-60, 30);
    lamp.position.set(lp.x, 11, lp.z);
    this.group.add(lamp);
    this.landmarkLights.push({ light: lamp, base: 24 });

    this._perimeterWall(cx, cz, yaw, FIELD_HL, FIELD_HD, add, lm.name);
    this._flushBatches(b);

    // Two departure airframes per field, working the timetable alternately. One
    // stands on the staging gate while the other is airborne, and it walks out the
    // moment its partner is off the deck — so after every lift-off there is a jet
    // driving to the take-off section instead of an empty hold and a runway that
    // looks like nobody owns it.
    const s = STAND_B.s;
    const hold = toWorld(HOLD_B.x, HOLD_B.z);
    const stageAt = toWorld(STAGE_B.x, STAGE_B.z);
    const field = {
      id: lm.id,
      name: lm.name,
      x: cx,
      z: cz,
      yaw,
      hw: swap ? FIELD_HD : FIELD_HL,
      hd: swap ? FIELD_HL : FIELD_HD,
      depPhase: (idx || 0) * PLANE_FIELD_NUDGE,
      landPhase: (idx || 0) * PLANE_FIELD_NUDGE + PLANE_LAND_PHASE,
      taxiSec: STAGE_LEGS.reduce((a, L) => a + L.sec, 0),
      holdShortSec: STAGE_LEGS[0].sec,
      // The partner's own climb-out: 9 s of roll, 22 of climb, and a second to
      // clear the threshold. The walk out is timed off this.
      outTail: 32,
      jets: [],
      pair: null,
      board: null,
    };
    this.flightFields.push(field);
    for (let i = 0; i < 2; i++) {
      const g = this._makeAirliner(s);
      g.rotation.order = "YXZ";
      g.position.set(stageAt.x, 0, stageAt.z);
      g.rotation.y = STAGE_B.yaw - yaw;
      this.group.add(g);
      field.jets.push({
        group: g,
        scale: s,
        kind: "out",
        field,
        stand: { x: stageAt.x, z: stageAt.z, yaw: STAGE_B.yaw - yaw, s },
        hold: { x: hold.x, z: hold.z, yaw: HOLD_B.yaw - yaw },
        // The walk from the stand to the line-up, in the field's own frame, with
        // the seconds each leg takes: down the lead-in to the taxiway, then across
        // onto the centreline facing the departure heading.
        legs: STAGE_LEGS.map((L) => {
          const p = toWorld(L.to[0], L.to[1]);
          return { x: p.x, z: p.z, yaw: L.yaw - yaw, sec: L.sec };
        }),
        run: { dx: cos, dz: sin },
        rollLen: ROLL_B,
        onStrip: false,
        offset: 0,
      });
    }
    for (const j of field.jets) this.planes.push(j);

    // The arrival jet. It lands the way the field's own paint says a jet has to:
    // east, the same heading the departures use, because a single 200 m strip is
    // flown in one direction and a jet that overflew its gate braking westbound
    // would have to turn round on an apron with no room for the turn. So it comes
    // in low from past the west threshold, touches down at -100 — east of the -118
    // hold, so a landing roll never runs over the jet waiting to leave — rolls out
    // to -37, turns north onto the taxiway and takes its own stand in the fifth
    // hole of the gate row.
    const ar = this._makeAirliner(s);
    ar.rotation.order = "YXZ";
    this.group.add(ar);
    const way = [
      [-400, RWY_B.z, 150, Math.PI / 2],
      [-100, RWY_B.z, 0, Math.PI / 2],
      [EXIT_B.x, RWY_B.z, 0, Math.PI / 2],
      [ARRIVE_B.x, TWY_B.z, 0, 0],
      [ARRIVE_B.x, ARRIVE_B.z, 0, 0],
    ].map(([lx, lz, y, lam]) => {
      const p = toWorld(lx, lz);
      return { x: p.x, z: p.z, y, yaw: lam - yaw };
    });
    const aStand = way[way.length - 1];
    const arrJet = {
      group: ar,
      scale: s,
      kind: "in",
      field,
      stand: { x: aStand.x, z: aStand.z, yaw: aStand.yaw, s },
      way,
      dur: [18, 9, 9, 12],
      runTotal: 48,
      onStrip: false,
      offset: 0,
    };
    this.planes.push(arrJet);
    field.pair = arrJet;

    // The field's own timetable, on the landside facade where the street can read
    // it: the next four of each half of the schedule, with the times the movements
    // actually run to.
    this._makeFlightBoard(field, toWorld(-12, TZ + TD / 2 + 0.9), yaw);
    // The facade screen faces the street, so a driver who clears the west gate and
    // rolls onto the apron only ever sees its back. A freestanding board just inside
    // the entrance, angled at the incoming car, prints the same live timetable where
    // the player actually arrives — sharing the facade's canvas so it costs no extra
    // repaint and never disagrees with it.
    this._makeApronFlightBoard(field, toWorld, yaw);

    // No colliders around any airframe: a parked jet used to carry a box far bigger
    // than itself, so the car bounced off thin air ten metres from the fuselage.
  }

  _buildBusTerminal() {
    const cx = -480,
      cz = -480;
    const b = new Map();
    const add = (k, g, c = true, r = true) => this._addBatch(b, k, g, c, r);
    const box = (w, h, d, x, y, z, k) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      add(k, g);
    };

    const apron = new THREE.PlaneGeometry(124, 124);
    apron.rotateX(-Math.PI / 2);
    apron.translate(cx, 0.06, cz);
    add("concrete", apron, false, true);
    // The three layover stands, marked off the gate lane they each nose onto.
    // These lines are where the traffic layer's berths are, to the metre: a bus
    // stood beside its own painted box is the kind of detail that makes an
    // apron look like a diagram rather than a place.
    for (let i = 0; i < 3; i++) {
      const g = new THREE.BoxGeometry(0.14, 0.02, 18);
      g.translate(cx - 34 + i * 24, 0.082, cz + 19);
      add("white", g, false, true);
    }

    box(96, 10, 26, cx, 5, cz - 44, "metalDark");
    box(98, 0.8, 28, cx, 10.4, cz - 44, "roof");
    const glass = new THREE.Mesh(
      new THREE.BoxGeometry(88, 7, 0.4),
      this.mats.displayGlass,
    );
    glass.position.set(cx, 4.4, cz - 30.7);
    this.group.add(glass);
    box(104, 0.55, 18, cx, 8.2, cz - 22, "roof");
    for (let i = 0; i < 6; i++) {
      box(0.7, 8.2, 0.7, cx - 45 + i * 18, 4.1, cz - 14, "metalMid");
    }
    this._makeSign(
      "APEX CENTRAL",
      "BUS TERMINAL · BAYS 1-12",
      "#ffb020",
      cx,
      11.8,
      cz - 30.4,
      0,
      44,
      6.9,
    );

    // The departures board on the hall face. It is not a painted picture: the
    // traffic layer pushes its live cadence into `setDepartureBoard` once a
    // second, so the countdowns on this panel are the ones the buses run to.
    this.departureBoard = (() => {
      // The painted board is 22 m wide and read from at least a few metres
      // away, so 1536×576 (1.5 px per logical unit) is still crisp at the hall
      // face, and it rasterises and uploads 2.25× lighter than the old
      // 2048×768 canvas. Its live columns use the smaller canvas below.
      const { canvas, ctx } = createCanvas(1536, 576);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      // This panel repaints every second (live countdowns). Regenerating a mip
      // chain on each of those uploads is a recurring stall, and the board is
      // read head-on at the hall face, so a single sharp base level is both
      // clearer up close and cheaper to push than a full mip pyramid.
      tex.generateMipmaps = false;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      const face = new THREE.Mesh(
        new THREE.PlaneGeometry(22, 8.25),
        new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }),
      );
      face.position.set(cx - 44, 4.4, cz - 30.15);
      this.group.add(face);
      const back = new THREE.Mesh(
        new THREE.BoxGeometry(23.4, 9.6, 0.6),
        this.mats.metalDark,
      );
      back.position.set(cx - 44, 4.4, cz - 30.5);
      back.castShadow = true;
      this.group.add(back);
      for (const s of [-1, 1]) {
        const leg = new THREE.Mesh(
          new THREE.BoxGeometry(0.4, 0.3, 3.4),
          this.mats.metalMid,
        );
        leg.position.set(cx - 44 + s * 10.4, 4.4, cz - 32.2);
        this.group.add(leg);
      }
      // Only the arrivals countdown and the two right-hand columns change every
      // second. They sit on their own small transparent canvas in front of the
      // painted board, so a one-second tick rasterises ~0.26 MP and uploads
      // ~1 MB instead of repainting and pushing the whole 1536×576 board.
      const live = { x: 660, y: 10, w: 346, h: 340 };
      live.u0 = live.x / 1024;
      live.u1 = (live.x + live.w) / 1024;
      live.v0 = 1 - (live.y + live.h) / 384;
      live.v1 = 1 - live.y / 384;
      const liveC = createCanvas(
        Math.round(live.w * 1.5),
        Math.round(live.h * 1.5),
      );
      const liveTex = new THREE.CanvasTexture(liveC.canvas);
      liveTex.colorSpace = THREE.SRGBColorSpace;
      liveTex.generateMipmaps = false;
      liveTex.minFilter = THREE.LinearFilter;
      liveTex.magFilter = THREE.LinearFilter;
      const liveFace = new THREE.Mesh(
        new THREE.PlaneGeometry(
          22 * (live.u1 - live.u0),
          8.25 * (live.v1 - live.v0),
        ),
        new THREE.MeshBasicMaterial({
          map: liveTex,
          transparent: true,
          depthWrite: false,
          toneMapped: false,
        }),
      );
      liveFace.position.set(
        cx - 44 + ((live.u0 + live.u1) / 2 - 0.5) * 22,
        4.4 + ((live.v0 + live.v1) / 2 - 0.5) * 8.25,
        cz - 30.15 + 0.02,
      );
      this.group.add(liveFace);
      return {
        canvas,
        ctx,
        tex: liveTex,
        baseTex: tex,
        baseKey: "",
        live,
        liveCanvas: liveC.canvas,
        liveCtx: liveC.ctx,
        key: "",
        x: cx - 44,
        z: cz - 30.15,
      };
    })();
    this._drawDepartureBoard(
      [
        { bay: 1, route: "42", dest: "NORTHGATE", due: 0, status: "BOARDING" },
        { bay: 2, route: "15", dest: "OLD TOWN", due: 900, status: "ON TIME" },
        {
          bay: 3,
          route: "87",
          dest: "COASTLINE",
          due: 1800,
          status: "ON TIME",
        },
        {
          bay: 1,
          route: "42",
          dest: "NORTHGATE",
          due: 2700,
          status: "ON TIME",
        },
      ],
      300,
    );

    // Parked buses, built by the same model the traffic fleet uses: window
    // pillars, glazed doors, mirrors, a route display, roof handler and real
    // tyres. They used to be a white box with one dark strip and four discs,
    // which made the terminal look like a different game from the street.
    const stands = [
      { def: BUS_DEF, paint: "#d9dde1", x: cx - 46, z: cz - 20 },
      { def: COACH_DEF, paint: "#2b3550", x: cx - 22, z: cz - 20 },
      { def: BUS_DEF, paint: "#1c6b57", x: cx + 2, z: cz - 20 },
      { def: COACH_DEF, paint: "#c2ccd6", x: cx + 26, z: cz - 20 },
      { def: BUS_DEF, paint: "#e2b23c", x: cx + 50, z: cz - 20 },
      // The layover row along the north fence. Every live leg of the timetable —
      // the gate lane at z -480, the three spurs and the turnaround row at z -441
      // — is south of here, so these four never stand in a bus's way and the
      // depot reads as full at the top of the hour rather than half empty.
      { def: COACH_DEF, paint: "#3a4a63", x: cx - 40, z: cz + 52 },
      { def: COACH_DEF, paint: "#8d959d", x: cx - 18, z: cz + 52 },
      { def: BUS_DEF, paint: "#b6412f", x: cx + 4, z: cz + 52 },
      { def: BUS_DEF, paint: "#f0f2f4", x: cx + 26, z: cz + 52 },
    ];
    for (const st of stands) {
      const m = buildBusModel(
        st.def,
        { paint: st.paint, finish: "metallic", rimStyle: "sport" },
        { static: true },
      );
      m.root.position.set(st.x, 0.07, st.z);
      m.root.rotation.y = Math.PI / 2;
      this.group.add(m.root);
    }

    // The terminal is a closed compound, like every other secured site: one
    // guarded gate on the west face onto the street, a check-in square either side
    // of it and a wall running solid on all four sides. The apron's own
    // circulation is laid out around that gate: the lane off it runs dead straight
    // westbound along z -480, the three stands sit north of it in their own spurs
    // at z -461, each turned into from a turnaround 22 m east of its place, and
    // every bus stands nose-out onto the lane so it can pull away under its own
    // power. See BUS_SERVICE in traffic.js.
    this._perimeterWall(cx, cz, 0, 62, 62, add, "APEX CENTRAL TERMINAL", {
      label: "AUTHORISED BUSES ONLY · NO ENTRY",
      service: true,
      // The west gate belongs to the fleet and never lifts for anybody else, so
      // the compound has its own way in for a car on the east face, onto the
      // street at x -400. Buses have no reason to cross it: every leg of the
      // timetable works the west apron, and the fleet's exemption is the tag of
      // the west leaves, not this one.
      carGate: {
        name: "APEX CENTRAL · CAR PARK",
        label: "TERMINAL CAR PARK · HOLD 2 S",
      },
    });

    this._flushBatches(b);

    const busLight = new THREE.PointLight(0xffd9a0, 0, 80, 1.7);
    busLight.position.set(cx, 8, cz - 22);
    this.group.add(busLight);
    this.landmarkLights.push({ light: busLight, base: 22 });

    this.colliders.push({
      minX: cx - 48,
      maxX: cx + 48,
      minZ: cz - 58,
      maxZ: cz - 30,
      tag: "bus-terminal",
    });
    // The canopy's columns stand in the forecourt between the hall and the gate
    // lane. They were modelled but never registered, so a vehicle could drive
    // through a row of eight-metre steel pillars without touching one.
    for (let i = 0; i < 6; i++) {
      const px = cx - 45 + i * 18;
      this.colliders.push({
        minX: px - 0.5,
        maxX: px + 0.5,
        minZ: cz - 14.5,
        maxZ: cz - 13.5,
        tag: "bus-terminal",
      });
    }
    for (const st of stands) {
      this.colliders.push({
        minX: st.x - 7,
        maxX: st.x + 7,
        minZ: st.z - 2,
        maxZ: st.z + 2,
        tag: "bus",
      });
    }
    this._mapFootprint(cx, cz - 44, 100, 30, 10, "metal");
  }

  // Called by the traffic layer once a second with the live dispatch queue.
  // The canvas is only repainted when a digit actually changes, so a board that
  // reads the same as last second costs nothing.
  setDepartureBoard(rows, nextIn) {
    const b = this.departureBoard;
    if (!b || !rows || !rows.length) return;
    if (!this._boardReadable(b.x, b.z)) return;
    const key = `${rows.map((r) => `${r.bay}${r.route}${r.dest}${r.status}${Math.round(r.due)}`).join(",")}|${Math.round(nextIn)}`;
    if (key === b.key) return;
    b.key = key;
    this._drawDepartureBoard(rows, nextIn);
    // The canvas paint and the texture upload are two separate costs; pushing
    // the upload into the next frame keeps a single frame from paying both.
    b.pendingUpload = true;
  }

  // Moves a board painted last frame onto the GPU now. Splitting this from the
  // repaint keeps one good frame between the canvas work and the transfer.
  _flushBoardUploads() {
    const b = this.departureBoard;
    if (b && b.pendingUpload) {
      b.pendingUpload = false;
      b.tex.needsUpdate = true;
    }
  }

  // The painted half of the departures board: frame, title, column labels,
  // stands, rows and the fixed columns. It only changes when a row's bay,
  // route or destination changes, so it is pushed to the GPU once.
  _drawDepartureBase(b, rows) {
    const key = rows.map((r) => `${r.bay}${r.route}${r.dest}`).join("|");
    if (key === b.baseKey) return;
    b.baseKey = key;
    const { ctx } = b;
    // 1024×384 logical on a 1536×576 canvas for crisp type at the hall face.
    ctx.setTransform(1.5, 0, 0, 1.5, 0, 0);
    ctx.fillStyle = "#07090b";
    ctx.fillRect(0, 0, 1024, 384);
    ctx.fillStyle = "#111820";
    ctx.fillRect(0, 0, 1024, 62);
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = "#ffb020";
    ctx.font = '700 34px Bahnschrift, "Segoe UI", sans-serif';
    ctx.fillText("APEX CENTRAL  ·  DEPARTURES", 24, 32);
    ctx.fillStyle = "#6d7c8a";
    ctx.font = '600 22px Bahnschrift, "Segoe UI", sans-serif';
    ctx.fillText("BAY", 24, 92);
    ctx.fillText("ROUTE", 120, 92);
    ctx.fillText("DESTINATION", 240, 92);
    ctx.textAlign = "right";
    ctx.fillText("DEPARTS", 800, 92);
    ctx.fillText("STATUS", 998, 92);
    ctx.fillStyle = "#1d262e";
    ctx.fillRect(20, 112, 984, 2);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const y = 152 + i * 58;
      if (i === 0) {
        ctx.fillStyle = "rgba(255,176,32,0.10)";
        ctx.fillRect(16, y - 26, 992, 52);
      }
      ctx.fillStyle = "#141c24";
      ctx.fillRect(20, y + 29, 984, 1);
      ctx.textAlign = "left";
      ctx.fillStyle = "#e8eef3";
      ctx.font = '700 38px Bahnschrift, "Segoe UI", sans-serif';
      ctx.fillText(String(r.bay), 24, y);
      ctx.fillStyle = "#7cd6ff";
      ctx.font = '700 34px Bahnschrift, "Segoe UI", sans-serif';
      ctx.fillText(r.route, 120, y);
      ctx.fillStyle = "#e8eef3";
      ctx.font = '600 30px Bahnschrift, "Segoe UI", sans-serif';
      ctx.fillText(r.dest, 240, y, 420);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    b.baseTex.needsUpdate = true;
  }

  // The live half: arrivals countdown, departure times and statuses. It draws
  // onto a small transparent canvas that sits in front of the base board, so a
  // one-second tick only rasterises and uploads this window.
  _drawDepartureLive(b, rows, nextIn) {
    const ctx = b.liveCtx;
    const live = b.live;
    const mmss = (s) => {
      const t = Math.max(0, Math.round(s));
      return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
    };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, b.liveCanvas.width, b.liveCanvas.height);
    // Draw in the board's own 1024×384 coordinates, offset onto the window.
    ctx.setTransform(1.5, 0, 0, 1.5, -live.x * 1.5, -live.y * 1.5);
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    ctx.fillStyle = "#7cd6ff";
    ctx.font = '600 28px Bahnschrift, "Segoe UI", sans-serif';
    ctx.fillText(`ARRIVALS IN ${mmss(nextIn)}`, 1000, 32);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const y = 152 + i * 58;
      ctx.fillStyle = i === 0 ? "#ffb020" : "#9fb0bd";
      ctx.font = '700 38px Bahnschrift, "Segoe UI", sans-serif';
      ctx.fillText(mmss(r.due), 800, y);
      ctx.font = '600 22px Bahnschrift, "Segoe UI", sans-serif';
      ctx.fillStyle = i === 0 ? "#ffb020" : "#5d6c79";
      ctx.fillText(r.status, 998, y);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  // Whether a timetable board at this spot is close enough to the driver to be
  // worth repainting. Until the first world update has reported a focus, let
  // the board paint as before.
  _boardReadable(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return true;
    const fx = this._focusX;
    const fz = this._focusZ;
    if (!Number.isFinite(fx) || !Number.isFinite(fz)) return true;
    const dx = x - fx;
    const dz = z - fz;
    return dx * dx + dz * dz <= BOARD_READ_RANGE * BOARD_READ_RANGE;
  }

  _drawDepartureBoard(rows, nextIn) {
    const b = this.departureBoard;
    if (!b) return;
    this._drawDepartureBase(b, rows);
    this._drawDepartureLive(b, rows, nextIn);
  }

  _buildMarket() {
    const cx = -160,
      cz = 480;
    const b = new Map();
    const add = (k, g, c = true, r = true) => this._addBatch(b, k, g, c, r);
    const box = (w, h, d, x, y, z, k) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      add(k, g);
    };

    const lot = new THREE.PlaneGeometry(124, 124);
    lot.rotateX(-Math.PI / 2);
    lot.translate(cx, 0.058, cz);
    add("asphalt", lot, false, true);

    box(104, 9, 56, cx, 4.5, cz - 22, "modern");
    box(106, 0.8, 58, cx, 9.4, cz - 22, "roof");
    for (let i = 0; i < 5; i++) {
      box(
        4 + (i % 2),
        1.2,
        3,
        cx - 40 + i * 20,
        10.4,
        cz - 38 + (i % 2) * 10,
        "metalMid",
      );
    }
    const glass = new THREE.Mesh(
      new THREE.BoxGeometry(96, 6.6, 0.4),
      this.mats.displayGlass,
    );
    glass.position.set(cx, 3.9, cz + 6.2);
    this.group.add(glass);
    box(100, 0.5, 5, cx, 6.9, cz + 9, "metalDark");
    this._makeSign(
      "APEX AUTO STYLE",
      "WHEELS · LIGHTS · BODY KITS",
      "#ffb020",
      cx,
      10.9,
      cz + 9.2,
      0,
      46,
      7.2,
    );
    // doors
    box(10, 4.4, 0.5, cx, 2.2, cz + 6.4, "metalDark");
    box(94, 0.18, 0.18, cx, 7.35, cz + 6.65, "neonAmber", false);
    // wheel display rack and tyre stacks on the forecourt
    box(7.2, 2.6, 0.7, cx - 32, 1.3, cz + 11, "metalDark");
    for (let i = 0; i < 4; i++) {
      const rim = new THREE.CylinderGeometry(0.55, 0.55, 0.2, 14);
      rim.rotateX(Math.PI / 2);
      rim.translate(cx - 34.4 + i * 1.6, 1.65, cz + 11.4);
      add("metalMid", rim, false, false);
    }
    for (let i = 0; i < 6; i++) {
      const tyre = new THREE.CylinderGeometry(0.42, 0.42, 0.32, 12);
      tyre.rotateX(Math.PI / 2);
      tyre.translate(
        cx + 26 + (i % 3) * 1.1,
        0.42 + Math.floor(i / 3) * 0.34,
        cz + 13,
      );
      add("furniture", tyre, true, false);
    }
    box(1.3, 2.2, 2.2, cx + 36, 1.1, cz + 12, "cabinet");
    // parking stalls
    for (let i = 0; i < 8; i++) {
      const g = new THREE.BoxGeometry(0.15, 0.02, 11);
      g.translate(cx - 52 + i * 14, 0.082, cz + 38);
      add("white", g, false, true);
    }
    this._flushBatches(b);

    const marketLight = new THREE.PointLight(0xffc27a, 0, 75, 1.7);
    marketLight.position.set(cx, 8, cz + 10);
    this.group.add(marketLight);
    this.landmarkLights.push({ light: marketLight, base: 22 });

    this.colliders.push({
      minX: cx - 52,
      maxX: cx + 52,
      minZ: cz - 50,
      maxZ: cz + 8,
      tag: "market",
    });
    this._mapFootprint(cx, cz - 22, 104, 56, 9, "modern");
  }

  _buildTowerInterior() {
    const cx = APEX_TOWER.x,
      cz = APEX_TOWER.z;
    const b = new Map();
    const add = (key, geo, cast = true, receive = true) =>
      this._addBatch(b, key, geo, cast, receive);
    const box = (w, h, d, x, y, z, key) => {
      add(key, new THREE.BoxGeometry(w, h, d).translate(x, y, z));
    };
    const strip = (w, d, x, z) =>
      add(
        "neonCyan",
        new THREE.BoxGeometry(w, 0.025, d).translate(x, 0.095, z),
        false,
        false,
      );

    const floor = new THREE.PlaneGeometry(62, 62);
    floor.rotateX(-Math.PI / 2);
    floor.translate(cx, 0.075, cz);
    add("towerFloor", floor, false, true);

    box(0.12, 10.4, 62, cx - 31.45, 5.2, cz, "metalDark");
    box(0.12, 10.4, 62, cx + 31.45, 5.2, cz, "metalDark");
    box(62, 10.4, 0.12, cx, 5.2, cz - 31.45, "metalDark");
    for (const x of [cx - 24, cx - 8, cx + 8, cx + 24]) {
      box(0.08, 9.8, 0.08, x, 5.1, cz - 31.34, "metalMid");
    }
    for (const z of [cz - 24, cz - 8, cz + 8, cz + 24]) {
      box(0.08, 9.8, 0.08, cx - 31.34, 5.1, z, "metalMid");
      box(0.08, 9.8, 0.08, cx + 31.34, 5.1, z, "metalMid");
    }
    for (const wall of createTowerWallColliders()) {
      if (
        wall.minZ !== APEX_TOWER.doorZ - APEX_TOWER.wallThickness ||
        wall.maxZ !== APEX_TOWER.doorZ
      )
        continue;
      const top = Math.min(wall.y1, 10);
      if (top <= wall.y0) continue;
      box(
        wall.maxX - wall.minX,
        top - wall.y0,
        0.08,
        (wall.minX + wall.maxX) / 2,
        wall.y0 + (top - wall.y0) / 2,
        APEX_TOWER.doorZ - APEX_TOWER.wallThickness - 0.06,
        "metalDark",
      );
    }

    strip(0.14, 12, 136, 24);
    strip(54, 0.14, cx, 18);
    strip(0.14, 44, cx, -4);
    for (const door of APEX_TOWER_DOORS.slice(1)) strip(0.14, 12, door.x, 24);
    for (const door of APEX_TOWER_DOORS) {
      add(
        "neonAmber",
        new THREE.BoxGeometry(9.4, 0.03, 0.12).translate(door.x, 0.1, 29.8),
        false,
        false,
      );
      const mat = new THREE.MeshBasicMaterial({
        map: signTexture(String(door.number), "VEHICLE BAY", "#25e0ff"),
        transparent: true,
        toneMapped: false,
        depthWrite: false,
      });
      const marker = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 0.66), mat);
      marker.rotation.x = -Math.PI / 2;
      marker.position.set(door.x, 0.105, 28.9);
      this.group.add(marker);
    }
    for (const z of [-26, -14, -2, 10, 22]) {
      add(
        "metalMid",
        new THREE.BoxGeometry(61.5, 0.018, 0.035).translate(cx, 0.088, z),
        false,
        false,
      );
    }

    for (const x of [136, 160, 184]) {
      for (const z of [-18, 0, 18]) {
        box(7.6, 0.18, 0.65, x, 12.85, z, "metalDark");
        add(
          "neonCyan",
          new THREE.BoxGeometry(6.9, 0.04, 0.2).translate(x, 12.74, z),
          false,
          false,
        );
      }
    }
    box(62, 0.35, 0.35, cx, 12.55, cz - 26, "metalDark");
    box(62, 0.35, 0.35, cx, 12.55, cz + 26, "metalDark");

    for (const item of APEX_TOWER_FURNITURE) {
      const w = item.maxX - item.minX;
      const d = item.maxZ - item.minZ;
      const x = (item.minX + item.maxX) / 2;
      const z = (item.minZ + item.maxZ) / 2;
      if (item.kind === "console") {
        box(w, 1.25, d, x, 0.625, z, "furniture");
        box(w + 0.25, 0.16, d + 0.25, x, 1.31, z, "metalMid");
        box(3.6, 1.02, 0.14, x, 1.82, item.maxZ + 0.08, "metalDark");
        add(
          "neonCyan",
          new THREE.BoxGeometry(3.15, 0.72, 0.025).translate(
            x,
            1.84,
            item.maxZ + 0.17,
          ),
          false,
          false,
        );
        box(0.7, 0.12, 0.3, x - 2.7, 1.43, item.maxZ - 0.3, "metalDark");
        box(0.7, 0.12, 0.3, x + 2.7, 1.43, item.maxZ - 0.3, "metalDark");
      } else if (item.kind === "desk") {
        box(w, 1.2, d, x, 0.6, z, "furniture");
        box(w + 0.3, 0.16, d + 0.3, x, 1.28, z, "metalMid");
        box(5.5, 0.65, 0.18, x, 1.55, item.minZ + 0.25, "metalDark");
        add(
          "neonCyan",
          new THREE.BoxGeometry(4.8, 0.08, 0.025).translate(
            x,
            1.58,
            item.minZ + 0.36,
          ),
          false,
          false,
        );
      } else if (item.kind === "bench") {
        box(w, 0.22, d, x, 0.55, z, "wood");
        box(w, 0.72, 0.18, x, 0.84, item.minZ + 0.1, "wood");
        for (const bx of [item.minX + 0.45, item.maxX - 0.45]) {
          box(0.16, 0.5, 0.16, bx, 0.25, z, "metalDark");
        }
      } else if (item.kind === "planter") {
        box(w, 0.9, d, x, 0.45, z, "planter");
        box(w + 0.18, 0.14, d + 0.18, x, 0.94, z, "metalMid");
        add(
          "patch",
          new THREE.BoxGeometry(w - 0.35, 0.05, d - 0.35).translate(x, 1.02, z),
          false,
          true,
        );
        add(
          "trunk",
          new THREE.CylinderGeometry(0.16, 0.22, 1.25, 7).translate(x, 1.62, z),
        );
        for (const [dx, dz, r] of [
          [-0.7, 0.1, 0.95],
          [0.65, 0.35, 0.85],
          [0, -0.65, 0.9],
        ]) {
          add(
            "leaf",
            new THREE.IcosahedronGeometry(r, 0).translate(
              x + dx,
              2.45 + r * 0.25,
              z + dz,
            ),
          );
        }
      }
    }
    this.colliders.push(...createTowerInteriorColliders());

    this._makeSign(
      "APEX TOWER",
      "ONLINE CHECK-IN · LEVEL 01",
      "#25e0ff",
      cx,
      8.2,
      cz - 31.25,
      0,
      32,
      4.8,
    );
    this._makeSign(
      "APEX",
      "NIGHTS · CITY NETWORK",
      "#ffb020",
      cx - 31.25,
      7.1,
      cz,
      Math.PI / 2,
      18,
      2.8,
    );
    this._makeSign(
      "RECEPTION",
      "ROOM SUPPORT · DRIVER SERVICES",
      "#25e0ff",
      cx,
      3.25,
      6.15,
      0,
      9,
      1.4,
    );
    for (const door of APEX_TOWER_DOORS) {
      this._makeSign(
        `DOOR 0${door.number}`,
        door.number === 1 ? "CHECK-IN" : "LOCKED BAY",
        "#25e0ff",
        door.x,
        7.6,
        30.82,
        0,
        4.6,
        1.25,
      );
    }
    this._flushBatches(b);
    this._parkedLight(0x9fe9ff, 34, 70, 1.6, cx, 10, cz);
  }

  _buildTower() {
    const cx = APEX_TOWER.x,
      cz = APEX_TOWER.z;
    const doorZ = APEX_TOWER.doorZ;
    const b = new Map();
    const add = (k, g, c = true, r = true) => this._addBatch(b, k, g, c, r);
    const box = (w, h, d, x, y, z, k) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      add(k, g);
    };

    const plaza = new THREE.PlaneGeometry(124, 124);
    plaza.rotateX(-Math.PI / 2);
    plaza.translate(cx, 0.058, cz);
    add("concrete", plaza, false, true);

    this.apexTower = createTowerDoorController();
    this.apexTowerDoors = [];
    // The visible base and the collision geometry share the same wall definition:
    // solid piers and headers, with four genuine ground-level openings instead of
    // the old one-piece 64 m cube.
    const walls = createTowerWallColliders();
    for (const wall of walls) {
      const w = wall.maxX - wall.minX;
      const h = wall.y1 - wall.y0;
      const d = wall.maxZ - wall.minZ;
      box(
        w,
        h,
        d,
        (wall.minX + wall.maxX) / 2,
        wall.y0 + h / 2,
        (wall.minZ + wall.maxZ) / 2,
        "modern",
      );
      this.colliders.push(wall);
    }
    box(66, 0.7, 66, cx, 14.4, cz, "roof");
    box(66, 0.5, 8, cx, 6.4, cz + 34, "metalDark");
    box(0.4, 6, 0.4, cx - 30, 3, cz + 37, "metalMid");
    box(0.4, 6, 0.4, cx + 30, 3, cz + 37, "metalMid");

    box(38, 120, 38, cx, 74, cz, "glass");
    box(30, 60, 30, cx, 164, cz, "glass");
    box(22, 50, 22, cx, 219, cz, "glass");
    box(14, 16, 14, cx, 252, cz, "glass");
    box(40, 0.6, 40, cx, 134.4, cz, "roof");
    box(32, 0.6, 32, cx, 194.4, cz, "roof");
    box(24, 0.6, 24, cx, 244.4, cz, "roof");
    box(16, 0.6, 16, cx, 260.4, cz, "roof");
    const spire = new THREE.CylinderGeometry(0.4, 1.2, 42, 8);
    spire.translate(cx, 281, cz);
    add("metalMid", spire);
    const beacon = new THREE.SphereGeometry(0.7, 6, 6);
    beacon.translate(cx, 302.5, cz);
    add("tailGlow", beacon, false, false);

    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        box(0.7, 208, 0.7, cx + sx * 19.2, 114, cz + sz * 19.2, "neonCyan");
      }
    }
    for (const [w, y] of [
      [30, 134],
      [22, 194],
      [14, 244],
    ]) {
      box(w, 0.5, 0.5, cx, y, cz + w / 2, "neonCyan");
      box(w, 0.5, 0.5, cx, y, cz - w / 2, "neonCyan");
    }

    this._buildTowerInterior();

    for (let i = 0; i < APEX_TOWER_DOORS.length; i++) {
      const definition = APEX_TOWER_DOORS[i];
      const state = this.apexTower.doors[i];
      this._buildTowerDoor(definition, state, doorZ);
      this._makeSign(
        String(definition.number),
        definition.number === 1 ? "LOBBY ENTRY" : "TOWER DOOR",
        "#25e0ff",
        definition.x,
        definition.height + 1.5,
        doorZ + 0.12,
        0,
        3.6,
        1.4,
      );
    }
    this._buildTowerDoorMechanisms();

    this._makeSign(
      "APEX TOWER",
      "OBSERVATION DECK · LEVEL 60",
      "#25e0ff",
      cx,
      10.4,
      cz + 32.6,
      0,
      46,
      7.2,
    );
    this._flushBatches(b);

    const towerLight = new THREE.PointLight(0x9fe9ff, 0, 95, 1.6);
    towerLight.position.set(cx, 16, cz + 26);
    this.group.add(towerLight);
    this.landmarkLights.push({ light: towerLight, base: 28 });

    this._mapFootprint(cx, cz, 64, 64, 14, "modern");
  }

  _buildTowerDoor(definition, state, doorZ) {
    const width = definition.width;
    const height = definition.height;
    const panelHeight = height - 0.4;
    const panelZ = -APEX_TOWER.panelDepth / 2 - 0.05;
    const root = new THREE.Group();
    root.position.set(definition.x, 0, doorZ);
    root.userData.dynamic = true;
    this.group.add(root);

    const panel = new THREE.Group();
    panel.position.y = state.openAmt * APEX_TOWER.panelTravel;
    panel.userData.dynamic = true;
    root.add(panel);

    const fixed = new Map();
    const moving = new Map();
    const addFixed = (key, geo, cast = true, receive = true) =>
      this._addBatch(fixed, key, geo, cast, receive);
    const addMoving = (key, geo, cast = true, receive = true) =>
      this._addBatch(moving, key, geo, cast, receive);
    const fixedBox = (w, h, d, x, y, z, key, ry = 0, cast = true) => {
      const geo = new THREE.BoxGeometry(w, h, d);
      if (ry) geo.rotateY(ry);
      geo.translate(x, y, z);
      addFixed(key, geo, cast, true);
    };
    const movingBox = (w, h, d, x, y, z, key, cast = true) => {
      const geo = new THREE.BoxGeometry(w, h, d);
      geo.translate(x, y, z);
      addMoving(key, geo, cast, true);
    };

    fixedBox(width + 0.8, 0.18, 1.05, 0, 0.09, 0.12, "metalDark");
    fixedBox(
      0.14,
      0.07,
      1.2,
      -width / 2 + 0.35,
      0.2,
      0.12,
      "metalMid",
      0,
      false,
    );
    fixedBox(
      0.14,
      0.07,
      1.2,
      width / 2 - 0.35,
      0.2,
      0.12,
      "metalMid",
      0,
      false,
    );
    fixedBox(
      APEX_TOWER_DOOR_FRAME.postWidth,
      height + 0.45,
      0.52,
      -width / 2 - APEX_TOWER_DOOR_FRAME.postOffset,
      (height + 0.45) / 2,
      0.02,
      "metalMid",
    );
    fixedBox(
      APEX_TOWER_DOOR_FRAME.postWidth,
      height + 0.45,
      0.52,
      width / 2 + APEX_TOWER_DOOR_FRAME.postOffset,
      (height + 0.45) / 2,
      0.02,
      "metalMid",
    );
    fixedBox(
      APEX_TOWER_DOOR_FRAME.railWidth,
      height + 0.2,
      0.12,
      -width / 2 - APEX_TOWER_DOOR_FRAME.railOffset,
      (height + 0.2) / 2,
      0.31,
      "metalDark",
      0,
      false,
    );
    fixedBox(
      APEX_TOWER_DOOR_FRAME.railWidth,
      height + 0.2,
      0.12,
      width / 2 + APEX_TOWER_DOOR_FRAME.railOffset,
      (height + 0.2) / 2,
      0.31,
      "metalDark",
      0,
      false,
    );
    fixedBox(width + 1.05, 0.72, 0.92, 0, height + 0.26, -0.14, "metalDark");
    fixedBox(width + 0.84, 0.16, 0.74, 0, height + 0.68, -0.12, "metalMid");
    fixedBox(
      0.72,
      0.94,
      0.96,
      -width / 2 + 0.12,
      height + 0.26,
      -0.14,
      "metalMid",
    );
    fixedBox(
      0.72,
      0.94,
      0.96,
      width / 2 - 0.12,
      height + 0.26,
      -0.14,
      "metalMid",
    );

    const chevronCount = 8;
    for (let i = 0; i < chevronCount; i++) {
      const x = -width / 2 + 0.9 + i * ((width - 1.8) / (chevronCount - 1));
      fixedBox(
        0.16,
        0.025,
        0.7,
        x - 0.13,
        0.205,
        0.77,
        "yellow",
        -Math.PI / 4,
        false,
      );
      fixedBox(
        0.16,
        0.025,
        0.7,
        x + 0.13,
        0.205,
        0.77,
        "yellow",
        Math.PI / 4,
        false,
      );
    }

    movingBox(
      width - 0.42,
      panelHeight,
      APEX_TOWER.panelDepth,
      0,
      panelHeight / 2 + 0.2,
      panelZ,
      "metalDark",
    );
    movingBox(
      0.24,
      panelHeight,
      0.4,
      -width / 2 + 0.22,
      panelHeight / 2 + 0.2,
      panelZ + 0.02,
      "metalMid",
    );
    movingBox(
      0.24,
      panelHeight,
      0.4,
      width / 2 - 0.22,
      panelHeight / 2 + 0.2,
      panelZ + 0.02,
      "metalMid",
    );
    movingBox(width - 0.35, 0.22, 0.4, 0, 0.31, panelZ + 0.02, "metalMid");
    movingBox(
      width - 0.35,
      0.22,
      0.4,
      0,
      panelHeight + 0.09,
      panelZ + 0.02,
      "metalMid",
    );

    for (let i = 0; i < 10; i++) {
      const y = 0.48 + i * 0.205;
      movingBox(
        width - 0.62,
        0.17,
        0.08,
        0,
        y,
        panelZ + 0.2,
        i % 2 ? "metalMid" : "metalDark",
        false,
      );
      movingBox(
        width - 0.58,
        0.025,
        0.04,
        0,
        y - 0.095,
        panelZ + 0.25,
        "railing",
        false,
      );
    }
    for (let i = 0; i < 5; i++) {
      const y = 4.28 + i * 0.3;
      movingBox(
        width - 0.62,
        0.25,
        0.08,
        0,
        y,
        panelZ + 0.2,
        i % 2 ? "metalMid" : "metalDark",
        false,
      );
      movingBox(
        width - 0.58,
        0.025,
        0.04,
        0,
        y - 0.14,
        panelZ + 0.25,
        "railing",
        false,
      );
    }

    const glassGeo = new THREE.BoxGeometry(width - 0.72, 1.52, 0.07);
    glassGeo.translate(0, 3.35, panelZ + 0.23);
    addMoving("towerGlass", glassGeo, false, false);
    for (let i = 1; i < 7; i++) {
      movingBox(
        0.026,
        1.48,
        0.035,
        -width / 2 + 0.4 + i * ((width - 0.8) / 7),
        3.35,
        panelZ + 0.28,
        "metalDark",
        false,
      );
    }
    for (let i = 1; i < 4; i++) {
      movingBox(
        width - 0.76,
        0.026,
        0.035,
        0,
        2.62 + i * 0.365,
        panelZ + 0.28,
        "metalDark",
        false,
      );
    }

    const boltGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.055, 6);
    boltGeo.rotateX(Math.PI / 2);
    for (const sx of [-1, 1]) {
      for (const y of [0.34, 2.42, 4.18, 5.86]) {
        const geo = boltGeo.clone();
        geo.translate(sx * (width / 2 - 0.22), y, panelZ + 0.25);
        addMoving("railing", geo, false, false);
      }
    }
    boltGeo.dispose();

    const wheelGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.18, 10);
    wheelGeo.rotateZ(Math.PI / 2);
    for (const sx of [-1, 1]) {
      const geo = wheelGeo.clone();
      geo.translate(sx * (width / 2 - 0.42), panelHeight + 0.02, panelZ - 0.03);
      addMoving("metalMid", geo, false, true);
    }
    wheelGeo.dispose();

    this._flushBatches(moving, { parent: panel });

    const strutAnchorY = height + 0.18;
    const sleeveGeo = new THREE.CylinderGeometry(0.11, 0.13, 1.8, 10);
    for (const sx of [-1, 1]) {
      const x = sx * (width / 2 + 0.34);
      const geo = sleeveGeo.clone();
      geo.translate(x, strutAnchorY - 0.9, -0.62);
      addFixed("metalDark", geo, true, true);
      fixedBox(0.34, 0.24, 0.34, x, strutAnchorY, -0.62, "metalMid");
    }
    sleeveGeo.dispose();

    for (const sx of [-1, 1]) {
      const housingGeo = new THREE.CylinderGeometry(0.17, 0.17, 0.14, 12);
      housingGeo.rotateX(Math.PI / 2);
      housingGeo.translate(sx * (width / 2 - 0.48), height + 0.27, 0.38);
      addFixed("metalDark", housingGeo, false, false);
    }
    this._flushBatches(fixed, { parent: root });

    const collider = createTowerDoorCollider(definition.number);
    const colliderActive = state.blocking;
    if (colliderActive) this.colliders.push(collider);
    this.apexTowerDoors.push({
      panel,
      strutAnchorY,
      statusColor: -1,
      collider,
      colliderActive,
    });
  }

  _buildTowerDoorMechanisms() {
    const doorCount = APEX_TOWER_DOORS.length;
    const rollers = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(
        0.34,
        0.34,
        APEX_TOWER.doorWidth - 0.72,
        14,
      ).rotateZ(Math.PI / 2),
      this.mats.metalMid,
      doorCount,
    );
    const rods = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.055, 0.055, 1, 8),
      this.mats.railing,
      doorCount * 2,
    );
    const lamps = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.095, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
      doorCount * 2,
    );
    rollers.castShadow = true;
    rollers.receiveShadow = true;
    rods.castShadow = true;
    for (const mesh of [rollers, rods, lamps]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.userData.dynamic = true;
      this.group.add(mesh);
    }
    this.apexTowerMechanisms = {
      rollers,
      rods,
      lamps,
      matrix: new THREE.Matrix4(),
      position: new THREE.Vector3(),
      scale: new THREE.Vector3(),
      rotation: new THREE.Euler(),
      quaternion: new THREE.Quaternion(),
      color: new THREE.Color(),
    };
    this._updateTowerDoors(0);
  }

  _buildMall() {
    const cx = 486,
      cz = 160;
    const b = new Map();
    const add = (k, g, c = true, r = true) => this._addBatch(b, k, g, c, r);
    const box = (w, h, d, x, y, z, k) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      add(k, g);
    };

    const plaza = new THREE.PlaneGeometry(124, 124);
    plaza.rotateX(-Math.PI / 2);
    plaza.translate(cx - 6, 0.058, cz);
    add("concrete", plaza, false, true);

    box(100, 13, 70, cx, 6.5, cz, "modern");
    box(102, 0.8, 72, cx, 13.3, cz, "roof");

    const vault = new THREE.CylinderGeometry(
      18,
      18,
      62,
      20,
      1,
      true,
      Math.PI,
      Math.PI,
    );
    vault.rotateX(Math.PI / 2);
    vault.translate(cx, 13, cz);
    add("glassTower", vault);
    for (let i = 0; i < 5; i++) {
      const rib = new THREE.TorusGeometry(18.2, 0.22, 5, 20, Math.PI);
      rib.translate(cx, 13, cz - 28 + i * 14);
      add("metalDark", rib, true, false);
    }
    for (let i = 0; i < 4; i++) {
      box(72, 3.4, 8, cx, 3.2, cz - 26 + i * 18, "concreteDark");
    }
    const entrance = new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 9, 26),
      this.mats.displayGlass,
    );
    entrance.position.set(cx - 50.2, 4.5, cz);
    this.group.add(entrance);
    box(10, 0.5, 28, cx - 56, 8.2, cz, "metalDark");
    this._makeSign(
      "APEX GALERIA",
      "SHOPPING · DINING · CINEMA",
      "#ff5d9e",
      cx - 50.4,
      11.6,
      cz,
      -Math.PI / 2,
      48,
      7.4,
    );
    for (const s of [-1, 1]) {
      const strip = new THREE.BoxGeometry(0.5, 0.5, 70);
      strip.translate(cx + s * 50.6, 13.7, cz);
      add("neonMagenta", strip, false, false);
    }
    this._flushBatches(b);

    const mallLight = new THREE.PointLight(0xffb0d8, 0, 85, 1.6);
    mallLight.position.set(cx - 46, 9, cz);
    this.group.add(mallLight);
    this.landmarkLights.push({ light: mallLight, base: 24 });

    this.colliders.push({
      minX: cx - 50,
      maxX: cx + 50,
      minZ: cz - 35,
      maxZ: cz + 35,
      tag: "mall",
    });
    this._mapFootprint(cx, cz, 100, 70, 13, "modern");
  }

  _buildSubwayStations() {
    const yawById = {
      "subway-central": 0,
      "subway-north": 0,
      "subway-coast": -Math.PI / 2,
    };
    for (const lm of LANDMARKS) {
      if (!lm.id.startsWith("subway")) continue;
      this._buildSubwayStation(
        lm.x,
        lm.z,
        lm.name,
        lm.sub,
        lm.color,
        yawById[lm.id] || 0,
      );
    }
  }

  _buildSubwayStation(cx, cz, name, sub, color, yaw = 0) {
    const b = new Map();
    const add = (k, g, c = true, r = true) => this._addBatch(b, k, g, c, r);
    const cos = Math.cos(yaw),
      sin = Math.sin(yaw);
    const toWorld = (x, z) => ({
      x: cx + x * cos - z * sin,
      z: cz + x * sin + z * cos,
    });
    const box = (w, h, d, x, y, z, k) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) g.rotateY(yaw);
      const p = toWorld(x, z);
      g.translate(p.x, y, p.z);
      add(k, g);
    };
    const aabb = (x0, x1, z0, z1, tag) => {
      const pts = [
        toWorld(x0, z0),
        toWorld(x1, z0),
        toWorld(x0, z1),
        toWorld(x1, z1),
      ];
      this.colliders.push({
        minX: Math.min(...pts.map((p) => p.x)),
        maxX: Math.max(...pts.map((p) => p.x)),
        minZ: Math.min(...pts.map((p) => p.z)),
        maxZ: Math.max(...pts.map((p) => p.z)),
        tag,
      });
    };

    const plaza = new THREE.PlaneGeometry(124, 124);
    plaza.rotateX(-Math.PI / 2);
    plaza.translate(cx, 0.058, cz);
    add("concrete", plaza, false, true);
    box(3.2, 0.02, 34, 0, 0.076, 26, "yellow");

    // stairwell descending below street level
    const hole = new THREE.PlaneGeometry(17, 10);
    hole.rotateX(-Math.PI / 2);
    hole.rotateY(yaw);
    const holePos = toWorld(0, -2.5);
    hole.translate(holePos.x, 0.079, holePos.z);
    add("concreteDark", hole, false, true);
    for (let i = 0; i < 7; i++) {
      const top = 0.98 - i * 0.13;
      box(
        16.2,
        top + 0.06,
        1.14,
        0,
        (top + 0.06) / 2,
        2.2 - i * 1.14,
        "concrete",
      );
    }
    for (const s of [-1, 1]) {
      box(1.2, 1.25, 13.6, s * 9.4, 0.63, -1.7, "concreteDark");
      box(0.1, 0.08, 13.6, s * 9.4, 1.32, -1.7, "metalMid");
    }
    box(20, 3, 0.9, 0, 1.5, -9.4, "metalDark");

    // canopy
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1])
        box(0.65, 5.6, 0.65, sx * 16, 2.8, sz * 11, "metalMid");
    }
    box(36, 0.55, 26, 0, 5.9, 0, "roof");
    for (let i = 0; i < 5; i++)
      box(0.4, 0.28, 26, -14 + i * 7, 5.6, 0, "metalDark");
    const skylight = new THREE.Mesh(
      new THREE.BoxGeometry(10, 0.12, 20),
      this.mats.displayGlass,
    );
    const skyPos = toWorld(0, 0);
    skylight.position.set(skyPos.x, 5.6, skyPos.z);
    skylight.rotation.y = yaw;
    this.group.add(skylight);
    box(36, 2.8, 0.6, 0, 5.0, 12.7, "metalDark");
    const signPos = toWorld(0, 13.05);
    this._makeSign(name, sub, color, signPos.x, 5.0, signPos.z, -yaw, 18, 2.8);

    // transit roundel pylon
    box(0.8, 8.4, 0.8, -20, 4.2, 12, "metalDark");
    const roundelMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(1.45),
      toneMapped: false,
    });
    const ringPos = toWorld(-20, 12.5);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.45, 0.3, 8, 26),
      roundelMat,
    );
    ring.position.set(ringPos.x, 8.6, ringPos.z);
    ring.rotation.y = yaw;
    this.group.add(ring);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(3, 0.58, 0.2), roundelMat);
    bar.position.set(ringPos.x, 8.6, ringPos.z);
    bar.rotation.y = yaw;
    this.group.add(bar);

    // vents and benches
    box(7, 1.1, 4.5, 21, 0.6, -13, "metalMid");
    box(7, 1.1, 4.5, -23, 0.6, -13, "metalMid");
    for (const s of [-1, 1]) {
      box(5.2, 0.18, 1.4, 22, 0.66, 2, "wood");
      box(0.3, 0.65, 1.2, 22 + s * 1.9, 0.33, 2, "metalDark");
    }

    this._flushBatches(b);

    const light = new THREE.PointLight(
      new THREE.Color(color).getHex(),
      0,
      58,
      1.8,
    );
    const lp = toWorld(0, 6);
    light.position.set(lp.x, 4.9, lp.z);
    this.group.add(light);
    this.landmarkLights.push({ light, base: 17 });

    aabb(-10, 10, -10, 2.9, "subway");
    aabb(-20.6, -19.4, 11.4, 12.6, "subway");
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1])
        aabb(
          sx * 16 - 0.5,
          sx * 16 + 0.5,
          sz * 11 - 0.5,
          sz * 11 + 0.5,
          "subway",
        );
    }

    const swap = Math.abs(sin) > 0.5;
    const fp = toWorld(0, 0);
    this.buildings.push({
      x: fp.x,
      z: fp.z,
      w: swap ? 26 : 36,
      d: swap ? 36 : 26,
      h: 6.5,
      style: "modern",
      poi: true,
    });
  }

  _buildProps() {
    const rnd = mulberry32(777);
    this.props = [];
    const add = (type, x, z, yaw = rnd() * Math.PI * 2) =>
      this.props.push({ type, x, z, yaw });

    // garage forecourt
    for (let i = 0; i < 5; i++) add("cone", -672 + i * 8, 414, 0);
    for (let i = 0; i < 4; i++) add("cone", -620 + i * 8, 452, 0);
    add("barrel", -600, 420, 0);
    add("bin", -586, 432, 0.6);
    add("crate", -590, 424, 0.3);

    // dealer forecourt
    for (let i = 0; i < 5; i++) add("cone", 598, -516 + i * 8, 0);
    add("board", 612, -514, 0.2);
    add("bin", 604, -538, 0);
    add("tire", 622, -520, 0.4);

    // sidewalk clutter around city blocks
    const clutter = [
      [-320, 160],
      [160, 320],
      [400, -160],
      [-560, -240],
      [240, -560],
      [-240, 640],
      [560, 400],
      [-400, -720],
      [720, -240],
      [-160, -320],
    ];
    for (const [bx, bz] of clutter) {
      const side = (rnd() * 4) | 0;
      const t = (rnd() - 0.5) * 70;
      const off = 61 + rnd() * 4;
      let x = bx;
      let z = bz;
      if (side === 0) {
        x = bx + off;
        z = bz + t;
      } else if (side === 1) {
        x = bx - off;
        z = bz + t;
      } else if (side === 2) {
        x = bx + t;
        z = bz + off;
      } else {
        x = bx + t;
        z = bz - off;
      }
      add(rnd() < 0.55 ? "bin" : "board", x, z);
      if (rnd() < 0.65)
        add("crate", x + (rnd() - 0.5) * 5, z + (rnd() - 0.5) * 5);
      if (rnd() < 0.4)
        add("tire", x + (rnd() - 0.5) * 6, z + (rnd() - 0.5) * 6);
    }

    // roadworks lane taper
    for (let i = 0; i < 8; i++) add("cone", -69.5, 46 + i * 10, 0);
    add("barrier", -69.5, 128, Math.PI / 2);
    add("barrier", -69.5, 140, Math.PI / 2);
    add("barrel", -69.5, 154, 0);
    add("barrel", -72.5, 154, 0);

    for (let i = 0; i < 8; i++) add("cone", 546 + i * 9, -311.5, 0);
    add("barrier", 520, -311.5, 0);
    add("barrier", 532, -311.5, 0);

    // dockside freight
    for (let i = 0; i < 5; i++)
      add("crate", 1002 + (rnd() - 0.5) * 6, -160 + i * 26, rnd());
    for (let i = 0; i < 4; i++) add("pallet", 1012, -140 + i * 30, rnd());
    for (let i = 0; i < 4; i++)
      add("barrel", 1088 + (rnd() - 0.5) * 4, -90 + i * 34);
    for (let i = 0; i < 3; i++) add("bin", 1008, 40 + i * 22);

    // park
    add("bin", 58, 168);
    add("bin", -58, 152);
    add("board", 40, 218, 0.7);

    // APEX CITY kerb: cones chock the check-in frontage, pallets and a crate wait
    // for the cargo ramp. All of it sits in the lane between the terminal and the
    // perimeter wall, so nothing lands inside an airframe.
    for (let i = 0; i < 4; i++) add("cone", 268 + i * 6, 860.5, 0);
    for (let i = 0; i < 3; i++) add("pallet", 296 + i * 7, 860.5, 0);
    add("barrel", 322, 860.5);
    add("crate", 288, 860.5, 0.4);

    // bus terminal plaza
    for (let i = 0; i < 4; i++) add("cone", -452 + i * 6, -430, 0);
    add("bin", -420, -446);
    add("board", -404, -452, 0.5);

    // supermarket + mall plazas
    add("crate", -170, 500, 0.2);
    add("crate", -164, 504, 0.8);
    add("bin", -150, 494);
    for (let i = 0; i < 4; i++) add("cone", 418, 196 + i * 7, 0);
    add("board", 424, 220, 0.4);
    add("bin", 430, 222);
  }

  _buildBackdrop() {
    const rnd = mulberry32(555);
    const mountains = [];
    const hills = [];
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2 + rnd() * 0.1;
      const r = 2100 + rnd() * 700;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const h = 220 + rnd() * 520;
      const cr = 500 + rnd() * 420;
      // keep the harbour basin clear: cone flanks must not reach the water
      if (x + cr > 1040) continue;
      if (this._coneHitsStreet(x, z, cr)) continue;
      const g = new THREE.ConeGeometry(cr, h, 6);
      // spin around its own axis first; rotating after translate orbits the cone
      g.rotateY(rnd() * Math.PI);
      g.translate(x, h / 2 - 40, z);
      mountains.push(g);
      // A backdrop cone is a wall, not a painting: its base is solid.
      this._mountainBlocker(x, z, cr);
    }
    const mMesh = new THREE.Mesh(
      mergeGeometries(mountains, false),
      this.mats.mountain,
    );
    this.group.add(mMesh);

    for (let i = 0; i < 30; i++) {
      const a = rnd() * Math.PI * 2;
      const r = 1250 + rnd() * 500;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const h = 20 + rnd() * 70;
      const cr = 90 + rnd() * 150;
      if (x + cr > 1040) continue;
      if (this._coneHitsStreet(x, z, cr)) continue;
      const g = new THREE.ConeGeometry(cr, h, 7);
      g.translate(x, h / 2 - 8, z);
      hills.push(g);
      this._mountainBlocker(x, z, cr);
    }
    const hMesh = new THREE.Mesh(mergeGeometries(hills, false), this.mats.hill);
    hMesh.receiveShadow = true;
    this.group.add(hMesh);
  }

  // Backdrop cones are scenery, not tunnels. The test has to cover the wall we
  // actually build — the cone's bounding box, not just its base circle — so a
  // hill can never grow across a lane the player drives on. Cones whose box
  // reaches a street, the ring or a bridge are left undrawn entirely: a
  // painting you can drive through is worse than no painting at all.
  _coneHitsStreet(x, z, cr) {
    const LIM = WORLD_BOUNDS - 4;
    const minX = Math.max(x - cr, -LIM),
      maxX = Math.min(x + cr, LIM);
    const minZ = Math.max(z - cr, -LIM),
      maxZ = Math.min(z + cr, LIM);
    if (minX >= maxX || minZ >= maxZ) return false;
    for (const r of this._streetRects()) {
      if (maxX > r.minX && minX < r.maxX && maxZ > r.minZ && minZ < r.maxZ)
        return true;
    }
    for (const br of this.bridges || []) {
      if (
        maxX > br.minX &&
        minX < br.maxX &&
        maxZ > br.z - br.halfZ &&
        minZ < br.z + br.halfZ
      )
        return true;
    }
    return false;
  }

  // Every lane the player is meant to drive on, as axis-aligned rectangles.
  _streetRects() {
    if (this._streetRectCache) return this._streetRectCache;
    const E = 1017;
    const HW = ROAD_WIDTH / 2 + 0.6;
    const rects = [];
    for (const c of [RING, -RING]) {
      rects.push({ minX: -E, maxX: E, minZ: c - 17, maxZ: c + 17 });
      rects.push({ minX: c - 17, maxX: c + 17, minZ: -E, maxZ: E });
    }
    for (const line of ROAD_LINES) {
      rects.push({ minX: line - HW, maxX: line + HW, minZ: -E, maxZ: E });
      rects.push({ minX: -E, maxX: E, minZ: line - HW, maxZ: line + HW });
    }
    this._streetRectCache = rects;
    return rects;
  }

  // Solid body for a backdrop cone. Only cones that clear every street reach
  // this, so the base can be walled whole: the fringe is a dead end, never a
  // shortcut. Clipped to the world clamp because nothing beyond it is reachable.
  _mountainBlocker(x, z, cr) {
    const LIM = WORLD_BOUNDS - 4;
    const minX = Math.max(x - cr, -LIM);
    const maxX = Math.min(x + cr, LIM);
    const minZ = Math.max(z - cr, -LIM);
    const maxZ = Math.min(z + cr, LIM);
    if (minX >= maxX || minZ >= maxZ) return;
    this.colliders.push({ minX, maxX, minZ, maxZ, tag: "mountain" });
  }

  _buildPark() {
    const cx = 0,
      cz = 160;
    const batches = new Map();
    const grass = slabGeometry(124, 124, cx, 0.055, cz, 1);
    this._addBatch(batches, "grass", grass, false, true);
    const path1 = new THREE.PlaneGeometry(10, 124);
    path1.rotateX(-Math.PI / 2);
    path1.translate(cx, 0.09, cz);
    this._addBatch(batches, "concrete", path1, false, true);
    const path2 = new THREE.PlaneGeometry(124, 10);
    path2.rotateX(-Math.PI / 2);
    path2.translate(cx, 0.09, cz);
    this._addBatch(batches, "concrete", path2, false, true);

    // fountain
    const basin = new THREE.CylinderGeometry(10, 10.6, 1.1, 28);
    basin.translate(cx, 0.55, cz);
    this._addBatch(batches, "concrete", basin, true, true);
    const water = new THREE.CylinderGeometry(9.2, 9.2, 0.06, 28);
    water.translate(cx, 1.02, cz);
    this._addBatch(batches, "water", water, false, false);
    const fountainCore = new THREE.CylinderGeometry(1.2, 1.8, 3.2, 12);
    fountainCore.translate(cx, 2.5, cz);
    this._addBatch(batches, "concrete", fountainCore, true, true);
    // benches
    for (const s of [-1, 1]) {
      for (const t of [-1, 1]) {
        const b = new THREE.BoxGeometry(5, 0.5, 1.4);
        b.translate(cx + s * 30, 1.0, cz + t * 14);
        this._addBatch(batches, "wood", b);
      }
    }
    this._flushBatches(batches);
    this.colliders.push({
      minX: cx - 11,
      maxX: cx + 11,
      minZ: cz - 11,
      maxZ: cz + 11,
      tag: "fountain",
    });
  }

  _buildParkingLot() {
    const cx = -480,
      cz = 480;
    const batches = new Map();
    const g = new THREE.PlaneGeometry(124, 124);
    g.rotateX(-Math.PI / 2);
    g.translate(cx, 0.055, cz);
    this._addBatch(batches, "asphalt", g, false, true);
    for (let i = 0; i < 7; i++) {
      for (const s of [-1, 1]) {
        const line = new THREE.BoxGeometry(0.15, 0.02, 16);
        line.translate(cx - 48 + i * 16, 0.08, cz + s * 46);
        this._addBatch(batches, "white", line, false, true);
      }
    }
    this._flushBatches(batches);
  }

  /**
   * A drive-through inspection bay. The front remains open so a car can enter,
   * while a real ground-to-header gate seals the tower mouth behind the bay.
   * Two side walls continue to the tower footprint, preventing the old shortcut
   * where a driver could simply pass beside the box and reach the course.
   */
  _parkourInspectionBay(
    x,
    z,
    half,
    depth = 14,
    entryEndZ = null,
    towerMinX = null,
    towerMaxX = null,
  ) {
    const group = new THREE.Group();
    const bayWidth = half * 2;
    const backZ = z + depth / 2;
    const frontZ = z - depth / 2;
    const beam = (w, h, d, px, py, pz, material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
      mesh.position.set(px, py, pz);
      group.add(mesh);
      return mesh;
    };
    for (const px of [x - half, x + half]) {
      beam(0.45, 4.2, 0.45, px, 2.1, frontZ, this.mats.metalDark);
      beam(0.45, 4.2, 0.45, px, 2.1, backZ, this.mats.metalDark);
      beam(0.16, 3.7, 0.16, px, 2.2, frontZ, this.mats.neonCyan);
      beam(0.16, 3.7, 0.16, px, 2.2, backZ, this.mats.neonCyan);
    }
    beam(bayWidth + 0.9, 0.45, 0.45, x, 4.2, frontZ, this.mats.neonAmber);
    beam(bayWidth + 0.9, 0.45, 0.45, x, 4.2, backZ, this.mats.neonAmber);
    const entryDoor = beam(
      bayWidth - 0.9,
      3.2,
      0.18,
      x,
      4.8,
      frontZ,
      this.mats.neonCyan,
    );
    const exitDoor = beam(
      bayWidth - 0.9,
      3.2,
      0.18,
      x,
      1.6,
      backZ,
      this.mats.neonAmber,
    );
    const floor = beam(bayWidth, 0.06, depth, x, 0.05, z, this.mats.concrete);
    floor.material = this.mats.concrete;

    // The barrier is intentionally behind the inspection position: the player
    // can drive into the box, but cannot reach the ramp until clearance opens it.
    const barrier = {
      minX: x - half + 0.38,
      maxX: x + half - 0.38,
      minZ: backZ - 0.28,
      maxZ: backZ + 0.28,
      y0: -0.5,
      y1: 4.2,
      tag: "parkour-inspection-door",
    };
    this.colliders.push(barrier);
    if (
      Number.isFinite(entryEndZ) &&
      Number.isFinite(towerMinX) &&
      Number.isFinite(towerMaxX) &&
      entryEndZ > backZ
    ) {
      // Permanent side walls funnel the only ground-level approach through the
      // inspection bay instead of allowing a driver to bypass it at either end.
      for (const [a, b] of [
        [towerMinX, x - half - 0.35],
        [x + half + 0.35, towerMaxX],
      ]) {
        // The Stunt bay is wider than the tower's own west side, so the pair
        // arrives reversed there. Sort it instead of silently dropping the
        // wall and leaving an open drive-around on the apron.
        const minX = Math.min(a, b);
        const maxX = Math.max(a, b);
        if (maxX - minX < 0.4) continue;
        this.colliders.push({
          minX,
          maxX,
          minZ: frontZ - 0.2,
          maxZ: entryEndZ,
          y0: -0.5,
          y1: 4.2,
          tag: "parkour-entry-wall",
        });
        beam(
          maxX - minX,
          1.2,
          Math.max(0.5, entryEndZ - frontZ),
          (minX + maxX) / 2,
          0.6,
          (frontZ + entryEndZ) / 2,
          this.mats.metalDark,
        );
        beam(
          maxX - minX,
          0.12,
          Math.max(0.5, entryEndZ - frontZ),
          (minX + maxX) / 2,
          1.28,
          (frontZ + entryEndZ) / 2,
          this.mats.neonCyan,
        );
      }
    }
    this.group.add(group);
    return [
      barrier,
      group,
      {
        courseId: null,
        minX: x - half + 0.8,
        maxX: x + half - 0.8,
        minZ: frontZ + 1.4,
        maxZ: backZ - 1.4,
        entryDoor,
        exitDoor,
        door: exitDoor,
        open: false,
        entryOpenAmt: 1,
        exitOpenAmt: 0,
        openAmt: 0,
        exitCollider: {
          minX: x - half + 0.8,
          maxX: x + half - 0.8,
          minZ: backZ - 0.16,
          maxZ: backZ + 0.16,
          y0: 0,
          y1: 3.2,
          tag: "parkour-door",
        },
        exitColliderActive: true,
      },
    ];
  }

  /**
   * APEX PARKOUR TOWER — a two-lap spiral ramp wrapped around a 40 m glass
   * tower. Eight sector gates lead to a rooftop finish deck.
   */
  _buildStuntPark() {
    const cx = -160,
      cz = 800;
    const CORE = 36,
      BAND = 16,
      FL = 36,
      RISE = 5,
      LAPS = 4;
    const ch = CORE / 2;
    const mid = ch + BAND / 2;
    const out = ch + BAND;
    const TOP = LAPS * 4 * RISE;
    // The parapet used to end one storey above the flight it guarded, so a car
    // that ran wide or crested a ramp a little hot crossed the top of the band
    // and finished the run inside the wall. A tower you can only leave by the
    // roof needs a fence that runs the whole height of it.
    const FENCE = TOP + 4;
    const b = new Map();
    const add = (k, g, c = true, r = true) => this._addBatch(b, k, g, c, r);
    const wall = (minX, maxX, minZ, maxZ, y0, y1) =>
      this.colliders.push({
        minX,
        maxX,
        minZ,
        maxZ,
        y0,
        y1,
        tag: "parkour",
      });

    // ── ground apron ───────────────────────────────────────
    const pad = new THREE.PlaneGeometry(124, 124);
    pad.rotateX(-Math.PI / 2);
    pad.translate(cx, 0.062, cz);
    add("asphalt", pad, false, true);
    for (let i = 0; i < 8; i++) {
      const dash = new THREE.BoxGeometry(2.2, 0.02, 0.9);
      dash.translate(cx - mid - 7.7 + i * 2.2, 0.085, cz - 52);
      add(i % 2 ? "white" : "concreteDark", dash, false, true);
    }
    for (let i = 0; i < 4; i++) {
      const chev = new THREE.BoxGeometry(6.6, 0.02, 0.8);
      chev.translate(cx - mid, 0.085, cz - 44 + i * 9);
      add("yellow", chev, false, true);
    }

    // ── tower core ─────────────────────────────────────────
    add(
      "metalDark",
      new THREE.BoxGeometry(CORE - 2, TOP, CORE - 2).translate(cx, TOP / 2, cz),
      true,
      false,
    );
    for (let i = 1; i < 8; i++) {
      add(
        "concreteDark",
        new THREE.BoxGeometry(CORE + 0.7, 0.4, CORE + 0.7).translate(
          cx,
          i * RISE,
          cz,
        ),
        false,
        false,
      );
    }
    add(
      "glassTower",
      new THREE.BoxGeometry(CORE, TOP, CORE).translate(cx, TOP / 2, cz),
      false,
      false,
    );
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        add(
          "neonCyan",
          new THREE.BoxGeometry(0.42, TOP, 0.42).translate(
            cx + sx * (ch - 0.1),
            TOP / 2,
            cz + sz * (ch - 0.1),
          ),
          false,
          false,
        );
      }
    }
    add(
      "neonAmber",
      new THREE.BoxGeometry(CORE + 1.4, 0.55, 1.1).translate(
        cx,
        TOP + 0.45,
        cz - ch,
      ),
      false,
      false,
    );
    add(
      "neonAmber",
      new THREE.BoxGeometry(CORE + 1.4, 0.55, 1.1).translate(
        cx,
        TOP + 0.45,
        cz + ch,
      ),
      false,
      false,
    );
    add(
      "neonAmber",
      new THREE.BoxGeometry(1.1, 0.55, CORE + 1.4).translate(
        cx - ch,
        TOP + 0.45,
        cz,
      ),
      false,
      false,
    );
    add(
      "neonAmber",
      new THREE.BoxGeometry(1.1, 0.55, CORE + 1.4).translate(
        cx + ch,
        TOP + 0.45,
        cz,
      ),
      false,
      false,
    );
    this.colliders.push({
      minX: cx - ch,
      maxX: cx + ch,
      minZ: cz - ch,
      maxZ: cz + ch,
      y0: -1,
      y1: TOP - 0.8,
      tag: "parkour-core",
    });

    // ── spiral flights ─────────────────────────────────────
    // Each lap turns clockwise: west (rises north) → north (east) →
    // east (south) → south (west). Outer side is local -X.
    const flights = [
      { x: cx - mid, z: cz, yaw: 0 },
      { x: cx, z: cz + mid, yaw: Math.PI / 2 },
      { x: cx + mid, z: cz, yaw: Math.PI },
      { x: cx, z: cz - mid, yaw: -Math.PI / 2 },
    ];
    const ang = Math.atan2(RISE, FL);
    const run = Math.hypot(FL, RISE);

    for (let lap = 0; lap < LAPS; lap++) {
      for (let i = 0; i < 4; i++) {
        const f = flights[i];
        const base = (lap * 4 + i) * RISE;
        const ya = base + RISE / 2;
        this.ramps.push({
          x: f.x,
          z: f.z,
          yaw: f.yaw,
          w: BAND,
          d: FL,
          h: RISE,
          base,
        });

        const slab = new THREE.BoxGeometry(BAND, 0.6, run);
        slab.rotateX(-ang);
        slab.rotateY(f.yaw);
        slab.translate(f.x, ya - 0.3, f.z);
        add("concrete", slab, false, true);

        const par = new THREE.BoxGeometry(0.5, 1.2, run);
        par.rotateX(-ang);
        par.translate(-(BAND / 2 - 0.25), 0, 0);
        par.rotateY(f.yaw);
        par.translate(f.x, ya + 0.6, f.z);
        add("metalDark", par, true, true);

        const lip = new THREE.BoxGeometry(0.62, 0.1, run);
        lip.rotateX(-ang);
        lip.translate(-(BAND / 2 - 0.25), 0, 0);
        lip.rotateY(f.yaw);
        lip.translate(f.x, ya + 1.2, f.z);
        add("neonCyan", lip, false, false);

        const y0 = base - 0.9;
        if (i === 0)
          wall(cx - out - 0.5, cx - out, cz - ch, cz + ch, y0, FENCE);
        else if (i === 1)
          wall(cx - ch, cx + ch, cz + out, cz + out + 0.5, y0, FENCE);
        else if (i === 2)
          wall(cx + out, cx + out + 0.5, cz - ch, cz + ch, y0, FENCE);
        else wall(cx - ch, cx + ch, cz - out - 0.5, cz - out, y0, FENCE);
      }
    }

    // ── corner landings ────────────────────────────────────
    const corners = [
      { x: cx - mid, z: cz + mid, sides: ["w", "n"] },
      { x: cx + mid, z: cz + mid, sides: ["e", "n"] },
      { x: cx + mid, z: cz - mid, sides: ["e", "s"] },
      { x: cx - mid, z: cz - mid, sides: ["w", "s"] },
    ];
    for (let lap = 0; lap < LAPS; lap++) {
      for (let i = 0; i < 4; i++) {
        const h = (lap * 4 + i + 1) * RISE;
        const c = corners[i];
        const deck = new THREE.BoxGeometry(BAND, 0.6, BAND);
        deck.translate(c.x, h - 0.3, c.z);
        add("concrete", deck, false, true);
        this.decks.push({
          minX: c.x - BAND / 2,
          maxX: c.x + BAND / 2,
          minZ: c.z - BAND / 2,
          maxZ: c.z + BAND / 2,
          y: h,
        });
        const y0 = h - 0.9;
        for (const side of c.sides) {
          const vertical = side === "w" || side === "e";
          const ox =
            side === "w"
              ? -BAND / 2 + 0.25
              : side === "e"
                ? BAND / 2 - 0.25
                : 0;
          const oz =
            side === "s"
              ? -BAND / 2 + 0.25
              : side === "n"
                ? BAND / 2 - 0.25
                : 0;
          const rail = new THREE.BoxGeometry(
            vertical ? 0.5 : BAND,
            1.2,
            vertical ? BAND : 0.5,
          );
          rail.translate(c.x + ox, h + 0.6, c.z + oz);
          add("metalDark", rail, true, true);
          const lip = new THREE.BoxGeometry(
            vertical ? 0.62 : BAND,
            0.1,
            vertical ? BAND : 0.62,
          );
          lip.translate(c.x + ox, h + 1.2, c.z + oz);
          add("neonCyan", lip, false, false);
          if (side === "w")
            wall(
              c.x - BAND / 2 - 0.5,
              c.x - BAND / 2,
              c.z - BAND / 2,
              c.z + BAND / 2,
              y0,
              FENCE,
            );
          else if (side === "e")
            wall(
              c.x + BAND / 2,
              c.x + BAND / 2 + 0.5,
              c.z - BAND / 2,
              c.z + BAND / 2,
              y0,
              FENCE,
            );
          else if (side === "n")
            wall(
              c.x - BAND / 2,
              c.x + BAND / 2,
              c.z + BAND / 2,
              c.z + BAND / 2 + 0.5,
              y0,
              FENCE,
            );
          else
            wall(
              c.x - BAND / 2,
              c.x + BAND / 2,
              c.z - BAND / 2 - 0.5,
              c.z - BAND / 2,
              y0,
              FENCE,
            );
        }
      }
    }

    // ── rooftop: tower roof + landing terrace ──────────────
    this.decks.push({
      minX: cx - ch,
      maxX: cx + ch,
      minZ: cz - ch,
      maxZ: cz + ch,
      y: TOP,
    });
    this.decks.push({
      minX: cx - out,
      maxX: cx - ch,
      minZ: cz - out,
      maxZ: cz - 6,
      y: TOP,
    });
    const roof = new THREE.PlaneGeometry(CORE, CORE);
    roof.rotateX(-Math.PI / 2);
    roof.translate(cx, TOP + 0.02, cz);
    add("concrete", roof, false, true);
    const terr = new THREE.PlaneGeometry(BAND, out - 6);
    terr.rotateX(-Math.PI / 2);
    terr.translate(cx - mid, TOP + 0.02, cz - (out + 6) / 2);
    add("concrete", terr, false, true);

    const roofWall = (minX, maxX, minZ, maxZ) => {
      const g = new THREE.BoxGeometry(
        Math.max(maxX - minX, 0.45),
        1.2,
        Math.max(maxZ - minZ, 0.45),
      );
      g.translate((minX + maxX) / 2, TOP + 0.6, (minZ + maxZ) / 2);
      add("metalDark", g, true, true);
      const lip = new THREE.BoxGeometry(
        Math.max(maxX - minX, 0.56),
        0.1,
        Math.max(maxZ - minZ, 0.56),
      );
      lip.translate((minX + maxX) / 2, TOP + 1.2, (minZ + maxZ) / 2);
      add("neonAmber", lip, false, false);
      wall(minX, maxX, minZ, maxZ, TOP - 0.6, TOP + 1.4);
    };
    roofWall(cx - out, cx - out + 0.5, cz - out, cz - 6);
    roofWall(cx - out, cx - ch, cz - 6, cz - 6 + 0.5);
    roofWall(cx - ch - 0.5, cx - ch, cz - 6, cz + ch);
    roofWall(cx + ch, cx + ch + 0.5, cz - ch, cz + ch);
    roofWall(cx - ch, cx + ch, cz + ch - 0.5, cz + ch);
    roofWall(cx - ch, cx + ch, cz - ch - 0.5, cz - ch);

    // ── checkpoints ────────────────────────────────────────
    // The gate arches are gone. Their posts were solid colliders standing in
    // the middle of the climbing line, so every corner check was also a wall and
    // the top of the tower looked blocked. The course now keeps only the invisible
    // points below, which drive progress and the map route.
    const gate = () => {};

    // One checkpoint per flight, at the middle of its rise: four switchbacks a
    // lap, four laps. Written out by hand this list only ever covered the two
    // laps the tower used to have, which left the top half unmarked.
    const gateSpecs = [];
    for (let lap = 0; lap < LAPS; lap++) {
      for (let i = 0; i < 4; i++) {
        const f = flights[i];
        gateSpecs.push([f.x, f.z, RISE * (lap * 4 + i + 0.5), f.yaw]);
      }
    }
    this.stuntGates = gateSpecs.map(([x, z, y, yaw]) => {
      gate(x, z, y, yaw);
      return { x, z, y };
    });
    this.stuntStart = { x: cx - mid, z: cz - 52, y: 0 };
    gate(this.stuntStart.x, this.stuntStart.z, 0, 0, 9);
    // The finish sits on the roof slab itself, at its centre. It used to be
    // twelve metres south of here, which is one metre past the roof edge and
    // directly behind the parapet: standing on top of the tower did not finish
    // the run, only hugging the rail did.
    gate(cx, cz, TOP, 0, 8);
    this.stuntGates.push({ x: cx, z: cz, y: TOP });
    [this.stuntBarrier, this.stuntBarrierMesh, this.stuntInspection] = this._parkourInspectionBay(
      cx - mid,
      cz - 52,
      11,
      14,
      cz - out,
      cx - out,
      cx + out,
    );
    this.stuntInspection.courseId = "stunt";

    // start / finish signage
    const sign = (text, sub, color, x, y, z, ry, w, h) => {
      const mat = new THREE.MeshBasicMaterial({
        map: signTexture(text, sub, color),
        transparent: true,
        toneMapped: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
      mesh.position.set(x, y, z);
      mesh.rotation.y = ry;
      this.group.add(mesh);
    };
    sign(
      "APEX PARKOUR",
      "CLIMB THE TOWER · FINISH ON THE ROOF",
      "#25e0ff",
      cx - mid,
      10.5,
      cz - 52,
      Math.PI,
      40,
      6.2,
    );
    sign(
      "FINISH",
      "ROOFTOP DECK",
      "#ffb020",
      cx,
      TOP + 6.2,
      cz - 12,
      -Math.PI / 2,
      22,
      3.4,
    );

    // flood lights at the base
    for (const s of [-1, 1]) {
      const post = new THREE.BoxGeometry(1.1, 10, 1.1);
      post.translate(cx + s * 46, 5, cz - 56);
      add("metalDark", post, true, true);
      this._parkedLight(0xffd9a3, 200, 150, 1.5, cx + s * 46, 17, cz - 30);
    }

    this._flushBatches(b);
    this.parkourTower = { x: cx, z: cz, h: TOP, half: out };
    this.buildings.push({
      x: cx,
      z: cz,
      w: out * 2,
      d: out * 2,
      h: TOP,
      style: "modern",
      poi: true,
    });
  }

  /**
   * SKYLINE TOWER JUMP — launch off a short tower, clear the gap onto a
   * wide podium, then spiral three laps to the summit of the tall tower.
   * The launch line is aligned with the first spiral flight so the landing
   * feeds straight into the climb.
   *
   * The launch tower sits ten metres north of where it was drawn first. That
   * left the access ramp starting at the kerb, so the entrance line, the
   * barrier and the gantry all stood inside the street the Midtown Mayhem
   * circuit races down (z 224..256) — a five-metre parkour wall in the middle
   * of a race. Moving the tower back opens a flat forecourt inside the apron
   * for the start line and keeps the ramp's climb angle unchanged.
   */
  _buildTowerJump() {
    const tx = 317.5,
      tz = 312; // launch tower
    const bx = 334,
      bz = 357; // summit tower core
    const S = 26,
      ROOF = 10,
      DECK = 10.5;
    const CORE = 22,
      BAND = 11,
      FL = 22,
      RISE = 4,
      LAPS = 3;
    const ch = CORE / 2;
    const mid = ch + BAND / 2;
    const out = ch + BAND;
    const TOP = DECK + LAPS * 4 * RISE;
    const b = new Map();
    const add = (k, g, c = true, r = true) => this._addBatch(b, k, g, c, r);
    const wall = (minX, maxX, minZ, maxZ, y0, y1) =>
      this.colliders.push({
        minX,
        maxX,
        minZ,
        maxZ,
        y0,
        y1,
        tag: "parkour",
      });
    const rail = (minX, maxX, minZ, maxZ, y) => {
      const g = new THREE.BoxGeometry(
        Math.max(maxX - minX, 0.4),
        1.2,
        Math.max(maxZ - minZ, 0.4),
      );
      g.translate((minX + maxX) / 2, y + 0.6, (minZ + maxZ) / 2);
      add("metalDark", g, true, true);
      const lip = new THREE.BoxGeometry(
        Math.max(maxX - minX, 0.5),
        0.1,
        Math.max(maxZ - minZ, 0.5),
      );
      lip.translate((minX + maxX) / 2, y + 1.25, (minZ + maxZ) / 2);
      add("neonAmber", lip, false, false);
    };
    const roofWall = (minX, maxX, minZ, maxZ, y) => {
      rail(minX, maxX, minZ, maxZ, y);
      wall(minX, maxX, minZ, maxZ, y - 0.6, y + 1.4);
    };

    // ── ground apron + approach line ───────────────────────
    // FOOT is where the access ramp leaves the ground; the 10 m of apron in
    // front of it is the forecourt the start line and the barrier stand in.
    const FOOT = tz - S / 2 - 31;
    const pad = new THREE.PlaneGeometry(124, 124);
    pad.rotateX(-Math.PI / 2);
    pad.translate(320, 0.062, 320);
    add("asphalt", pad, false, true);
    for (let i = 0; i < 4; i++) {
      const dash = new THREE.BoxGeometry(1.1, 0.02, 3.2);
      dash.translate(tx, 0.085, 258.5 + i * 2.2);
      add("white", dash, false, true);
    }

    // ── launch tower ───────────────────────────────────────
    add(
      "metalDark",
      new THREE.BoxGeometry(S - 3, ROOF, S - 3).translate(tx, ROOF / 2, tz),
      true,
      false,
    );
    add(
      "glassTower",
      new THREE.BoxGeometry(S, ROOF - 0.6, S).translate(
        tx,
        (ROOF - 0.6) / 2,
        tz,
      ),
      false,
      false,
    );
    for (const a of [-1, 1]) {
      for (const c of [-1, 1]) {
        add(
          "neonCyan",
          new THREE.BoxGeometry(0.35, ROOF, 0.35).translate(
            tx + a * (S / 2 - 0.12),
            ROOF / 2,
            tz + c * (S / 2 - 0.12),
          ),
          false,
          false,
        );
      }
    }
    add(
      "concrete",
      new THREE.BoxGeometry(S, 0.6, S).translate(tx, ROOF - 0.3, tz),
      false,
      true,
    );
    this.decks.push({
      minX: tx - S / 2,
      maxX: tx + S / 2,
      minZ: tz - S / 2,
      maxZ: tz + S / 2,
      y: ROOF,
    });
    this.colliders.push({
      minX: tx - S / 2,
      maxX: tx + S / 2,
      minZ: tz - S / 2,
      maxZ: tz + S / 2,
      y0: -1,
      y1: ROOF - 0.9,
      tag: "parkour",
    });
    // roof parapets, open at the access ramp (south) and launch lip (north)
    roofWall(tx - S / 2, 311, tz - S / 2 - 0.5, tz - S / 2, ROOF);
    roofWall(324, tx + S / 2, tz - S / 2 - 0.5, tz - S / 2, ROOF);
    roofWall(tx - S / 2, 310, tz + S / 2, tz + S / 2 + 0.5, ROOF);
    roofWall(325, tx + S / 2, tz + S / 2, tz + S / 2 + 0.5, ROOF);
    roofWall(tx - S / 2, tx - S / 2 + 0.5, tz - S / 2, tz + S / 2, ROOF);
    roofWall(tx + S / 2 - 0.5, tx + S / 2, tz - S / 2, tz + S / 2, ROOF);

    // ── access ramp (south face) ───────────────────────────
    const accAng = Math.atan2(ROOF, 31);
    const accRun = Math.hypot(31, ROOF);
    const accMid = FOOT + 31 / 2;
    this.ramps.push({
      x: tx,
      z: accMid,
      yaw: 0,
      w: 13,
      d: 31,
      h: ROOF,
      base: 0,
    });
    const accSlab = new THREE.BoxGeometry(13, 0.6, accRun);
    accSlab.rotateX(-accAng);
    accSlab.translate(tx, ROOF / 2 - 0.3, accMid);
    add("concrete", accSlab, false, true);
    for (const s of [-1, 1]) {
      const par = new THREE.BoxGeometry(0.45, 1.0, accRun);
      par.rotateX(-accAng);
      par.translate(s * 6.3, 0, 0);
      par.translate(tx, ROOF / 2 + 0.5, accMid);
      add("metalDark", par, true, true);
      const lip = new THREE.BoxGeometry(0.5, 0.1, accRun);
      lip.rotateX(-accAng);
      lip.translate(s * 6.3, 0, 0);
      lip.translate(tx, ROOF / 2 + 1.05, accMid);
      add("neonCyan", lip, false, false);
    }
    for (let i = 0; i < 4; i++) {
      const z0 = FOOT + i * 7.75;
      const z1 = z0 + 7.75;
      const h0 = ROOF * (i / 4),
        h1 = ROOF * ((i + 1) / 4);
      for (const s of [-1, 1]) {
        const x = tx + s * 6.3;
        wall(x - 0.35, x + 0.35, z0, z1, h0 - 0.5, h1 + 1.2);
      }
    }

    // ── launch ramp (roof lip) ─────────────────────────────
    const lipAng = Math.atan2(3.5, 13);
    const lipRun = Math.hypot(13, 3.5);
    const lipMid = tz + 13 / 2;
    this.ramps.push({
      x: tx,
      z: lipMid,
      yaw: 0,
      w: 15,
      d: 13,
      h: 3.5,
      base: ROOF,
    });
    const lipSlab = new THREE.BoxGeometry(15, 0.6, lipRun);
    lipSlab.rotateX(-lipAng);
    lipSlab.translate(tx, ROOF + 3.5 / 2 - 0.3, lipMid);
    add("concrete", lipSlab, false, true);
    for (const s of [-1, 1]) {
      const par = new THREE.BoxGeometry(0.45, 1.0, lipRun);
      par.rotateX(-lipAng);
      par.translate(s * 7.3, 0, 0);
      par.translate(tx, ROOF + 3.5 / 2 + 0.5, lipMid);
      add("metalDark", par, true, true);
      const lip = new THREE.BoxGeometry(0.5, 0.1, lipRun);
      lip.rotateX(-lipAng);
      lip.translate(s * 7.3, 0, 0);
      lip.translate(tx, ROOF + 3.5 / 2 + 1.05, lipMid);
      add("neonAmber", lip, false, false);
      const x = tx + s * 7.3;
      wall(x - 0.35, x + 0.35, tz, tz + S / 2, ROOF - 0.5, ROOF + 4.7);
    }

    // ── landing podium ─────────────────────────────────────
    add(
      "concreteDark",
      new THREE.BoxGeometry(62, DECK, 44).translate(326, DECK / 2, 357),
      true,
      true,
    );
    add(
      "glassTower",
      new THREE.BoxGeometry(62.2, DECK - 4.4, 44.2).translate(326, 5.2, 357),
      false,
      false,
    );
    const podiumTop = new THREE.PlaneGeometry(62, 44);
    podiumTop.rotateX(-Math.PI / 2);
    podiumTop.translate(326, DECK + 0.02, 357);
    add("concrete", podiumTop, false, true);
    add(
      "neonAmber",
      new THREE.BoxGeometry(62, 0.35, 0.35).translate(326, DECK - 0.35, 334.75),
      false,
      false,
    );
    add(
      "neonAmber",
      new THREE.BoxGeometry(0.35, 0.35, 44).translate(357, DECK - 0.35, 357),
      false,
      false,
    );
    this.colliders.push({
      minX: 295,
      maxX: 357,
      minZ: 335,
      maxZ: 379,
      y0: -1,
      y1: DECK - 0.9,
      tag: "parkour",
    });
    this.decks.push({ minX: 295, maxX: 357, minZ: 335, maxZ: 379, y: DECK });
    roofWall(295, 295.5, 335, 379, DECK);
    roofWall(295, 312, 378.5, 379, DECK);

    // ── summit tower core ──────────────────────────────────
    add(
      "metalDark",
      new THREE.BoxGeometry(CORE - 2, TOP - DECK, CORE - 2).translate(
        bx,
        (TOP + DECK) / 2,
        bz,
      ),
      true,
      false,
    );
    for (let i = 1; i <= LAPS * 4; i++) {
      add(
        "concreteDark",
        new THREE.BoxGeometry(CORE + 0.7, 0.4, CORE + 0.7).translate(
          bx,
          DECK + i * RISE,
          bz,
        ),
        false,
        false,
      );
    }
    add(
      "glassTower",
      new THREE.BoxGeometry(CORE, TOP - DECK, CORE).translate(
        bx,
        (TOP + DECK) / 2,
        bz,
      ),
      false,
      false,
    );
    for (const a of [-1, 1]) {
      for (const c of [-1, 1]) {
        add(
          "neonCyan",
          new THREE.BoxGeometry(0.42, TOP - DECK, 0.42).translate(
            bx + a * (ch - 0.1),
            (TOP + DECK) / 2,
            bz + c * (ch - 0.1),
          ),
          false,
          false,
        );
      }
      add(
        "neonAmber",
        new THREE.BoxGeometry(CORE + 1.4, 0.55, 1.1).translate(
          bx,
          TOP + 0.45,
          bz + a * ch,
        ),
        false,
        false,
      );
      add(
        "neonAmber",
        new THREE.BoxGeometry(1.1, 0.55, CORE + 1.4).translate(
          bx + a * ch,
          TOP + 0.45,
          bz,
        ),
        false,
        false,
      );
    }
    this.colliders.push({
      minX: bx - ch,
      maxX: bx + ch,
      minZ: bz - ch,
      maxZ: bz + ch,
      y0: -1,
      y1: TOP - 0.8,
      tag: "parkour-core",
    });

    // ── spiral flights (clockwise, same order as the parkour tower) ──
    // One helper drives both towers: `laps * 4` climbing flights around the
    // core with a landing deck at every corner, only the sizes differ.
    const spiral = (y0, coreHalf, band, fl, rise, laps) => {
      const m = coreHalf + band / 2;
      const o = coreHalf + band;
      const flights = [
        { x: bx - m, z: bz, yaw: 0 },
        { x: bx, z: bz + m, yaw: Math.PI / 2 },
        { x: bx + m, z: bz, yaw: Math.PI },
        { x: bx, z: bz - m, yaw: -Math.PI / 2 },
      ];
      const corners = [
        { x: bx - m, z: bz + m, sides: ["w", "n"] },
        { x: bx + m, z: bz + m, sides: ["e", "n"] },
        { x: bx + m, z: bz - m, sides: ["e", "s"] },
        { x: bx - m, z: bz - m, sides: ["w", "s"] },
      ];
      const ang = Math.atan2(rise, fl);
      const run = Math.hypot(fl, rise);
      // Containment runs from the first flight to the crown, not one storey at
      // a time: a band that stops above its own deck is a wall a fast car can
      // climb over and end up inside.
      const fence = y0 + laps * 4 * rise + 4;
      for (let lap = 0; lap < laps; lap++) {
        for (let i = 0; i < 4; i++) {
          const f = flights[i];
          const base = y0 + (lap * 4 + i) * rise;
          const ya = base + rise / 2;
          this.ramps.push({
            x: f.x,
            z: f.z,
            yaw: f.yaw,
            w: band,
            d: fl,
            h: rise,
            base,
          });
          const slab = new THREE.BoxGeometry(band, 0.6, run);
          slab.rotateX(-ang);
          slab.rotateY(f.yaw);
          slab.translate(f.x, ya - 0.3, f.z);
          add("concrete", slab, false, true);
          const par = new THREE.BoxGeometry(0.5, 1.2, run);
          par.rotateX(-ang);
          par.translate(-(band / 2 - 0.25), 0, 0);
          par.rotateY(f.yaw);
          par.translate(f.x, ya + 0.6, f.z);
          add("metalDark", par, true, true);
          const lip = new THREE.BoxGeometry(0.62, 0.1, run);
          lip.rotateX(-ang);
          lip.translate(-(band / 2 - 0.25), 0, 0);
          lip.rotateY(f.yaw);
          lip.translate(f.x, ya + 1.2, f.z);
          add("neonAmber", lip, false, false);
          const y0w = base - 0.9;
          if (i === 0)
            wall(
              bx - o - 0.5,
              bx - o,
              bz - coreHalf,
              bz + coreHalf,
              y0w,
              fence,
            );
          else if (i === 1)
            wall(
              bx - coreHalf,
              bx + coreHalf,
              bz + o,
              bz + o + 0.5,
              y0w,
              fence,
            );
          else if (i === 2)
            wall(
              bx + o,
              bx + o + 0.5,
              bz - coreHalf,
              bz + coreHalf,
              y0w,
              fence,
            );
          else
            wall(
              bx - coreHalf,
              bx + coreHalf,
              bz - o - 0.5,
              bz - o,
              y0w,
              fence,
            );
        }
      }
      for (let lap = 0; lap < laps; lap++) {
        for (let i = 0; i < 4; i++) {
          const h = y0 + (lap * 4 + i + 1) * rise;
          const c = corners[i];
          const deck = new THREE.BoxGeometry(band, 0.6, band);
          deck.translate(c.x, h - 0.3, c.z);
          add("concrete", deck, false, true);
          this.decks.push({
            minX: c.x - band / 2,
            maxX: c.x + band / 2,
            minZ: c.z - band / 2,
            maxZ: c.z + band / 2,
            y: h,
          });
          const y0c = h - 0.9,
            y1c = h + 1.3;
          for (const side of c.sides) {
            const vertical = side === "w" || side === "e";
            const ox =
              side === "w"
                ? -band / 2 + 0.25
                : side === "e"
                  ? band / 2 - 0.25
                  : 0;
            const oz =
              side === "s"
                ? -band / 2 + 0.25
                : side === "n"
                  ? band / 2 - 0.25
                  : 0;
            const rr = new THREE.BoxGeometry(
              vertical ? 0.5 : band,
              1.2,
              vertical ? band : 0.5,
            );
            rr.translate(c.x + ox, h + 0.6, c.z + oz);
            add("metalDark", rr, true, true);
            const cl = new THREE.BoxGeometry(
              vertical ? 0.62 : band,
              0.1,
              vertical ? band : 0.62,
            );
            cl.translate(c.x + ox, h + 1.2, c.z + oz);
            add("neonAmber", cl, false, false);
            if (side === "w")
              wall(
                c.x - band / 2 - 0.5,
                c.x - band / 2,
                c.z - band / 2,
                c.z + band / 2,
                y0c,
                y1c,
              );
            else if (side === "e")
              wall(
                c.x + band / 2,
                c.x + band / 2 + 0.5,
                c.z - band / 2,
                c.z + band / 2,
                y0c,
                y1c,
              );
            else if (side === "n")
              wall(
                c.x - band / 2,
                c.x + band / 2,
                c.z + band / 2,
                c.z + band / 2 + 0.5,
                y0c,
                y1c,
              );
            else
              wall(
                c.x - band / 2,
                c.x + band / 2,
                c.z - band / 2 - 0.5,
                c.z - band / 2,
                y0c,
                y1c,
              );
          }
        }
      }
    };
    spiral(DECK, ch, BAND, FL, RISE, LAPS);

    // ── summit: core roof + terrace over the finish corner ──
    this.decks.push({
      minX: bx - ch,
      maxX: bx + ch,
      minZ: bz - ch,
      maxZ: bz + ch,
      y: TOP,
    });
    this.decks.push({
      minX: bx - out,
      maxX: bx - ch,
      minZ: bz - out,
      maxZ: bz + ch,
      y: TOP,
    });
    const roofTop = new THREE.PlaneGeometry(CORE, CORE);
    roofTop.rotateX(-Math.PI / 2);
    roofTop.translate(bx, TOP + 0.02, bz);
    add("concrete", roofTop, false, true);
    const terr = new THREE.PlaneGeometry(BAND, out + ch);
    terr.rotateX(-Math.PI / 2);
    terr.translate(bx - mid, TOP + 0.02, bz - out + (out + ch) / 2);
    add("concrete", terr, false, true);
    roofWall(bx - out, bx - out + 0.5, bz - out + BAND, bz + ch, TOP);
    roofWall(bx - out, bx - ch, bz + ch - 0.5, bz + ch, TOP);
    // No rail along x = bx - ch here: the last flight of the lower spiral lands
    // on the terrace across exactly that edge, so a rail there walled the climb
    // off and the run died against it metres below the second tower. The ground
    // east of that edge is the flight itself, so there is no void to guard.
    roofWall(bx - ch, bx + ch, bz - ch - 0.5, bz - ch, TOP);
    roofWall(bx + ch, bx + ch + 0.5, bz - ch, bz + ch, TOP);
    roofWall(bx - ch, bx + ch, bz + ch - 0.5, bz + ch, TOP);

    // ── upper tower: the course continues up a second, taller core ──
    // Stacked on the summit roof instead of on new ground, so the landmark keeps
    // one footprint, the block around it stays clear, and the run simply carries
    // on past the first summit to a top that is nearly twice as high.
    // The band is as wide as the summit terrace it has to be entered from
    // (bx - out .. bx - ch). At 9 the first flight sat four metres east of the
    // terrace, so its outer parapet cut the terrace in half and the only way on
    // was a five-metre slot behind a rising ramp edge — the climb looked blocked.
    const CORE2 = 14,
      BAND2 = 15,
      FL2 = 14,
      RISE2 = 4,
      LAPS2 = 4;
    const ch2 = CORE2 / 2;
    const mid2 = ch2 + BAND2 / 2;
    const out2 = ch2 + BAND2;
    const TOP2 = TOP + LAPS2 * 4 * RISE2;
    add(
      "metalDark",
      new THREE.BoxGeometry(CORE2 - 1.6, TOP2 - TOP, CORE2 - 1.6).translate(
        bx,
        (TOP2 + TOP) / 2,
        bz,
      ),
      true,
      false,
    );
    add(
      "glassTower",
      new THREE.BoxGeometry(CORE2, TOP2 - TOP, CORE2).translate(
        bx,
        (TOP2 + TOP) / 2,
        bz,
      ),
      false,
      false,
    );
    for (let i = 1; i <= LAPS2 * 4; i++) {
      add(
        "concreteDark",
        new THREE.BoxGeometry(CORE2 + 0.6, 0.4, CORE2 + 0.6).translate(
          bx,
          TOP + i * RISE2,
          bz,
        ),
        false,
        false,
      );
    }
    for (const a of [-1, 1]) {
      for (const c of [-1, 1]) {
        add(
          "neonCyan",
          new THREE.BoxGeometry(0.36, TOP2 - TOP, 0.36).translate(
            bx + a * (ch2 - 0.1),
            (TOP2 + TOP) / 2,
            bz + c * (ch2 - 0.1),
          ),
          false,
          false,
        );
      }
      add(
        "neonAmber",
        new THREE.BoxGeometry(CORE2 + 1.2, 0.5, 1.0).translate(
          bx,
          TOP2 + 0.4,
          bz + a * ch2,
        ),
        false,
        false,
      );
      add(
        "neonAmber",
        new THREE.BoxGeometry(1.0, 0.5, CORE2 + 1.2).translate(
          bx + a * ch2,
          TOP2 + 0.4,
          bz,
        ),
        false,
        false,
      );
    }
    this.colliders.push({
      minX: bx - ch2,
      maxX: bx + ch2,
      minZ: bz - ch2,
      maxZ: bz + ch2,
      y0: TOP - 0.8,
      // Raised from TOP2 - 0.8 so the core still guards the final ramp's inner
      // edge all the way up to the trimmed crown (the crown deck is now open
      // over that ramp). At crown height the probe is y+0.6 > this, so the
      // finish centre stays drivable.
      y1: TOP2 - 0.3,
      tag: "parkour-core",
    });
    spiral(TOP, ch2, BAND2, FL2, RISE2, LAPS2);

    // crown: the whole upper footprint terraces out into one helipad slab, so
    // the last spiral corner drives onto a continuous floor. Walled on the core
    // alone — walls on the crown rim instead of the terrace made the top of the
    // building unreachable from the flight that ends there.
    // The crown slab is cut back so it no longer overhangs the final arriving
    // flight (x [bx-ch2, bx+ch2], z [bz-out2, bz-ch2], rising 118.5 -> 122.5).
    // Covering that ramp meant groundHeightAt saw the higher deck as soon as
    // refY + 0.95 reached TOP2 and popped the car up through the floor. The
    // spiral's top corner deck (x [bx-out2, bx-ch2], z [bz-out2, bz-ch2]) is
    // already at TOP2 and now joins the trimmed crown flush along z = bz-ch2.
    this.decks.push({
      minX: bx - out2,
      maxX: bx + out2,
      minZ: bz - ch2,
      maxZ: bz + out2,
      y: TOP2,
    });
    const crown = new THREE.PlaneGeometry(out2 * 2, out2 + ch2);
    crown.rotateX(-Math.PI / 2);
    crown.translate(bx, TOP2 + 0.02, bz + (out2 - ch2) / 2);
    add("concrete", crown, false, true);
    const hpad = new THREE.RingGeometry(5.1, 6.0, 48);
    hpad.rotateX(-Math.PI / 2);
    hpad.translate(bx, TOP2 + 0.05, bz);
    add("neonAmber", hpad, false, false);
    // rim rails follow the trimmed crown; the south rail guards its new edge
    // over the last flight and leaves the x [bx-out2, bx-ch2] arrival corner open
    roofWall(bx - out2, bx - out2 + 0.5, bz - ch2, bz + out2, TOP2);
    roofWall(bx + out2 - 0.5, bx + out2, bz - ch2, bz + out2, TOP2);
    roofWall(bx - out2, bx + out2, bz + out2 - 0.5, bz + out2, TOP2);
    roofWall(bx - ch2, bx + out2, bz - ch2 - 0.5, bz - ch2, TOP2);
    add(
      "metalDark",
      new THREE.CylinderGeometry(0.22, 0.42, 12, 6).translate(bx, TOP2 + 6, bz),
      true,
      true,
    );
    add(
      "neonAmber",
      new THREE.BoxGeometry(1.2, 1.2, 1.2).translate(bx, TOP2 + 12.4, bz),
      false,
      false,
    );

    // ── checkpoints (visual arches removed, see _buildStuntPark) ──
    const gate = () => {};
    const gateSpecs = [
      [tx, tz - 6, ROOF, 0, 8, ROOF],
      // no check in the 20 m gap: its posts stood in mid-air over the void
      [tx, 355, 12, 0, 5.2, 12],
      [bx - mid, bz + mid, DECK + RISE, Math.PI / 4, 4.8, DECK + RISE],
      [bx + mid, bz - mid, DECK + 3 * RISE, Math.PI / 4, 4.8, DECK + 3 * RISE],
      [bx + mid, bz + mid, DECK + 6 * RISE, Math.PI / 4, 4.8, DECK + 6 * RISE],
      [bx - mid, bz + mid, DECK + 9 * RISE, Math.PI / 4, 4.8, DECK + 9 * RISE],
      [bx - mid, bz - mid, TOP, Math.PI / 4, 4.8, TOP],
      // the run carries on up the second core: four corner checks and a finish
      // on the top deck of the upper spiral
      [bx - mid2, bz + mid2, TOP + RISE2, Math.PI / 4, 3.9, TOP + RISE2],
      [
        bx + mid2,
        bz - mid2,
        TOP + 7 * RISE2,
        Math.PI / 4,
        3.9,
        TOP + 7 * RISE2,
      ],
      [
        bx + mid2,
        bz + mid2,
        TOP + 10 * RISE2,
        Math.PI / 4,
        3.9,
        TOP + 10 * RISE2,
      ],
      [
        bx + mid2,
        bz + mid2,
        TOP + 14 * RISE2,
        Math.PI / 4,
        3.9,
        TOP + 14 * RISE2,
      ],
      // The finish is the middle of the helipad. It used to be the south-west
      // corner of the crown, twenty metres away, so a car parked on the crown
      // still read as short of the top and the last lap became a search for an
      // invisible point under the rim rail.
      [bx, bz, TOP2, Math.PI / 4, 3.9, TOP2],
    ];
    this.towerJumpGates = gateSpecs.map(([x, z, y, yaw, half, postBase]) => {
      gate(x, z, y, yaw, half, postBase);
      return { x, z, y };
    });
    // The start line stands in the forecourt with its nose at the foot of the
    // ramp, and the bar drops six metres behind it — both on the apron, so the
    // street the Midtown Mayhem circuit runs down stays open.
    this.towerJumpStart = { x: tx, z: FOOT - 2.5, y: 0 };
    gate(this.towerJumpStart.x, this.towerJumpStart.z, 0, 0, 9);
    // The jump course is entered from the public apron. A solid bar here can
    // pin a vehicle against the approach edge before the start prompt is
    // reachable, making the whole tower appear frozen/unusable. Keep the
    // visual marker, but let the player drive onto the start line and use the
    // normal distance-based Enter/F start flow.
    // Former placement `_parkourBarrier(tx, FOOT - 8.5, 9, { solid: false })`
    // is replaced by the drive-through bay at the actual start line.
    [this.jumpBarrier, this.jumpBarrierMesh, this.jumpInspection] = this._parkourInspectionBay(
      tx,
      FOOT - 2.5,
      9,
      14,
      tz - S / 2,
      tx - S / 2,
      tx + S / 2,
    );
    this.jumpInspection.courseId = "jump";

    // ── signage + flood lights ─────────────────────────────
    const sign = (text, sub, color, x, y, z, ry, w, h) => {
      const mat = new THREE.MeshBasicMaterial({
        map: signTexture(text, sub, color),
        transparent: true,
        toneMapped: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
      mesh.position.set(x, y, z);
      mesh.rotation.y = ry;
      this.group.add(mesh);
    };
    sign(
      "SKYLINE JUMP",
      "LAUNCH THE GAP · SEVEN SPIRAL LAPS TO THE CROWN",
      "#ffb020",
      tx,
      10.5,
      FOOT - 7,
      Math.PI,
      34,
      4.8,
    );
    sign(
      "UPPER SPIRAL",
      "CONTINUE THE TOWER · FOUR MORE LAPS",
      "#25e0ff",
      bx - out + BAND / 2,
      TOP + 5.4,
      bz - out - 0.4,
      0,
      20,
      3.2,
    );
    sign(
      "FINISH",
      "TOWER CROWN",
      "#ffb020",
      bx - out2 + BAND2 / 2,
      TOP2 + 6.2,
      bz - out2 + 0.4,
      Math.PI,
      18,
      3.2,
    );
    for (const s of [-1, 1]) {
      const post = new THREE.BoxGeometry(1.1, 10, 1.1);
      post.translate(tx + s * 21, 5, FOOT - 7);
      add("metalDark", post, true, true);
      this._parkedLight(0xffd9a3, 200, 150, 1.5, tx + s * 21, 17, FOOT - 3);
    }

    this._flushBatches(b);
    this.jumpTower = { x: bx, z: bz, h: TOP2, half: out };
    this.buildings.push({
      x: tx,
      z: tz,
      w: S,
      d: S,
      h: ROOF,
      style: "modern",
      poi: true,
    });
    this.buildings.push({
      x: 326,
      z: 357,
      w: 62,
      d: 44,
      h: TOP2,
      style: "modern",
      poi: true,
    });
  }

  _buildSigns() {
    // Freeway-style entrance signs on the ring
    const signTex = signTexture("APEX CITY", "EXIT 12", "#25e0ff");
    const mat = new THREE.MeshBasicMaterial({
      map: signTex,
      transparent: true,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    for (const [x, z, ry] of [
      [0, -1010, 0],
      [1010, 0, Math.PI / 2],
      [-1010, 0, -Math.PI / 2],
    ]) {
      const s = new THREE.Mesh(new THREE.PlaneGeometry(34, 5.3), mat);
      s.position.set(x, 8.5, z);
      s.rotation.y = ry;
      this.group.add(s);
      const post = new THREE.Mesh(
        new THREE.CylinderGeometry(0.2, 0.25, 8, 6),
        this.mats.metalDark,
      );
      post.position.set(x + 14, 4, z);
      this.group.add(post);
    }
  }

  _buildRoadDetail() {
    // Road wear + marking variety. All flat quads merged into spatial chunks
    // via the existing batch path; no colliders, shared paint materials.
    const rnd = mulberry32(9091);
    const b = new Map();
    const Y_WEAR = 0.02,
      Y_STOP = 0.028;
    const sig = SIGNAL_LINES;

    const quad = (key, w, d, x, z, y, ry = 0) => {
      const g = new THREE.PlaneGeometry(w, d);
      g.rotateX(-Math.PI / 2);
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      this._addBatch(b, key, g, false, true);
    };
    const arrow = (x, z, ang) => {
      const sh = new THREE.PlaneGeometry(0.5, 4.2);
      sh.rotateX(-Math.PI / 2);
      sh.translate(0, 0, -2.4);
      const hd = new THREE.ConeGeometry(1.05, 2.0, 3);
      hd.rotateX(Math.PI / 2);
      hd.translate(0, 0, 1.5);
      for (const g of [sh, hd]) {
        g.rotateY(ang);
        g.translate(x, Y_STOP, z);
        this._addBatch(b, "paintWhite", g, false, true);
      }
    };

    const manholes = [];
    const gullies = [];

    // 1) faded/patched asphalt + tar seams on every road segment, both axes
    for (const line of ROAD_LINES) {
      for (let k = 0; k < ROAD_LINES.length - 1; k++) {
        const a0 = ROAD_LINES[k],
          a1 = ROAD_LINES[k + 1];
        const seg = (a0 + a1) / 2;
        const half = (a1 - a0) / 2 - ROAD_WIDTH;
        if (half <= 6) continue;
        const n = 3 + Math.floor(rnd() * 3);
        for (let i = 0; i < n; i++) {
          const t = (rnd() - 0.5) * 2 * half;
          const off = (rnd() - 0.5) * 22;
          const pw = 5 + rnd() * 8,
            pd = 3 + rnd() * 6;
          const key = rnd() < 0.55 ? "wear" : "patch";
          quad(key, pw, pd, line + off, seg + t, Y_WEAR);
          quad(key, pd, pw, seg + t, line + off, Y_WEAR);
        }
        if (rnd() < 0.4)
          quad("patch", 0.5, 9, line + (rnd() - 0.5) * 18, seg, Y_WEAR + 0.001);
        if (rnd() < 0.4)
          quad("patch", 9, 0.5, seg, line + (rnd() - 0.5) * 18, Y_WEAR + 0.001);
        // occasional manhole cover mid-lane
        if (rnd() < 0.5) {
          const off = (rnd() < 0.5 ? -5.6 : 5.6) + (rnd() - 0.5) * 2;
          manholes.push({
            x: line + off,
            z: seg + (rnd() - 0.5) * half,
            y: 0.045,
            ry: 0,
            s: 0.85 + rnd() * 0.3,
          });
          manholes.push({
            x: seg + (rnd() - 0.5) * half,
            z: line + off,
            y: 0.045,
            ry: 0,
            s: 0.85 + rnd() * 0.3,
          });
        }
      }
    }

    // 2) signalised junctions: stop lines, approach arrows, kerb gullies
    for (const ix of sig) {
      for (const iz of sig) {
        quad("paintWhite", 25, 0.7, ix, iz - SIGNAL_STOP_LINE, Y_STOP);
        quad("paintWhite", 25, 0.7, ix, iz + SIGNAL_STOP_LINE, Y_STOP);
        quad("paintWhite", 0.7, 25, ix - SIGNAL_STOP_LINE, iz, Y_STOP);
        quad("paintWhite", 0.7, 25, ix + SIGNAL_STOP_LINE, iz, Y_STOP);
        if (rnd() < 0.7) arrow(ix + 6.4, iz - 33, 0);
        if (rnd() < 0.7) arrow(ix - 6.4, iz + 33, Math.PI);
        if (rnd() < 0.4) arrow(ix - 33, iz + 6.4, Math.PI / 2);
        if (rnd() < 0.4) arrow(ix + 33, iz - 6.4, -Math.PI / 2);
        // gully drains sit at the kerb low point beside the mouth of each arm
        for (const [gx, gz, ry] of [
          [ix + 13, iz - 15.2, 0],
          [ix - 13, iz + 15.2, 0],
          [ix - 15.2, iz + 13, Math.PI / 2],
          [ix + 15.2, iz - 13, Math.PI / 2],
        ]) {
          if (rnd() < 0.55) gullies.push({ x: gx, z: gz, y: 0.05, ry, s: 1 });
        }

        // 3) box-junction hatch on the central grid
        if (Math.abs(ix) <= 240 && Math.abs(iz) <= 240) {
          const s = 13;
          quad("paintYellow", s * 2, 0.4, ix, iz - s, Y_STOP);
          quad("paintYellow", s * 2, 0.4, ix, iz + s, Y_STOP);
          quad("paintYellow", 0.4, s * 2, ix - s, iz, Y_STOP);
          quad("paintYellow", 0.4, s * 2, ix + s, iz, Y_STOP);
          quad("paintYellow", s * 2.9, 0.35, ix, iz, Y_STOP, Math.PI / 4);
          quad("paintYellow", s * 2.9, 0.35, ix, iz, Y_STOP, -Math.PI / 4);
        }
      }
    }

    // 4) double-yellow edge lines on the core grid (both kerbs, both axes)
    for (const line of ROAD_LINES) {
      if (Math.abs(line) > 400) continue;
      for (let k = 0; k < ROAD_LINES.length - 1; k++) {
        const a0 = ROAD_LINES[k],
          a1 = ROAD_LINES[k + 1];
        const seg = (a0 + a1) / 2;
        const len = a1 - a0 - ROAD_WIDTH;
        if (len <= 8) continue;
        for (const s of [-1, 1]) {
          quad("paintYellow", 0.16, len, line + s * 14.9, seg, Y_STOP);
          quad("paintYellow", 0.16, len, line + s * 15.4, seg, Y_STOP);
          quad("paintYellow", len, 0.16, seg, line + s * 14.9, Y_STOP);
          quad("paintYellow", len, 0.16, seg, line + s * 15.4, Y_STOP);
        }
      }
    }

    this._flushBatches(b, { chunkSize: 260 });

    this._instance(
      manholes,
      new THREE.CylinderGeometry(0.72, 0.72, 0.05, 10),
      this.mats.manhole,
      false,
    );
    this._instance(
      gullies,
      new THREE.BoxGeometry(1.1, 0.06, 0.5),
      this.mats.gully,
      false,
    );
  }

  _buildRingMotorway() {
    // Crash barrier down the outside of the orbital motorway. It gives the ring
    // the hard, engineered edge of a real bypass and stops high-speed slides
    // from spilling into the planted verge.
    const b = new Map();
    const edge = RING + 16.6;
    const span = 1017;
    const rail = (w, d, x, z) => {
      for (const y of [0.62, 0.98]) {
        const g = new THREE.BoxGeometry(w, 0.16, d);
        g.translate(x, y, z);
        this._addBatch(b, "railing", g, false, false);
      }
    };
    rail(span * 2, 0.12, 0, edge);
    rail(span * 2, 0.12, 0, -edge);
    rail(0.12, span * 2, -edge, 0);

    // The east rail opens where the harbour cable bridges leave the ring: a
    // solid wall there would seal off every coastal route.
    const gapHalf = 17.5;
    const openings = COAST_BRIDGES.slice().sort((a, b2) => a - b2);
    const eastRuns = [];
    let runStart = -span;
    for (const gz of openings) {
      eastRuns.push([runStart, gz - gapHalf]);
      runStart = gz + gapHalf;
    }
    eastRuns.push([runStart, span]);
    for (const [z0, z1] of eastRuns) {
      if (z1 - z0 < 0.5) continue;
      rail(0.12, z1 - z0, edge, (z0 + z1) / 2);
      // colliders only on the outer faces, so the ring stays reachable from the city
      this.colliders.push({
        minX: edge - 0.5,
        maxX: edge + 0.5,
        minZ: z0,
        maxZ: z1,
        tag: "barrier",
      });
    }
    this.colliders.push(
      {
        minX: -span,
        maxX: span,
        minZ: edge - 0.5,
        maxZ: edge + 0.5,
        tag: "barrier",
      },
      {
        minX: -span,
        maxX: span,
        minZ: -edge - 0.5,
        maxZ: -edge + 0.5,
        tag: "barrier",
      },
      {
        minX: -edge - 0.5,
        maxX: -edge + 0.5,
        minZ: -span,
        maxZ: span,
        tag: "barrier",
      },
    );
    this._flushBatches(b, { chunkSize: 400 });

    const posts = [];
    const nearOpening = (z) =>
      openings.some((gz) => Math.abs(z - gz) < gapHalf + 1.5);
    for (let a = -1010; a <= 1010; a += 6) {
      posts.push({ x: a, y: 0.55, z: edge, ry: 0, s: 1 });
      posts.push({ x: a, y: 0.55, z: -edge, ry: 0, s: 1 });
      if (!nearOpening(a)) posts.push({ x: edge, y: 0.55, z: a, ry: 0, s: 1 });
      posts.push({ x: -edge, y: 0.55, z: a, ry: 0, s: 1 });
    }
    this._instance(
      posts,
      new THREE.BoxGeometry(0.14, 1.05, 0.14),
      this.mats.railing,
      false,
    );
  }

  _buildStreetFurniture() {
    // Instanced kerb furniture. Everything here is decorative and collider-free
    // by design: it lives on the pavement (offset >16 from a road centre-line,
    // i.e. outside the driving lane), so it can never become an invisible wall.
    const rnd = mulberry32(24601);
    const bollards = [],
      tactile = [],
      bins = [],
      hydrants = [],
      cabinets = [];
    const posts = [],
      shelters = [],
      carDark = [],
      carLight = [];
    const plates = { speed: [], noentry: [], giveway: [], dir: [] };

    // ── intersection corners ────────────────────────────────
    for (const ix of ROAD_LINES) {
      for (const iz of ROAD_LINES) {
        if (Math.abs(ix) > 720 || Math.abs(iz) > 720) continue;
        for (const qx of [-1, 1]) {
          for (const qz of [-1, 1]) {
            const cx = ix + qx * 18.5;
            const cz = iz + qz * 18.5;
            bollards.push({
              x: cx,
              y: 0.45,
              z: cz,
              ry: 0,
              s: 0.9 + rnd() * 0.2,
            });
            tactile.push({
              x: ix + qx * 17,
              y: 0.075,
              z: iz + qz * 17,
              ry: 0,
              s: 1,
            });
            const r = rnd();
            if (r < 0.28)
              bins.push({
                x: cx + qx * 2.5,
                y: 0.5,
                z: cz + qz * 2.5,
                ry: 0,
                s: 1,
              });
            else if (r < 0.4)
              hydrants.push({
                x: cx + qx * 3,
                y: 0.35,
                z: cz + qz * 3,
                ry: 0,
                s: 1,
              });
            else if (r < 0.5)
              cabinets.push({
                x: cx + qx * 4,
                y: 0.7,
                z: cz + qz * 4,
                ry: rnd() * 0.6,
                s: 1,
              });
            // one sign per busy corner, facing into the junction
            if (rnd() < 0.4) {
              const px = ix + qx * 19.5,
                pz = iz + qz * 19.5;
              posts.push({ x: px, y: 1.3, z: pz, ry: 0, s: 1 });
              const kind =
                rnd() < 0.4
                  ? "speed"
                  : rnd() < 0.55
                    ? "giveway"
                    : rnd() < 0.8
                      ? "noentry"
                      : "dir";
              plates[kind].push({
                x: px,
                y: 2.55,
                z: pz,
                ry: Math.atan2(-qx, -qz),
                s: 1,
              });
            }
          }
        }
      }
    }

    // ── mid-block bins / hydrants hugging the kerb ──────────
    for (const blk of this.blocks) {
      if (blk.kind !== "city") continue;
      const edge = Math.floor(rnd() * 4);
      const t = (rnd() - 0.5) * 88;
      let x = blk.x,
        z = blk.z;
      if (edge === 0) {
        x = blk.x + t;
        z = blk.z - 61;
      } else if (edge === 1) {
        x = blk.x + t;
        z = blk.z + 61;
      } else if (edge === 2) {
        x = blk.x - 61;
        z = blk.z + t;
      } else {
        x = blk.x + 61;
        z = blk.z + t;
      }
      if (rnd() < 0.55) bins.push({ x, y: 0.5, z, ry: 0, s: 1 });
      if (rnd() < 0.25)
        hydrants.push({
          x: x + (rnd() - 0.5) * 6,
          y: 0.35,
          z: z + (rnd() - 0.5) * 6,
          ry: 0,
          s: 1,
        });
      if (rnd() < 0.18) cabinets.push({ x, y: 0.7, z, ry: rnd() * 0.8, s: 1 });
      // bus shelter on ~1 in 12 corners
      if (rnd() < 0.08) {
        shelters.push({
          x: x + (rnd() < 0.5 ? -2 : 2),
          y: 0,
          z,
          ry: edge < 2 ? 0 : Math.PI / 2,
          s: 1,
        });
      }
    }

    // ── parked cars in the existing north-east parking lot ──
    const lotX = -480,
      lotZ = 480;
    const parkCar = (x, z, ry = 0) => {
      (rnd() < 0.5 ? carDark : carLight).push({ x, y: 0.55, z, ry, s: 1 });
      this.colliders.push({
        minX: x - 1.1,
        maxX: x + 1.1,
        minZ: z - 2.3,
        maxZ: z + 2.3,
        tag: "parked-car",
      });
    };
    for (let i = 0; i < 7; i++) {
      const sx = lotX - 48 + i * 16 + 8;
      for (const row of [-1, 1]) {
        // the north row cuts through the fuel forecourt: keep that stretch clear
        if (row < 0 && sx > -525 && sx < -435) continue;
        if (rnd() < (row > 0 ? 0.1 : 0.35)) continue;
        parkCar(sx, lotZ + row * 40, row > 0 ? Math.PI : 0);
      }
    }

    // accessory shop stalls and the side rows of the two new fuel blocks
    for (let i = 0; i < 6; i++) {
      if (rnd() < 0.15) continue;
      parkCar(-205 + i * 14, 518, rnd() < 0.5 ? 0 : Math.PI);
    }
    for (const [bx, bz] of [
      [320, 640],
      [-160, -320],
    ]) {
      for (let i = 0; i < 3; i++) {
        if (rnd() < 0.2) continue;
        parkCar(bx + 50, bz - 30 + i * 12, rnd() < 0.5 ? 0 : Math.PI);
      }
    }

    // ── instanced meshes (one draw call per kind) ───────────
    this._instance(
      bollards,
      new THREE.CylinderGeometry(0.11, 0.13, 0.9, 8),
      this.mats.furniture,
      false,
    );
    this._instance(
      tactile,
      new THREE.BoxGeometry(2.0, 0.04, 2.0),
      this.mats.tactile,
      false,
    );
    this._instance(
      bins,
      new THREE.CylinderGeometry(0.32, 0.28, 0.95, 10),
      this.mats.furnitureGreen,
      false,
    );
    this._instance(
      hydrants,
      new THREE.CylinderGeometry(0.16, 0.2, 0.7, 8),
      this.mats.hydrant,
      false,
    );
    this._instance(
      cabinets,
      new THREE.BoxGeometry(1.1, 1.4, 0.7),
      this.mats.cabinet,
      false,
    );
    this._instance(
      posts,
      new THREE.CylinderGeometry(0.06, 0.08, 2.6, 6),
      this.mats.furniture,
      false,
    );
    for (const kind of Object.keys(plates)) {
      this._instance(
        plates[kind],
        new THREE.PlaneGeometry(0.95, 0.95),
        this.signMats[kind],
        false,
      );
    }

    // shelter = roof + side walls + front posts + bench, merged, one material
    if (shelters.length) {
      const parts = [];
      const p = (w, h, d, x, y, z) => {
        const g = new THREE.BoxGeometry(w, h, d);
        g.translate(x, y, z);
        parts.push(g);
      };
      p(6, 0.18, 2.6, 0, 2.6, 0);
      p(0.14, 2.5, 2.6, -2.9, 1.3, 0);
      p(0.14, 2.5, 2.6, 2.9, 1.3, 0);
      p(6, 2.2, 0.12, 0, 1.4, -1.24);
      p(5.6, 0.12, 0.5, 0, 0.5, -0.7);
      this._instance(
        shelters,
        mergeGeometries(parts, false),
        this.mats.furniture,
        true,
      );
    }

    // parked-car silhouette (body + cabin) merged, two shared paint colours
    if (carDark.length || carLight.length) {
      const cp = [];
      const c = (w, h, d, x, y, z) => {
        const g = new THREE.BoxGeometry(w, h, d);
        g.translate(x, y, z);
        cp.push(g);
      };
      c(1.9, 0.8, 4.4, 0, 0, 0);
      c(1.7, 0.7, 2.2, 0, 0.7, -0.3);
      const carGeo = mergeGeometries(cp, false);
      this._instance(carDark, carGeo, this.mats.furniture, true);
      this._instance(carLight, carGeo, this.mats.white, true);
    }

    // ── construction cones + temporary barriers near industrial blocks.
    // These reuse the real knockabout prop system (valid types only) and are
    // parked on the kerb line, clear of the through-lane.
    const propRnd = mulberry32(5150);
    let clusters = 0;
    for (const blk of this.blocks) {
      if (blk.kind !== "city") continue;
      if (this._district(blk.x, blk.z) !== "industrial") continue;
      if (clusters >= 6) break;
      clusters++;
      const bx = blk.x + (propRnd() < 0.5 ? -1 : 1) * 60;
      const bz = blk.z + (propRnd() - 0.5) * 70;
      const horizontal = Math.abs(bx - blk.x) > Math.abs(bz - blk.z);
      for (let i = 0; i < 5; i++) {
        this.props.push({
          type: "cone",
          x: bx + (i % 2) * 3,
          z: bz + Math.floor(i / 2) * 4,
          yaw: 0,
        });
      }
      this.props.push({
        type: "barrier",
        x: bx + (horizontal ? 0 : 2),
        z: bz + (horizontal ? 3 : 0),
        yaw: horizontal ? 0 : Math.PI / 2,
      });
      this.props.push({ type: "barrel", x: bx - 3, z: bz + 5, yaw: 0 });
    }
  }

  _buildGreenery() {
    // Park trees + hedges + a loop walkway, plaza planters and roadside grass
    // verges. Merged via batches (paving/grass) and instanced (trees/shrubs);
    // all collider-free and clear of the carriageway.
    const rnd = mulberry32(31337);
    const batches = new Map();
    const trunkList = [],
      coneList = [],
      ballList = [],
      hedgeList = [];
    const planterList = [],
      shrubList = [],
      scatter = [];

    // ── park (block centre 0,160; grass spans x±62, z 98..222) ──
    const PX = 0,
      PZ = 160;
    // loop walkway ring around the fountain
    for (let a = 0; a < 18; a++) {
      const ang = (a / 18) * Math.PI * 2;
      const x = PX + Math.cos(ang) * 22;
      const z = PZ + Math.sin(ang) * 22;
      const g = new THREE.PlaneGeometry(8.2, 3.4);
      g.rotateX(-Math.PI / 2);
      g.rotateY(-ang);
      g.translate(x, 0.092, z);
      this._addBatch(batches, "paving", g, false, true);
    }

    for (let i = 0; i < 36; i++) {
      const x = (rnd() - 0.5) * 112;
      const z = PZ + (rnd() - 0.5) * 112;
      if (Math.abs(x) < 10 || Math.abs(z - PZ) < 10) continue; // keep the crosses clear
      if (Math.hypot(x - PX, z - PZ) < 27) continue; // keep the loop clear
      const s = 0.8 + rnd() * 0.7;
      trunkList.push({ x: PX + x, y: 0.06, z, ry: rnd() * Math.PI * 2, s });
      (rnd() < 0.5 ? coneList : ballList).push({
        x: PX + x,
        y: 0.06,
        z,
        ry: rnd() * Math.PI * 2,
        s,
      });
    }

    // hedge rows edging the main walkways + a low ring at the fountain
    for (const sx of [-7.6, 7.6]) {
      for (let z = PZ - 52; z <= PZ + 52; z += 6) {
        hedgeList.push({ x: PX + sx, y: 0.06, z, ry: Math.PI / 2, s: 1 });
      }
    }
    for (let a = 0; a < 12; a++) {
      const ang = (a / 12) * Math.PI * 2;
      hedgeList.push({
        x: PX + Math.cos(ang) * 13.5,
        y: 0.06,
        z: PZ + Math.sin(ang) * 13.5,
        ry: -ang,
        s: 1,
      });
    }

    // ground-scatter colour noise on the park lawn
    for (let i = 0; i < 120; i++) {
      scatter.push({
        x: PX + (rnd() - 0.5) * 118,
        y: 0.075,
        z: PZ + (rnd() - 0.5) * 118,
        ry: rnd() * Math.PI,
        s: 0.6 + rnd() * 0.9,
      });
    }

    // ── boulevard tree lines ────────────────────────────────
    const inBuilding = (x, z) =>
      this.buildings.some(
        (bl) =>
          Math.abs(x - bl.x) < bl.w / 2 + 1.2 &&
          Math.abs(z - bl.z) < bl.d / 2 + 1.2,
      );
    for (const s of AVENUE_SEGS) {
      const dx = s.x1 - s.x0,
        dz = s.z1 - s.z0;
      const len = Math.hypot(dx, dz);
      if (len < 1) continue;
      const ang = Math.atan2(dx, dz);
      const sin = Math.sin(ang),
        cos = Math.cos(ang);
      const cx = (s.x0 + s.x1) / 2,
        cz = (s.z0 + s.z1) / 2;
      for (let t = -len / 2 + 12; t < len / 2 - 10; t += 27) {
        for (const off of [s.half + 6.5, -(s.half + 6.5)]) {
          const x = cx + sin * t + cos * off;
          const z = cz + cos * t - sin * off;
          if (Math.abs(x) > 1005 || Math.abs(z) > 1005) continue;
          if (
            ROAD_LINES.some((l) => Math.abs(x - l) < 22 || Math.abs(z - l) < 22)
          )
            continue;
          if (avenueClearance(x, z) < 3.2) continue;
          if (inBuilding(x, z)) continue;
          // No trees on airside land. The north-west boulevard runs within thirty
          // metres of APEX NORTH, so its tree line used to plant a copse inside the
          // perimeter fence, between the apron and the strip.
          if (inAirfieldSite(x, z)) continue;
          const sc = 0.72 + rnd() * 0.5;
          trunkList.push({ x, y: 0.06, z, ry: rnd() * Math.PI * 2, s: sc });
          (rnd() < 0.5 ? coneList : ballList).push({
            x,
            y: 0.06,
            z,
            ry: rnd() * Math.PI * 2,
            s: sc,
          });
        }
      }
    }

    // ── parkland blocks: denser woods toward the north-west ──
    for (const blk of this.blocks) {
      if (blk.kind !== "green") continue;
      const woods = blk.x <= -480 && blk.z <= -480;
      const count = woods ? 30 : 18;
      for (let i = 0; i < count; i++) {
        const x = blk.x + (rnd() - 0.5) * 108;
        const z = blk.z + (rnd() - 0.5) * 108;
        if (Math.abs(x - blk.x) < 5.5 || Math.abs(z - blk.z) < 5.5) continue;
        if (Math.hypot(x - blk.x, z - blk.z) < 19) continue;
        const sc = 0.7 + rnd() * 0.65;
        trunkList.push({ x, y: 0.06, z, ry: rnd() * Math.PI * 2, s: sc });
        (rnd() < 0.55 ? coneList : ballList).push({
          x,
          y: 0.06,
          z,
          ry: rnd() * Math.PI * 2,
          s: sc,
        });
      }
      for (let i = 0; i < 30; i++) {
        scatter.push({
          x: blk.x + (rnd() - 0.5) * 116,
          y: 0.075,
          z: blk.z + (rnd() - 0.5) * 116,
          ry: rnd() * Math.PI,
          s: 0.6 + rnd() * 0.9,
        });
      }
    }

    // ── plaza planters + shrubs around the tower plaza ──
    for (const [ox, oz] of [
      [-40, -40],
      [-40, 40],
      [40, -40],
      [40, 40],
      [-40, 0],
      [40, 0],
    ]) {
      const x = 160 + ox,
        z = 0 + oz;
      planterList.push({ x, y: 0.4, z, ry: 0, s: 1 });
      shrubList.push({
        x,
        y: 0.8,
        z,
        ry: rnd() * Math.PI,
        s: 0.7 + rnd() * 0.4,
      });
    }

    // ── planted belt along the outer motorway verge ──────────
    for (let a = -950; a <= 950; a += 54) {
      for (const s of [-1, 1]) {
        for (const [x, z] of [
          [a, s * (RING + 43)],
          [s * (RING + 43), a],
        ]) {
          const sc = 0.85 + rnd() * 0.6;
          trunkList.push({ x, y: 0.05, z, ry: rnd() * Math.PI * 2, s: sc });
          (rnd() < 0.5 ? coneList : ballList).push({
            x,
            y: 0.05,
            z,
            ry: rnd() * Math.PI * 2,
            s: sc,
          });
        }
      }
    }

    this._flushBatches(batches, { chunkSize: 220 });

    // A tree is a body, not a lollipop. Each archetype is one merged geometry
    // instanced once per tree, so the whole wood still costs four draw calls:
    // a tapered trunk, four splayed limbs, the crown, and a darker under-crown
    // that gives the foliage depth instead of reading as a flat green ball.
    const trunkGeo = (() => {
      const g = new THREE.CylinderGeometry(0.28, 0.55, 3.4, 6);
      g.translate(0, 1.7, 0);
      return g;
    })();
    const limbGeo = (() => {
      const parts = [];
      for (let i = 0; i < 4; i++) {
        const g = new THREE.CylinderGeometry(0.08, 0.19, 2.7, 5);
        g.translate(0, 1.35, 0);
        g.rotateZ(0.78);
        g.rotateY((i / 4) * Math.PI * 2 + 0.5);
        g.translate(0, 2.85, 0);
        parts.push(g);
      }
      return mergeGeometries(parts, false);
    })();
    const crownGeo = (() => {
      const parts = [];
      for (const [x, y, z, r] of [
        [0, 5.8, 0, 2.4],
        [-1.5, 5.1, 0.7, 1.6],
        [1.4, 5.2, -0.8, 1.7],
        [0.4, 4.9, 1.6, 1.5],
        [-0.7, 6.9, -0.5, 1.5],
        [0.9, 6.4, 0.9, 1.4],
      ]) {
        parts.push(new THREE.IcosahedronGeometry(r, 0).translate(x, y, z));
      }
      return mergeGeometries(parts, false);
    })();
    // darker clumps tucked under the crown, so the foliage has an underside
    const shadeGeo = (() => {
      const parts = [];
      for (const [x, y, z, r] of [
        [-1.1, 4.5, 0.5, 1.2],
        [1.2, 4.6, -0.6, 1.1],
        [0.2, 4.2, -1.2, 1.0],
      ]) {
        parts.push(new THREE.IcosahedronGeometry(r, 0).translate(x, y, z));
      }
      return mergeGeometries(parts, false);
    })();
    const firGeo = (() => {
      const parts = [];
      for (const [r, h, y] of [
        [2.8, 3.6, 4.0],
        [2.3, 3.3, 5.9],
        [1.6, 3.1, 7.6],
        [0.9, 2.4, 9.1],
      ]) {
        parts.push(new THREE.ConeGeometry(r, h, 8).translate(0, y, 0));
      }
      return mergeGeometries(parts, false);
    })();
    const limbList = trunkList.map((t) => ({
      x: t.x,
      y: t.y,
      z: t.z,
      ry: t.ry + 0.7,
      s: t.s,
    }));
    const shadeList = ballList.map((t) => ({
      x: t.x,
      y: t.y,
      z: t.z,
      ry: t.ry + 1.3,
      s: t.s * 0.94,
    }));

    // A tree the car drives through is a tree that is not there. Trunks get a
    // small box each: the collision hash is a 60 m grid, so a thousand one-metre
    // boxes only lengthen the cells they land in, and the probe reads at most
    // four of them per frame.
    for (const t of trunkList) {
      const r = 0.5 * t.s;
      this.colliders.push({
        minX: t.x - r,
        maxX: t.x + r,
        minZ: t.z - r,
        maxZ: t.z + r,
        y0: -0.5,
        y1: 3.6 * t.s,
        tag: "tree",
      });
    }

    this._instance(trunkList, trunkGeo, this.mats.bark, true);
    this._instance(limbList, limbGeo, this.mats.bark, false);
    this._instance(coneList, firGeo, this.mats.leaf, true);
    this._instance(ballList, crownGeo, this.mats.leaf, true);
    this._instance(shadeList, shadeGeo, this.mats.hedge, false);
    this._instance(
      hedgeList,
      (() => {
        const g = new THREE.BoxGeometry(5.6, 1.05, 1.0);
        g.translate(0, 0.52, 0);
        return g;
      })(),
      this.mats.hedge,
      false,
    );
    this._instance(
      planterList,
      (() => {
        const g = new THREE.BoxGeometry(3.2, 0.8, 3.2);
        return g;
      })(),
      this.mats.planter,
      false,
    );
    this._instance(
      shrubList,
      new THREE.IcosahedronGeometry(1.3, 0),
      this.mats.leaf,
      false,
    );

    // scatter: flat darker-green tufts
    const scatterGeo = new THREE.PlaneGeometry(0.9, 0.9);
    scatterGeo.rotateX(-Math.PI / 2);
    this._instance(scatter, scatterGeo, this.mats.hedge, false);

    // ── roadside grass verges just outside the ring road ──
    const vg = new Map();
    for (const s of [-1, 1]) {
      this._addBatch(
        vg,
        "grass",
        slabGeometry(1900, 36, 0, 0.015, s * (RING + 35), 1),
        false,
        true,
      );
      this._addBatch(
        vg,
        "grass",
        slabGeometry(36, 1900, s * (RING + 35), 0.015, 0, 1),
        false,
        true,
      );
    }
    this._flushBatches(vg, { chunkSize: 400 });
  }

  _buildLampLights() {
    // Three.js evaluates every visible punctual light in every lit fragment, so
    // the bill that matters is the count, not the brightness: a light sitting at
    // intensity 0 still costs a full falloff per pixel. Two pools of two stand
    // in for every fixture in the city, and the count never changes mid-session
    // because that would rebuild every lit material.
    this.lampLights = [];
    for (let i = 0; i < 2; i++) {
      const l = new THREE.PointLight(0xffc98a, 0, 34, 1.8);
      l.castShadow = false;
      this.group.add(l);
      this.lampLights.push(l);
    }
    this.glowLights = [];
    for (let i = 0; i < 2; i++) {
      const l = new THREE.PointLight(0xffd9a0, 0, 80, 1.7);
      l.castShadow = false;
      l.position.set(0, -400, 0);
      this.group.add(l);
      this.glowLights.push(l);
    }
    for (const entry of this.landmarkLights) {
      entry.light.visible = false;
      entry.light.intensity = 0;
    }
  }

  /**
   * A fixture recorded for the glow pool instead of lighting the scene itself:
   * it is created already parked, so it never enters the render list and the
   * pool copies its colour, reach and strength when it is one of the nearest.
   */
  _parkedLight(color, base, distance, decay, x, y, z) {
    const l = new THREE.PointLight(color, 0, distance, decay);
    l.position.set(x, y, z);
    l.castShadow = false;
    l.visible = false;
    this.group.add(l);
    this.landmarkLights.push({ light: l, base });
    return l;
  }

  // Oriented boxes are indexed by their AABB but resolved in their own frame,
  // so a diagonal barrier is a thin wall instead of a fat invisible square.
  _prepCollider(c) {
    if (c.hx === undefined || c.hz === undefined) return;
    if (c.cos === undefined) {
      c.cos = Math.cos(c.yaw || 0);
      c.sin = Math.sin(c.yaw || 0);
    }
    if (c.minX === undefined) {
      const ex = Math.abs(c.hx * c.cos) + Math.abs(c.hz * c.sin);
      const ez = Math.abs(c.hx * c.sin) + Math.abs(c.hz * c.cos);
      c.minX = c.cx - ex;
      c.maxX = c.cx + ex;
      c.minZ = c.cz - ez;
      c.maxZ = c.cz + ez;
    }
  }

  _buildCollisionHash() {
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      this._prepCollider(c);
      const x0 = Math.floor(c.minX / CELL),
        x1 = Math.floor(c.maxX / CELL);
      const z0 = Math.floor(c.minZ / CELL),
        z1 = Math.floor(c.maxZ / CELL);
      for (let ix = x0; ix <= x1; ix++) {
        for (let iz = z0; iz <= z1; iz++) {
          const key = cellKey(ix, iz);
          let arr = this.hash.get(key);
          if (!arr) {
            arr = [];
            this.hash.set(key, arr);
          }
          arr.push(c);
        }
      }
    }
  }

  addCollider(c) {
    this._prepCollider(c);
    this.colliders.push(c);
    const x0 = Math.floor(c.minX / CELL),
      x1 = Math.floor(c.maxX / CELL);
    const z0 = Math.floor(c.minZ / CELL),
      z1 = Math.floor(c.maxZ / CELL);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const key = cellKey(ix, iz);
        let arr = this.hash.get(key);
        if (!arr) {
          arr = [];
          this.hash.set(key, arr);
        }
        arr.push(c);
      }
    }
  }

  removeCollider(c) {
    const i = this.colliders.indexOf(c);
    if (i >= 0) this.colliders.splice(i, 1);
    this._prepCollider(c);
    const x0 = Math.floor(c.minX / CELL),
      x1 = Math.floor(c.maxX / CELL);
    const z0 = Math.floor(c.minZ / CELL),
      z1 = Math.floor(c.maxZ / CELL);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const arr = this.hash.get(cellKey(ix, iz));
        if (!arr) continue;
        const k = arr.indexOf(c);
        if (k >= 0) arr.splice(k, 1);
      }
    }
  }

  surfaceAt(x, z) {
    const s = this._baseSurfaceAt(x, z);
    const wet = this.weatherGrip;
    if (wet !== undefined && wet < 0.999) s.grip *= wet;
    return s;
  }

  _baseSurfaceAt(x, z) {
    // forecourts
    if (x > -706 && x < -574 && z > 410 && z < 465)
      return { type: "paved", grip: 0.97 };
    if (x > 582 && x < 706 && z > -540 && z < -420)
      return { type: "paved", grip: 0.97 };
    // dedicated fuel blocks + accessory shop lot
    if (Math.abs(x - 320) < 62 && Math.abs(z - 640) < 62)
      return { type: "paved", grip: 0.97 };
    if (Math.abs(x + 160) < 62 && Math.abs(z + 320) < 62)
      return { type: "paved", grip: 0.97 };
    if (Math.abs(x + 160) < 62 && Math.abs(z - 480) < 62)
      return { type: "asphalt", grip: 0.95 };
    if (x > 0 && z > 0) {
      /* noop */
    }

    // stunt park
    if (Math.abs(x + 160) < 62 && Math.abs(z - 800) < 62)
      return { type: "asphalt", grip: 0.95 };

    // tower-jump parkour apron
    if (Math.abs(x - 320) < 62 && Math.abs(z - 320) < 62)
      return { type: "asphalt", grip: 0.95 };

    // parking lot block
    if (Math.abs(x + 480) < 62 && Math.abs(z - 480) < 62)
      return { type: "paved", grip: 0.96 };
    // park
    if (Math.abs(x) < 62 && Math.abs(z - 160) < 62)
      return { type: "grass", grip: 0.7 };

    // ring road
    if (
      (Math.abs(Math.abs(z) - RING) < 17 && Math.abs(x) < 1017) ||
      (Math.abs(Math.abs(x) - RING) < 17 && Math.abs(z) < 1017)
    ) {
      return { type: "road", grip: 1 };
    }

    // diagonal boulevards
    if (avenueClearance(x, z) < 0.6) return { type: "road", grip: 1 };

    // parkland blocks
    {
      const gx = Math.round(x / 160) * 160;
      const gz = Math.round(z / 160) * 160;
      if (
        Math.abs(x - gx) <= 63 &&
        Math.abs(z - gz) <= 63 &&
        Math.abs(gx) <= 800 &&
        Math.abs(gz) <= 800 &&
        GREEN_CELLS.has(`${gx},${gz}`)
      ) {
        return { type: "grass", grip: 0.78 };
      }
    }

    if (Math.abs(x) > 1017 || Math.abs(z) > 1017) {
      return { type: "asphalt", grip: 0.92 };
    }
    // grid roads — but not the ones an airfield swallowed: that ground is apron
    // now, and it should feel like the concrete poured over it end to end
    if (!inAirfieldSite(x, z, -2)) {
      for (const line of ROAD_LINES) {
        if (
          Math.abs(x - line) < ROAD_WIDTH / 2 + 0.6 ||
          Math.abs(z - line) < ROAD_WIDTH / 2 + 0.6
        ) {
          return { type: "road", grip: 1 };
        }
      }
    }
    return { type: "sidewalk", grip: 0.84 };
  }

  /**
   * Drivable surface height (m): ramps, decks and islands.
   * refY is the vehicle's current height: stacked levels pick the highest
   * surface it can still reach, so the spiral tower stays drivable.
   *
   * Every vehicle asks twice a frame (its own footprint and the look-ahead for
   * the ramp pitch) and the answer only ever depends on where it is, so the
   * decks and ramps are filed into the same cell grid as the colliders. Walking
   * all 110 of them — with two trig calls per ramp — was the single most
   * expensive thing in the traffic update.
   */
  groundHeightAt(x, z, refY) {
    const ceiling = refY === undefined ? Infinity : refY + 0.95;
    let h = 0;
    if (!this._ghCells) this._buildGroundIndex();
    const arr = this._ghCells.get(
      (Math.floor(x / CELL) + 512) * 1024 + Math.floor(z / CELL) + 512,
    );
    if (!arr) return h;
    for (const it of arr) {
      if (it.w === undefined) {
        if (x < it.minX || x > it.maxX || z < it.minZ || z > it.maxZ) continue;
        if (it.y > ceiling || it.y < h) continue;
        h = it.y;
        continue;
      }
      const dx = x - it.x;
      const dz = z - it.z;
      const lx = dx * it.cos - dz * it.sin;
      if (Math.abs(lx) > it.hw) continue;
      const lz = dx * it.sin + dz * it.cos;
      if (Math.abs(lz) > it.hd) continue;
      const t = (lz + it.hd) / (it.hd * 2);
      if (t <= 0) continue;
      const rh = (it.base || 0) + it.h * t;
      if (rh > ceiling || rh < h) continue;
      h = rh;
    }
    return h;
  }

  _buildGroundIndex() {
    const cells = new Map();
    const put = (x0, x1, z0, z1, item) => {
      const i0 = Math.floor(x0 / CELL) + 512,
        i1 = Math.floor(x1 / CELL) + 512;
      const j0 = Math.floor(z0 / CELL) + 512,
        j1 = Math.floor(z1 / CELL) + 512;
      for (let i = i0; i <= i1; i++) {
        for (let j = j0; j <= j1; j++) {
          const key = i * 1024 + j;
          let arr = cells.get(key);
          if (!arr) {
            arr = [];
            cells.set(key, arr);
          }
          arr.push(item);
        }
      }
    };
    for (const d of this.decks || []) put(d.minX, d.maxX, d.minZ, d.maxZ, d);
    for (const r of this.ramps || []) {
      r.cos = Math.cos(r.yaw);
      r.sin = Math.sin(r.yaw);
      r.hw = r.w / 2;
      r.hd = r.d / 2;
      const ex = Math.abs(r.cos) * r.hw + Math.abs(r.sin) * r.hd;
      const ez = Math.abs(r.sin) * r.hw + Math.abs(r.cos) * r.hd;
      put(r.x - ex, r.x + ex, r.z - ez, r.z + ez, r);
    }
    this._ghCells = cells;
  }

  findNearestRoad(x, z) {
    let best = null,
      bestD = Infinity;
    const clampCity = (v) => clamp(v, -880, 880);
    // A reset has to land on a street a car can actually reach, so the lines the
    // airfields swallowed are not candidates: they end in a perimeter wall now.
    for (const lx of ROAD_LINES) {
      const d = Math.abs(x - lx);
      if (d < bestD && !inAirfieldSite(lx, clampCity(z))) {
        bestD = d;
        best = { x: lx, z: clampCity(z), yaw: 0 };
      }
    }
    for (const lz of ROAD_LINES) {
      const d = Math.abs(z - lz);
      if (d < bestD && !inAirfieldSite(clampCity(x), lz)) {
        bestD = d;
        best = { x: clampCity(x), z: lz, yaw: Math.PI / 2 };
      }
    }
    // ring
    if (Math.abs(x - RING) < bestD) {
      bestD = Math.abs(x - RING);
      best = { x: RING, z: clamp(z, -980, 980), yaw: 0 };
    }
    if (Math.abs(x + RING) < bestD) {
      bestD = Math.abs(x + RING);
      best = { x: -RING, z: clamp(z, -980, 980), yaw: 0 };
    }
    if (Math.abs(z - RING) < bestD) {
      bestD = Math.abs(z - RING);
      best = { x: clamp(x, -980, 980), z: RING, yaw: Math.PI / 2 };
    }
    if (Math.abs(z + RING) < bestD) {
      bestD = Math.abs(z + RING);
      best = { x: clamp(x, -980, 980), z: -RING, yaw: Math.PI / 2 };
    }
    return best;
  }

  collideCircle(pos, radius, vel = null, atY, ignoreTag, bodyHeight = 1.5) {
    let impact = 0;
    // Colliders are filed in every cell they touch, so a wide box appears twice.
    // A stamp per pass replaces the Set that used to be allocated for every
    // caller — player, each rival and every traffic car, every frame.
    const stamp = (this._collideStamp = (this._collideStamp || 0) + 1);
    const iy = atY === undefined ? 0.5 : atY;
    const ix0 = Math.floor((pos.x - radius) / CELL);
    const ix1 = Math.floor((pos.x + radius) / CELL);
    const iz0 = Math.floor((pos.z - radius) / CELL);
    const iz1 = Math.floor((pos.z + radius) / CELL);
    let nx = 0,
      nz = 0;

    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const arr = this.hash.get(cellKey(ix, iz));
        if (!arr) continue;
        for (const c of arr) {
          if (c._stamp === stamp) continue;
          c._stamp = stamp;
          // Level-specific barriers (ramp parapets, roof edges) ignore cars on
          // other decks sharing the same footprint.
          if (c.y0 !== undefined && (iy < c.y0 || iy > c.y1)) continue;
          // A tagged exemption: the terminal's bus gate stays solid for every
          // vehicle except the one bus that works it. Callers name the tag they
          // may pass, so nothing else can ask for the exemption by accident.
          if (ignoreTag !== undefined && c.tag === ignoreTag) continue;

          let dx, dz, pen;
          if (c.hx !== undefined && c.hz !== undefined) {
            // Oriented box: clamp in the box frame, then rotate the contact
            // normal back into world space.
            const co = c.cos !== undefined ? c.cos : Math.cos(c.yaw || 0);
            const si = c.sin !== undefined ? c.sin : Math.sin(c.yaw || 0);
            const rx = pos.x - c.cx,
              rz = pos.z - c.cz;
            const lx = rx * co - rz * si;
            const lz = rx * si + rz * co;
            let highZ = c.hz;
            if (c.rampRise !== undefined) {
              const height = c.rampRise * clamp((lz + c.hz) / (2 * c.hz), 0, 1);
              if (iy >= height - 0.05) continue;
              // Only the low-clearance underside blocks; cars on top still follow the ramp.
              highZ = Math.min(
                c.hz,
                ((iy + bodyHeight - 0.6 + c.slabThickness) / c.rampRise) *
                  (2 * c.hz) -
                  c.hz,
              );
            }
            const qx = clamp(lx, -c.hx, c.hx);
            const qz = clamp(lz, -c.hz, highZ);
            const ex = lx - qx,
              ez = lz - qz;
            const d2 = ex * ex + ez * ez;
            if (d2 > radius * radius) continue;
            let nlx, nlz;
            if (d2 < 0.000001) {
              const dl = lx + c.hx,
                dr = c.hx - lx;
              const du = lz + c.hz,
                dd = highZ - lz;
              const m = Math.min(dl, dr, du, dd);
              if (m === dl) {
                nlx = -1;
                nlz = 0;
              } else if (m === dr) {
                nlx = 1;
                nlz = 0;
              } else if (m === du) {
                nlx = 0;
                nlz = -1;
              } else {
                nlx = 0;
                nlz = 1;
              }
              pen = radius + m;
            } else {
              const d = Math.sqrt(d2);
              nlx = ex / d;
              nlz = ez / d;
              pen = radius - d;
            }
            dx = co * nlx + si * nlz;
            dz = -si * nlx + co * nlz;
          } else {
            const cx = clamp(pos.x, c.minX, c.maxX);
            const cz = clamp(pos.z, c.minZ, c.maxZ);
            dx = pos.x - cx;
            dz = pos.z - cz;
            const d2 = dx * dx + dz * dz;
            if (d2 > radius * radius) continue;
            const d = Math.sqrt(d2);
            if (d < 0.0001) {
              // center inside box: push toward nearest face
              const dl = pos.x - c.minX,
                dr = c.maxX - pos.x;
              const du = pos.z - c.minZ,
                dd = c.maxZ - pos.z;
              const m = Math.min(dl, dr, du, dd);
              if (m === dl) {
                dx = -1;
                dz = 0;
              } else if (m === dr) {
                dx = 1;
                dz = 0;
              } else if (m === du) {
                dx = 0;
                dz = -1;
              } else {
                dx = 0;
                dz = 1;
              }
              pen = radius + m;
            } else {
              dx /= d;
              dz /= d;
              pen = radius - d;
            }
          }

          pos.x += dx * pen;
          pos.z += dz * pen;
          if (vel) {
            const vn = vel.x * dx + vel.z * dz;
            if (vn < 0) {
              impact = Math.max(impact, -vn);
              // Near-inelastic: the wall absorbs the hit instead of firing the
              // car back across the road.
              vel.x -= vn * dx * 1.02;
              vel.z -= vn * dz * 1.02;
            }
          }
          nx += dx;
          nz += dz;
        }
      }
    }

    // seawall + bounds (bridge corridors reach out past the seawall)
    const bridge = this.bridgeAt(pos.x, pos.z);
    const maxX = bridge ? bridge.maxX - 2 : 1106;
    pos.x = clamp(pos.x, -WORLD_BOUNDS + 6, maxX);
    pos.z = clamp(pos.z, -WORLD_BOUNDS + 6, WORLD_BOUNDS - 6);
    if (vel) {
      if (pos.x > maxX - 0.5) vel.x = Math.min(vel.x, 0);
      if (pos.x < -WORLD_BOUNDS + 6.5) vel.x = Math.max(vel.x, 0);
      if (pos.z < -WORLD_BOUNDS + 6.5) vel.z = Math.max(vel.z, 0);
      if (pos.z > WORLD_BOUNDS - 6.5) vel.z = Math.min(vel.z, 0);
    }
    if (impact > 0) {
      const l = Math.hypot(nx, nz) || 1;
      return { impact, nx: nx / l, nz: nz / l };
    }
    return null;
  }

  // ── Petrol stations ───────────────────────────────────────────────────────
  // Ten forecourts: several on existing aprons, with additional roadside stops
  // spread across the north, south, east and west districts.
  // carry a small service garage. The player fuels up on the street, never in
  // the garage, so only the positions are published: this.fuelStops drives the
  // game-layer prompt, this.garageStops the extra garage doors.
  _buildFuelStops() {
    this.fuelStops = [];
    const spots = [
      {
        x: -480,
        z: 452,
        yaw: 0,
        name: "APEX FUEL",
        price: "UNL 1.99 · DSL 2.21",
        door: { x: -480, z: 436.2, yaw: 0 },
      },
      // NIGHTFUEL stands across the street from APEX CENTRAL, not inside it. Its
      // forecourt used to be poured onto the terminal's own gate lane, twelve
      // metres inboard of the bus gate, so every scheduled bus drove into the
      // shop wall on arrival and on departure.
      {
        x: -320,
        z: -480,
        yaw: -Math.PI / 2,
        name: "NIGHTFUEL",
        price: "UNL 2.14 · OPEN 24H",
        pad: true,
        door: { x: -335.8, z: -480, yaw: Math.PI / 2 },
      },
      {
        x: 320,
        z: 640,
        yaw: 0,
        name: "CITY FUEL",
        price: "UNL 2.05 · SHOP 24H",
        pad: true,
        door: { x: 320, z: 624.2, yaw: 0 },
        service: { x: 274, z: 674, name: "CITY SERVICE BAY" },
      },
      {
        x: -160,
        z: -320,
        yaw: 0,
        name: "APEX GO",
        price: "UNL 2.09 · FULL SERVICE",
        pad: true,
        door: { x: -160, z: -335.8, yaw: 0 },
        service: { x: -206, z: -286, name: "NIGHT SHIFT GARAGE" },
      },
      {
        x: 160,
        z: 480,
        yaw: 0,
        name: "HARBOUR FUEL",
        price: "UNL 2.02 · DOCK 24H",
        pad: true,
        door: { x: 160, z: 464.2, yaw: 0 },
        service: { x: 114, z: 514, name: "DOCKSIDE MOTORWORKS" },
      },
      {
        x: -320,
        z: -640,
        yaw: 0,
        name: "WEST GATE FUEL",
        price: "UNL 1.96 · SELF 24H",
        pad: true,
        door: { x: -320, z: -655.8, yaw: 0 },
        service: { x: -366, z: -606, name: "WEST GATE GARAGE" },
      },
      {
        x: 720,
        z: -400,
        yaw: -Math.PI / 2,
        name: "EASTSIDE FUEL",
        price: "UNL 2.08 · OPEN 24H",
        door: { x: 735.8, z: -400, yaw: Math.PI / 2 },
      },
      {
        x: -720,
        z: 240,
        yaw: Math.PI / 2,
        name: "WESTSIDE FUEL",
        price: "UNL 2.01 · SELF 24H",
        door: { x: -735.8, z: 240, yaw: -Math.PI / 2 },
      },
      {
        x: 560,
        z: -880,
        yaw: 0,
        name: "NORTH LOOP FUEL",
        price: "UNL 2.11 · NIGHT SHOP",
        door: { x: 560, z: -895.8, yaw: 0 },
      },
      {
        x: -560,
        z: 880,
        yaw: Math.PI,
        name: "SOUTH LOOP FUEL",
        price: "UNL 1.98 · OPEN 24H",
        door: { x: -560, z: 895.8, yaw: Math.PI },
      },
    ];
    for (const s of spots) {
      this._buildFuelStation(s.x, s.z, s.yaw, s.name, s.price, s.pad);
      this._addEntrance(s.door.x, s.door.z, s.door.yaw, 1.6, 2.6);
      this.fuelStops.push({ x: s.x, z: s.z, name: s.name, radius: 16 });
      if (s.service) {
        this._buildServiceGarage(
          s.service.x,
          s.service.z,
          s.yaw,
          s.service.name,
        );
      }
    }
  }

  // Small two-bay workshop with the roller door open, for the extra garages.
  // Runs after the collision hash, so every solid uses addCollider().
  _buildServiceGarage(cx, cz, yaw, name) {
    const b = new Map();
    const add = (k, g, c = true, r = true) => this._addBatch(b, k, g, c, r);
    const cos = Math.cos(yaw),
      sin = Math.sin(yaw);
    const toWorld = (x, z) => ({
      x: cx + x * cos - z * sin,
      z: cz + x * sin + z * cos,
    });
    const box = (w, h, d, x, y, z, k, cast = true) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) g.rotateY(yaw);
      const p = toWorld(x, z);
      g.translate(p.x, y, p.z);
      add(k, g, cast, true);
    };
    const plate = (w, d, x, z, y, k) => {
      const g = new THREE.PlaneGeometry(w, d);
      g.rotateX(-Math.PI / 2);
      if (yaw) g.rotateY(yaw);
      const p = toWorld(x, z);
      g.translate(p.x, y, p.z);
      add(k, g, false, true);
    };
    const aabb = (x0, x1, z0, z1, tag) => {
      const pts = [
        toWorld(x0, z0),
        toWorld(x1, z0),
        toWorld(x0, z1),
        toWorld(x1, z1),
      ];
      this.addCollider({
        minX: Math.min(...pts.map((p) => p.x)),
        maxX: Math.max(...pts.map((p) => p.x)),
        minZ: Math.min(...pts.map((p) => p.z)),
        maxZ: Math.max(...pts.map((p) => p.z)),
        tag,
      });
    };

    plate(36, 34, 0, 0, 0.058, "concrete");
    plate(24, 16, 0, -4, 0.082, "concreteDark");
    // shell: back + sides + roof, 12 m opening on the front
    box(26, 7.4, 1, 0, 3.7, -13, "metal");
    box(1, 7.4, 18, -12.5, 3.7, -4, "metal");
    box(1, 7.4, 18, 12.5, 3.7, -4, "metal");
    box(6.6, 7.4, 0.8, -9.7, 3.7, 5, "metal");
    box(6.6, 7.4, 0.8, 9.7, 3.7, 5, "metal");
    box(26.8, 1.2, 0.8, 0, 6.8, 5, "metal");
    box(27, 0.7, 19, 0, 7.45, -4, "roof");
    box(24, 0.18, 0.18, 0, 7.95, 5.25, "neonAmber", false);
    // bay kit: lift, bench, ceiling strips
    box(8, 0.35, 5, 3, 0.3, -4, "metalMid");
    box(0.9, 3.4, 0.9, 0.5, 1.7, -4, "metalMid");
    box(16, 1, 2.4, -3, 0.9, -11.5, "metalDark");
    for (const x of [-4, 4]) box(9, 0.12, 0.9, x, 6.9, -4, "lampHead", false);

    const sp = toWorld(0, 5.6);
    this._makeSign(
      name,
      "SERVICE · REPAIRS · TUNING",
      "#ffb020",
      sp.x,
      8.9,
      sp.z,
      yaw,
      26,
      3.8,
    );
    this._flushBatches(b);

    aabb(-13.4, 13.4, -13.6, -12.4, "garage");
    aabb(-13.1, -11.9, -13.6, 5.4, "garage");
    aabb(11.9, 13.1, -13.6, 5.4, "garage");
    aabb(-13.1, -6.3, 4.6, 5.4, "garage");
    aabb(6.3, 13.1, 4.6, 5.4, "garage");

    const gp = toWorld(0, 8);
    this.garageStops.push({ x: gp.x, z: gp.z, name, radius: 14 });
    this._mapFootprint(
      toWorld(0, -4).x,
      toWorld(0, -4).z,
      26,
      18,
      7.4,
      "metal",
    );
  }

  // One station drawn in a local frame where +Z is the street frontage, then
  // rotated onto the block — same idiom the subway pavilions use.
  _buildFuelStation(cx, cz, yaw, name, price, pad = false) {
    const b = new Map();
    const add = (k, g, c = true, r = true) => this._addBatch(b, k, g, c, r);
    const cos = Math.cos(yaw),
      sin = Math.sin(yaw);
    const toWorld = (x, z) => ({
      x: cx + x * cos - z * sin,
      z: cz + x * sin + z * cos,
    });
    const box = (w, h, d, x, y, z, k, cast = true) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) g.rotateY(yaw);
      const p = toWorld(x, z);
      g.translate(p.x, y, p.z);
      add(k, g, cast, true);
    };
    const plate = (w, d, x, z, y, k) => {
      const g = new THREE.PlaneGeometry(w, d);
      g.rotateX(-Math.PI / 2);
      if (yaw) g.rotateY(yaw);
      const p = toWorld(x, z);
      g.translate(p.x, y, p.z);
      add(k, g, false, true);
    };
    const aabb = (x0, x1, z0, z1, y0, y1, tag) => {
      const pts = [
        toWorld(x0, z0),
        toWorld(x1, z0),
        toWorld(x0, z1),
        toWorld(x1, z1),
      ];
      // addCollider (not a bare push): the stations are built after the hash,
      // so each one has to insert itself.
      this.addCollider({
        minX: Math.min(...pts.map((p) => p.x)),
        maxX: Math.max(...pts.map((p) => p.x)),
        minZ: Math.min(...pts.map((p) => p.z)),
        maxZ: Math.max(...pts.map((p) => p.z)),
        y0,
        y1,
        tag,
      });
    };

    // whole-block pad on the dedicated fuel blocks, so no bare ground shows
    if (pad) plate(126, 126, 0, 0, 0.052, "concrete");
    // forecourt + painted apron + kerb bumps
    plate(70, 62, 0, 0, 0.062, "concrete");
    plate(64, 6, 0, 26, 0.066, "asphalt");
    for (let i = 0; i < 3; i++)
      plate(0.32, 24, -13.5 + i * 13.5, 19, 0.078, "paintWhite");
    for (let i = 0; i < 2; i++)
      plate(11, 0.5, -6.75 + i * 13.5, 8, 0.078, "paintYellow");
    plate(48, 1.1, 0, -30, 0.078, "paintYellow");

    // shop block with a lit fascia band
    box(22, 5.4, 12, 0, 2.75, -22, "modern");
    box(23.6, 0.5, 13.6, 0, 5.65, -22, "roof", false);
    box(9, 2.6, 0.3, 5.6, 1.5, -15.9, "storefront", false);
    box(23.8, 0.4, 0.5, 0, 5.3, -15.6, "metalDark", false);
    const fascia = toWorld(0, -15.9);
    this._makeSign(
      name,
      price,
      "#ffb020",
      fascia.x,
      7.4,
      fascia.z,
      -yaw,
      20,
      3.4,
    );

    // canopy over four pump islands
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        box(0.7, 6.2, 0.7, sx * 15, 3.1, sz * 12, "metalMid");
        aabb(
          sx * 15 - 0.4,
          sx * 15 + 0.4,
          sz * 12 - 0.4,
          sz * 12 + 0.4,
          0,
          6.2,
          "fuel-post",
        );
      }
    }
    box(36, 0.7, 30, 0, 6.4, 0, "white", false);
    box(37.4, 0.34, 31.4, 0, 6.85, 0, "metalDark", false);
    for (const s of [-1, 1])
      box(32, 0.24, 0.6, 0, 6.0, s * 12, "lampHead", false);

    for (const px of [-6.75, 6.75]) {
      for (const pz of [-6, 6]) {
        box(1.9, 0.16, 1.4, px, 0.09, pz, "concreteDark", false);
        box(1.2, 1.4, 0.5, px, 0.78, pz, "cabinet");
        box(0.85, 0.42, 0.34, px, 1.62, pz, "metalDark", false);
        box(0.1, 0.36, 0.6, px + 0.3, 1.05, pz, "neonCyan", false);
        box(0.18, 0.55, 0.18, px - 0.55, 0.36, pz + 0.5, "hydrant", false);
        aabb(px - 0.62, px + 0.62, pz - 0.3, pz + 0.3, 0, 1.85, "fuel-pump");
      }
    }

    // lit price pylon facing the street
    box(1.3, 7, 1.3, 24, 3.5, 26, "metalMid");
    box(9, 5, 0.9, 24, 9.2, 26, "metalDark");
    box(9.6, 0.3, 0.4, 24, 11.9, 26, "neonAmber", false);
    box(9.6, 0.3, 0.4, 24, 6.5, 26, "neonAmber", false);
    const pylon = toWorld(24, 26.7);
    this._makeSign(
      name,
      price,
      "#ffd15a",
      pylon.x,
      9.2,
      pylon.z,
      -yaw,
      8.4,
      4.2,
    );
    aabb(23.4, 24.6, 25.4, 26.6, 0, 7, "fuel-sign");
    aabb(-11, 11, -28, -16, 0, 5.5, "fuel-shop");

    this._flushBatches(b);

    const glow = new THREE.PointLight(0xffc27a, 0, 62, 1.8);
    const gPos = toWorld(0, 2);
    glow.position.set(gPos.x, 6.2, gPos.z);
    this.group.add(glow);
    this.landmarkLights.push({ light: glow, base: 21 });

    this._mapFootprint(
      toWorld(0, -22).x,
      toWorld(0, -22).z,
      22,
      12,
      5.5,
      "modern",
    );
  }

  // ── Street-level entrance kit (landmarks that shipped without a door) ─────
  // Merged into three small meshes per entrance; never adds a collider, since
  // the wall it rides on already has one.
  _addEntrance(x, z, yaw = 0, w = 2.6, h = 3.2) {
    const t = 0.2;
    const leaf = new THREE.BoxGeometry(w, h, 0.24);
    leaf.translate(0, h / 2 + 0.06, 0);
    const frame = [];
    for (const s of [-1, 1]) {
      const jamb = new THREE.BoxGeometry(t, h + 0.36, 0.34);
      jamb.translate(s * (w / 2 + t / 2), (h + 0.36) / 2 + 0.05, 0.04);
      frame.push(jamb);
    }
    const lintel = new THREE.BoxGeometry(w + t * 2, 0.32, 0.34);
    lintel.translate(0, h + 0.24, 0.04);
    frame.push(lintel);
    const step = new THREE.BoxGeometry(w + 1.6, 0.14, 1.4);
    step.translate(0, 0.13, 0.9);
    frame.push(step);
    const transom = new THREE.PlaneGeometry(w + 0.5, 0.46);
    transom.translate(0, h + 0.62, 0.17);

    const mk = (geos, mat, cast, receive) => {
      const geo = geos.length > 1 ? mergeGeometries(geos, false) : geos[0];
      if (!geo) return;
      if (yaw) geo.rotateY(yaw);
      geo.computeBoundingSphere();
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, 0, z);
      m.castShadow = cast;
      m.receiveShadow = receive;
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      this.group.add(m);
      if (geos.length > 1) geos.forEach((g) => g.dispose());
    };
    mk([leaf], this.mats.metalDark, true, false);
    mk(frame, this.mats.metalMid, true, true);
    mk([transom], this.mats.storefront, false, false);
  }

  _addLandmarkEntrances() {
    // APEX Tower's four numbered sliding doors are built with its tower so the
    // panels, labels, wall openings, and colliders share one definition.
    // yaw puts the kit facing out of the wall (local +Z is the door normal)
    this._addEntrance(435.8, 160, -Math.PI / 2, 5.2, 4.4); // GALERIA west entrance
    this._addEntrance(-480, -509.8, 0, 4.6, 3.8); // bus terminal concourse
    // Each big field opens onto its own street, so the check-in doors come from
    // whatever the builders laid down rather than a hardcoded position per site.
    for (const d of this.terminalDoors)
      this._addEntrance(d.x, d.z, d.yaw, 4.2, 3.8);
    this._addEntrance(-160, 486.6, 0, 5.2, 4.2); // APEX AUTO STYLE doors
    const yawById = {
      "subway-central": 0,
      "subway-north": 0,
      "subway-coast": -Math.PI / 2,
    };
    for (const lm of LANDMARKS) {
      if (!lm.id.startsWith("subway")) continue;
      const yaw = yawById[lm.id] || 0;
      const cos = Math.cos(yaw),
        sin = Math.sin(yaw);
      this._addEntrance(
        lm.x - 6.5 * cos + 9.1 * sin,
        lm.z - 6.5 * sin - 9.1 * cos,
        -yaw,
        1.8,
        2.6,
      );
    }
  }

  // ── Apron aircraft ────────────────────────────────────────────────────────
  // One airliner described once: the batched parked planes and the two taxying
  // groups are both built from this list, so the fleet can never drift apart.
  // Wings are swept, the tips carry winglets, nacelles hang on pylons and the
  // gear has bogies — the old flat-box silhouette read as a paper model.
  // A wide-body twin-jet, built to the proportions of the reference photos:
  // barrel about as long as the wings are wide, one big high-bypass fan under
  // each wing, a grey underside under a white crown, a tall swept fin, and gear
  // with four-wheel bogies because both pictures show it down. Metres, +z is the
  // nose, y is up. Scale 1 is ~47 m long; the regional jets reuse the same
  // silhouette at 0.4-0.55.
  _airlinerParts() {
    const out = [];
    const push = (key, geo, x, y, z, cast = true) =>
      out.push([key, geo, x, y, z, cast]);
    const SWEEP = 0.52;

    // ── Fuselage: Ø 5 m barrel, ogive nose, tapered tail cone ────────────────
    const tube = new THREE.CylinderGeometry(2.5, 2.5, 34, 18, 1, false);
    tube.rotateX(Math.PI / 2);
    push("white", tube, 0, 5.4, 0);
    // The belly reads as a separate tone, which is what makes a flat cylinder
    // start to look like a pressurised body with a crown panel.
    const belly = new THREE.CylinderGeometry(
      2.42,
      2.42,
      32,
      12,
      1,
      false,
      Math.PI * 0.18,
      Math.PI * 0.64,
    );
    belly.rotateX(Math.PI / 2);
    belly.rotateZ(Math.PI);
    push("metalMid", belly, 0, 5.4, 0, false);
    push("white", new THREE.BoxGeometry(3.4, 0.5, 31), 0, 7.5, 0);
    const nose = new THREE.ConeGeometry(2.5, 6.2, 18);
    nose.rotateX(Math.PI / 2);
    push("white", nose, 0, 5.45, 20.1);
    const aft = new THREE.ConeGeometry(2.5, 7.4, 18);
    aft.rotateX(-Math.PI / 2);
    push("white", aft, 0, 5.9, -20.7);
    push(
      "metalDark",
      new THREE.CylinderGeometry(0.62, 0.42, 2.2, 10).rotateX(Math.PI / 2),
      0,
      6.5,
      -24.6,
      false,
    );

    // ── Cabin side: window row, cheatline, doors, cockpit ────────────────────
    for (const d of [-1, 1]) {
      // Individual panes, not one continuous strip. A 23 m band of glass reads
      // as a painted stripe from the apron; the dark frames between them are
      // the only thing that says "one window per seat row". They are laid PROUD
      // of the barrel rather than set into it: at y 6.35 the Ø 5 m skin is at
      // x ±2.31, so a pane centred inside that line is a pane nobody ever sees.
      // The row runs the whole pressurised body, -15.4 to 13.6, and the pitch is
      // one seat row at a time.
      const doors = [11.6, 5.2, -6.4, -12.8];
      for (let pz = -15.4; pz < 14.2; pz += 1.45) {
        if (doors.some((dz) => Math.abs(dz - pz) < 1.1)) continue;
        push(
          "glassTower",
          new THREE.BoxGeometry(0.18, 0.58, 0.72),
          d * 2.38,
          6.35,
          pz,
          false,
        );
      }
      push(
        "neonCyan",
        new THREE.BoxGeometry(0.1, 0.4, 33),
        d * 2.5,
        4.75,
        0,
        false,
      );
      push(
        "metalDark",
        new THREE.BoxGeometry(0.16, 1.05, 1.3),
        d * 2.5,
        6.2,
        14.4,
        false,
      );
      // Flight-deck glass, swept around the nose instead of buried in it. The
      // ogive tapers from Ø 5 m at z 17 to a point 6.2 m ahead, so every pane is
      // turned with its forward end closer to the centreline than its aft end and
      // laid a hand's width outside the contour it stands on: two wrap panels on
      // the barrel, the windscreen itself, and the quarter light ahead of it. The
      // nose used to be solid white from the apron, which is exactly the angle a
      // car sees a parked jet from.
      for (const [px, py, pz, ph, pd, ry] of [
        [2.37, 6.45, 16.0, 0.58, 1.1, 0.04],
        [2.28, 6.45, 17.1, 0.6, 1.2, 0.24],
        [1.7, 6.5, 18.5, 0.62, 1.2, 0.44],
        [1.13, 6.55, 19.4, 0.44, 0.8, 0.52],
      ]) {
        const w = new THREE.BoxGeometry(0.15, ph, pd);
        w.rotateY(d * -ry);
        push("glassTower", w, d * px, py, pz, false);
      }
      for (const dz of [11.6, 5.2, -6.4, -12.8]) {
        push(
          "metalDark",
          new THREE.BoxGeometry(0.1, 1.85, 1.15),
          d * 2.52,
          5.85,
          dz,
          false,
        );
      }
    }

    // ── Wings: swept three-panel half-span with a raked tip ──────────────────
    for (const d of [-1, 1]) {
      const root = new THREE.BoxGeometry(10.2, 0.66, 6.6);
      root.rotateY(d * -SWEEP);
      push("white", root, d * 6.9, 4.62, 2.0);
      const mid = new THREE.BoxGeometry(9.0, 0.46, 5.0);
      mid.rotateY(d * -SWEEP);
      push("white", mid, d * 13.6, 4.56, -1.5);
      const tip = new THREE.BoxGeometry(7.2, 0.28, 3.6);
      tip.rotateY(d * -SWEEP);
      push("white", tip, d * 19.6, 4.5, -5.4);
      const rake = new THREE.BoxGeometry(2.6, 0.2, 2.2);
      rake.rotateY(d * -SWEEP);
      rake.rotateZ(d * 0.16);
      push("metalMid", rake, d * 22.4, 4.9, -8.0, false);
      // Wing-to-body fairing: the bulge every real airliner has where the wing
      // meets the barrel. Without it the wings look glued on.
      const fair = new THREE.BoxGeometry(4.6, 1.7, 11);
      fair.rotateY(d * -0.1);
      push("white", fair, d * 2.5, 4.1, 0.4);
      // Flap track fairings under the trailing edge.
      for (const fx of [8.6, 13.2, 17.4]) {
        const t = new THREE.CylinderGeometry(0.22, 0.1, 3.4, 8);
        t.rotateX(Math.PI / 2);
        push(
          "metalMid",
          t,
          d * fx * Math.cos(SWEEP),
          3.9,
          2.6 - fx * Math.sin(SWEEP) * 0.62,
          false,
        );
      }
    }

    // ── Two high-bypass turbofans, one per wing ──────────────────────────────
    for (const d of [-1, 1]) {
      const ex = d * 8.4;
      push(
        "metalDark",
        new THREE.BoxGeometry(1.2, 1.2, 4.2),
        ex,
        4.3,
        3.4,
        false,
      );
      const nac = new THREE.CylinderGeometry(1.62, 1.42, 7.0, 18);
      nac.rotateX(Math.PI / 2);
      push("white", nac, ex, 2.75, 3.6);
      const lip = new THREE.CylinderGeometry(1.7, 1.58, 1.1, 18);
      lip.rotateX(Math.PI / 2);
      push("metalMid", lip, ex, 2.75, 7.2, false);
      const fan = new THREE.CylinderGeometry(1.46, 1.46, 0.24, 18);
      fan.rotateX(Math.PI / 2);
      push("metalDark", fan, ex, 2.75, 7.6, false);
      push(
        "neonCyan",
        new THREE.TorusGeometry(1.5, 0.11, 6, 20).rotateX(Math.PI / 2),
        ex,
        2.75,
        6.9,
        false,
      );
      const cone = new THREE.ConeGeometry(0.5, 2.0, 10);
      cone.rotateX(-Math.PI / 2);
      push("metalDark", cone, ex, 2.75, -0.6, false);
    }

    // ── Tail: swept fin with livery, dorsal fin, low stabilisers ─────────────
    const fin = new THREE.BoxGeometry(0.5, 6.6, 6.4);
    fin.rotateY(0.38);
    push("white", fin, 0, 9.9, -18.2);
    push(
      "neonCyan",
      new THREE.BoxGeometry(0.16, 4.8, 2.2),
      0,
      10.4,
      -20.2,
      false,
    );
    push(
      "metalDark",
      new THREE.BoxGeometry(0.16, 5.4, 0.7),
      0,
      10.0,
      -16.4,
      false,
    );
    const dorsal = new THREE.BoxGeometry(0.34, 2.6, 7.2);
    dorsal.rotateY(0.3);
    push("white", dorsal, 0, 8.3, -12.6);
    for (const d of [-1, 1]) {
      const stab = new THREE.BoxGeometry(10.2, 0.32, 3.4);
      stab.rotateY(d * -0.56);
      push("white", stab, d * 4.4, 6.9, -20.6);
    }

    // ── Landing gear: twin nose wheels and two four-wheel main bogies ───────
    // Each wheel is a matte-black tyre plus a bright hub, because a flat grey
    // disc the same tone as the strut reads as nothing at all and the airframe
    // looks like it is hovering. The legs are dark too, so they show against the
    // white belly instead of dissolving into the apron.
    const gearWheel = (x, y, z, r) => {
      const tyre = new THREE.CylinderGeometry(r, r, 0.52, 16);
      tyre.rotateZ(Math.PI / 2);
      push("patch", tyre, x, y, z, false);
      for (const s of [-1, 1]) {
        const hub = new THREE.CylinderGeometry(r * 0.52, r * 0.52, 0.1, 12);
        hub.rotateZ(Math.PI / 2);
        push("metalMid", hub, x, y, z + s * (0.26 + r * 0.02), false);
      }
    };
    push(
      "furniture",
      new THREE.CylinderGeometry(0.26, 0.26, 4.2, 8),
      0,
      2.6,
      15.6,
      false,
    );
    push(
      "furniture",
      new THREE.BoxGeometry(1.6, 0.4, 0.5),
      0,
      0.95,
      15.6,
      false,
    );
    for (const sx of [-0.62, 0.62]) gearWheel(sx, 0.62, 15.6, 0.62);
    for (const d of [-1, 1]) {
      push(
        "furniture",
        new THREE.CylinderGeometry(0.34, 0.34, 4.4, 8),
        d * 3.1,
        2.7,
        0.9,
        false,
      );
      push(
        "furniture",
        new THREE.BoxGeometry(2.4, 0.5, 0.56),
        d * 3.1,
        1.05,
        0.9,
        false,
      );
      for (const sx of [-0.76, 0.76]) {
        for (const sz of [-1.05, 1.05])
          gearWheel(d * 3.1 + sx, 0.72, 0.9 + sz, 0.72);
      }
      // the leg fairing that runs back from the bogie to the belly
      push(
        "white",
        new THREE.BoxGeometry(0.9, 1.5, 3.4),
        d * 3.1,
        2.2,
        2.6,
        false,
      );
    }

    // ── Exterior lights: flat markers only, no bulbs and no red ──────────────
    // The user asked for the balls on the airframes gone, and a race flies over
    // these fields, so nothing here may read as a red light. The wingtip and
    // tail markers are thin boxes laid against the structure instead.
    push(
      "neonCyan",
      new THREE.BoxGeometry(0.5, 0.16, 0.16),
      -22.9,
      5.1,
      -8.2,
      false,
    );
    push(
      "neonCyan",
      new THREE.BoxGeometry(0.5, 0.16, 0.16),
      22.9,
      5.1,
      -8.2,
      false,
    );
    return out;
  }

  _addParkedAirliner(add, x, z, yaw = 0, s = 1) {
    const cos = Math.cos(yaw),
      sin = Math.sin(yaw);
    // The airframe is modelled with its tyre bottoms at y 0, so the whole thing
    // has to be lifted onto the apron paint or the wheels bury themselves in it.
    const LIFT = 0.07;
    for (const [key, geo, ox, oy, oz, cast] of this._airlinerParts()) {
      if (s !== 1) geo.scale(s, s, s);
      if (yaw) geo.rotateY(yaw);
      geo.translate(
        x + (ox * cos + oz * sin) * s,
        oy * s + LIFT,
        z + (-ox * sin + oz * cos) * s,
      );
      add(key, geo, cast, false);
    }
    // A dark contact band under the belly and the wings: at stand distance the
    // thin gear legs disappear and a jet with nothing beneath it reads as an
    // object floating over the field.
    const smear = (w, d, ox, oz) => {
      const g = new THREE.CircleGeometry(1, 20);
      g.scale(w * s, d * s, 1);
      g.rotateX(-Math.PI / 2);
      if (yaw) g.rotateY(yaw);
      g.translate(
        x + (ox * cos + oz * sin) * s,
        0.097,
        z + (-ox * sin + oz * cos) * s,
      );
      add("patch", g, false, true);
    };
    smear(2.4, 17, 0, 0);
    smear(18, 3.2, 0, 1.5);
  }

  // Airliner as a real Group so update() can taxi and fly it. Same silhouette as
  // the batched parked planes, but moveable.
  _makeAirliner(s = 1) {
    // One merged mesh per material and shadow flag, not eighty small meshes: a
    // split-screen race renders the whole city once per driver, so every draw
    // call in the fleet is paid up to four times over.
    const g = new THREE.Group();
    const byBucket = new Map();
    for (const [key, geo, x, y, z, cast] of this._airlinerParts()) {
      if (s !== 1) geo.scale(s, s, s);
      geo.translate(x * s, y * s + 0.07, z * s);
      const bucket = key + (cast ? "#cast" : "#flat");
      let list = byBucket.get(bucket);
      if (!list) byBucket.set(bucket, (list = { key, cast, geos: [] }));
      list.geos.push(geo);
    }
    for (const { key, cast, geos } of byBucket.values()) {
      const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      const m = new THREE.Mesh(merged, this.mats[key] || this.mats.white);
      m.castShadow = cast;
      m.receiveShadow = false;
      g.add(m);
    }
    // Ground smear that travels with the jet and goes away when it lifts, so a
    // departing aircraft is never shaded against a deck it has left.
    const smears = [];
    for (const [w, d, ox, oz] of [
      [2.4 * s, 17 * s, 0, 0],
      [18 * s, 3.2 * s, 0, 1.5 * s],
    ]) {
      const cg = new THREE.CircleGeometry(1, 20);
      cg.scale(w, d, 1);
      cg.rotateX(-Math.PI / 2);
      cg.translate(ox, 0.097, oz);
      smears.push(cg);
    }
    const shadow = new THREE.Mesh(
      mergeGeometries(smears, false),
      this.mats.patch,
    );
    shadow.receiveShadow = false;
    g.add(shadow);
    g.userData.shadow = shadow;
    return g;
  }

  // Two timetables over one strip, and one board apiece to publish them. Each
  // field sends a jet out and takes one in on the same 45-minute grid, its own
  // phase a quarter of an hour behind its neighbour's, so somewhere on the map a
  // movement happens every fifteen minutes and a board can print it as a clean
  // time. The clock always advances; only the motion is gated on camera distance.
  _updatePlanes(dt, focus) {
    this._planeClock += dt;
    const clock = this._planeClock;
    const ROLL = 9,
      CLIMB = 22;

    // Landings first, and only so a departure can read whether the strip is still
    // occupied. A jet crossing onto the centreline in front of one rolling out is
    // the one thing on an airport that must never happen, so the departure waits
    // at its hold-short mark until the arrival is clear of the strip.
    for (const f of this.flightFields) {
      this._scheduleField(f, clock);
      const a = f.pair;
      if (!a) continue;
      a.onStrip = false;
      if (
        !focus ||
        Math.hypot(focus.x - a.stand.x, focus.z - a.stand.z) > 1500
      ) {
        a.group.visible = false;
        continue;
      }
      this._stepArrival(a, f.landLocal);
    }

    for (const f of this.flightFields) {
      const busy = f.pair && f.pair.onStrip;
      const P = PLANE_SLOT_SEC;
      for (const p of f.jets) {
        const g = p.group;
        p.taxi = clamp(clock - p.due - P - f.outTail, 0, f.taxiSec);
        p.onStrip = false;
        if (
          !focus ||
          Math.hypot(focus.x - p.stand.x, focus.z - p.stand.z) > 1500
        ) {
          g.visible = false;
          continue;
        }
        // Seconds since this jet's own last roll, always under twice the slot
        // spacing because the two airframes take every other slot.
        const u = clock - p.due;
        if (u >= P) {
          // Not its turn: it stands, then walks out as soon as the partner is
          // airborne, and sits at the hold-short mark for the rest of the hour and
          // a quarter. That wait is the whole point of the pair — the take-off
          // section is occupied by something the moment a jet leaves it.
          if (u < P + f.outTail) {
            this._parkPlane(p);
            continue;
          }
          // The last leg crosses the strip, so it only runs when the strip is free.
          const tt = busy ? Math.min(p.taxi, f.holdShortSec) : p.taxi;
          this._walkLegs(p, tt);
          p.onStrip = tt > f.holdShortSec;
          continue;
        }
        if (p.rollAt == null) {
          if (busy) {
            this._walkLegs(p, p.taxi);
            continue;
          }
          // Anchored to the timetable, not the moment the camera came back: a
          // driver returning mid-slot sees the roll where the schedule says it is.
          p.rollAt = p.due;
        }
        // Committed. The roll runs the whole strip before rotating, which is what
        // the 200 m of paint is for.
        let t = clock - p.rollAt;
        if (t < ROLL) {
          const e = (t / ROLL) * (t / ROLL);
          g.visible = true;
          g.position.set(
            p.hold.x + p.run.dx * p.rollLen * e,
            0,
            p.hold.z + p.run.dz * p.rollLen * e,
          );
          g.rotation.set(-0.02 * e, p.hold.yaw, 0);
          continue;
        }
        t -= ROLL;
        const u2 = clamp(t / CLIMB, 0, 1);
        const along = p.rollLen + (t / CLIMB) * 240;
        // The ramp hangars stand on the extended centreline roughly 190 to 220 m
        // past the rotation point, and a u^2 arc is still only 8 m off the deck at
        // their near face, so the jet flew through the roof. Loading the climb
        // early — the 1.35 power instead of the square — puts 21 m under the keel
        // at that face and trades the rest of the steepness back on the way up.
        const alt = 165 * Math.pow(u2, 1.35);
        g.visible = u2 < 1;
        g.position.set(
          p.hold.x + p.run.dx * along,
          alt,
          p.hold.z + p.run.dz * along,
        );
        // Pitch follows the path's own gradient, so the nose never points at a sky
        // the airframe is not climbing into.
        const gradient = Math.atan(((165 * 1.35) / 240) * Math.pow(u2, 0.35));
        g.rotation.set(
          -Math.min(0.32, gradient) * clamp(t / 5, 0, 1),
          p.hold.yaw,
          0,
        );
      }
    }
    // The ground smear only belongs to an airframe that is on the ground.
    for (const p of this.planes) {
      const sh = p.group.userData.shadow;
      if (sh) sh.visible = p.group.visible && p.group.position.y < 0.5;
    }
  }

  // The timetable for one field, as of this instant: which slot is running, when
  // each of its two jets last went and is next due, when the following one
  // touches down, and the second each movement woke up to so a board can say
  // DEPARTED rather than guess.
  _scheduleField(f, clock) {
    const P = PLANE_SLOT_SEC;
    const T = 2 * P;
    for (let i = 0; i < f.jets.length; i++) {
      const base = f.depPhase + i * P;
      f.jets[i].due = base + T * Math.floor((clock - base) / T);
    }
    f.depSlot = Math.floor((clock - f.depPhase) / P);
    f.landSlot = Math.floor((clock - f.landPhase + 18) / P);
    f.landAt = f.landPhase + f.landSlot * P;
    f.landLocal = clock - f.landAt + 18;
  }

  _parkPlane(p) {
    const g = p.group;
    g.visible = true;
    g.position.set(p.stand.x, 0, p.stand.z);
    g.rotation.set(0, p.stand.yaw, 0);
  }

  // Walk an airframe along its own leg list. The first metre costs more than the
  // next, because a jet does not leave a stand at a run, and the heading swings
  // ahead of the position so a turn is finished before the leg is rather than slid
  // through sideways.
  _walkLegs(p, t) {
    const g = p.group;
    const L = p.legs;
    let from = p.stand;
    let acc = 0;
    for (const l of L) {
      if (t > acc + l.sec) {
        acc += l.sec;
        from = l;
        continue;
      }
      const u = Math.max(0, (t - acc) / l.sec);
      const e = u < 0.1 ? u * 0.6 : 0.06 + (u - 0.1) * 1.0444;
      g.visible = true;
      g.position.set(lerp(from.x, l.x, e), 0, lerp(from.z, l.z, e));
      g.rotation.set(0, lerp(from.yaw, l.yaw, clamp(u * 1.4, 0, 1)), 0);
      return;
    }
    const last = L[L.length - 1];
    g.visible = true;
    g.position.set(last.x, 0, last.z);
    g.rotation.set(0, last.yaw, 0);
  }

  // ── Flight boards ─────────────────────────────────────────────────────────
  // Eight rows: the next four of each half of the timetable, with the times the
  // movements actually run to. They are repainted once a second and only when a
  // digit changed, because a canvas this size at sixty frames is a real cost.
  _updateFlightBoards() {
    const clock = this._planeClock;
    const tick = Math.floor(clock);
    if (tick !== this._boardTick) {
      this._boardTick = tick;
      this._boardCursor = 0;
    }
    // A 2048×1024 CanvasTexture upload is a large synchronous transfer. Updating
    // every airport board in the same second made forward driving pause whenever
    // the one-second clock tick arrived, then the fixed-step loop amplified that
    // hitch into a visible freeze. Keep the board text correct while spreading
    // the board uploads over successive frames.
    const fields = this.flightFields;
    if (!fields.length) return;
    const count = fields.length;
    const start = this._boardCursor % count;
    this._boardCursor = start + 1;
    const f = fields[start];
    const b = f.board;
    if (!b) return;
    // Same rule as the departures board: no repaint or upload from an airport
    // the driver is nowhere near. The key stays stale, so the first tick inside
    // range paints the live timetable.
    if (!this._boardReadable(f.x, f.z)) return;
    const rows = this._flightRows(f, clock);
    const key =
      this._flightClock(clock) +
      "|" +
      rows.map((r) => r.time + r.place + r.status).join("|");
    if (key === b.key) return;
    b.key = key;
    this._drawFlightBoard(f, b, rows);
    b.tex.needsUpdate = true;
  }

  _flightRows(f, clock) {
    const P = PLANE_SLOT_SEC;
    // The slot counters are only assigned by the flight-schedule step, which runs
    // after the city is built. The board's first paint happens during construction,
    // so derive the same slot from the clock here rather than reading an unset
    // counter (undefined + j = NaN painted "NaN:NaN / AX NaN / undefined" rows).
    const depBase =
      f.depSlot != null ? f.depSlot : Math.floor((clock - f.depPhase) / P);
    const landBase =
      f.landSlot != null ? f.landSlot : Math.floor((clock - f.landPhase) / P);
    const out = [];
    for (let j = 0; j < 4; j++) {
      const n = depBase + j;
      const at = f.depPhase + n * P;
      const gone = clock - at >= 31;
      out.push({
        side: 0,
        n,
        time: this._flightClock(at),
        flight: `AX ${121 + (((n % 40) + 40) % 40) * 17}`,
        place:
          FLIGHT_DESTS[
            ((n % FLIGHT_DESTS.length) + FLIGHT_DESTS.length) %
              FLIGHT_DESTS.length
          ],
        status:
          j === 0
            ? gone
              ? "DEPARTED"
              : "LINE UP"
            : this._flightAway(at - clock),
      });
    }
    for (let j = 0; j < 4; j++) {
      const n = landBase + j;
      const at = f.landPhase + n * P;
      const done = clock - at >= 48;
      out.push({
        side: 1,
        n,
        time: this._flightClock(at),
        flight: `AX ${341 + (((n % 40) + 40) % 40) * 13}`,
        place:
          FLIGHT_DESTS[
            (((n + 6) % FLIGHT_DESTS.length) + FLIGHT_DESTS.length) %
              FLIGHT_DESTS.length
          ],
        status:
          j === 0
            ? done
              ? "LANDED"
              : "ON FINAL"
            : this._flightAway(at - clock),
      });
    }
    return out;
  }

  _flightClock(s) {
    const t = ((s % 86400) + 86400) % 86400;
    const h = Math.floor(t / 3600),
      m = Math.floor((t % 3600) / 60);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  _flightAway(s) {
    if (s <= 0) return "NOW";
    if (s >= 3600) return `${(s / 3600).toFixed(1)} h`;
    return `${Math.round(s / 60)} min`;
  }

  _makeFlightBoard(f, at, yaw) {
    // 2× pixel density so the type stays crisp when a driver pulls up close; the
    // logical layout below is still authored in 1024×512 space.
    const { canvas, ctx } = createCanvas(1536, 768);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    // Same reasoning as the bus board: a once-a-second repaint must not rebuild
    // a mip pyramid on every upload.
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.anisotropy = Math.min(
      16,
      this.renderer.capabilities.getMaxAnisotropy(),
    );
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(21, 10.5),
      new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }),
    );
    face.position.set(at.x, 6.4, at.z);
    face.rotation.y = -yaw;
    this.group.add(face);
    // The casing sits half a metre back into the facade, on the field's own -z.
    // 0.38 keeps its front face 8 cm behind the screen plane; at 0.3 the two
    // were coplanar and z-fought into a flickering checkerboard.
    const back = new THREE.Mesh(
      new THREE.BoxGeometry(22.4, 11.6, 0.6),
      this.mats.metalDark,
    );
    back.position.set(
      at.x + Math.sin(yaw) * 0.38,
      6.4,
      at.z - Math.cos(yaw) * 0.38,
    );
    back.rotation.y = -yaw;
    back.castShadow = true;
    this.group.add(back);
    f.board = { canvas, ctx, tex, key: "" };
    this._drawFlightBoard(f, f.board, this._flightRows(f, this._planeClock));
    tex.needsUpdate = true;
  }

  // A freestanding departures/arrivals board on the apron just inside the vehicle
  // gate, angled at the car as it clears check-in. It prints from the SAME canvas
  // as the facade screen, so the once-a-second repaint already drives it and the
  // two can never show different times. Local -x is the gate the wall puts on the
  // west face; the board stands beside the entry lane (not across it) and turns a
  // little toward +z so its face meets the incoming driver rather than edge-on.
  _makeApronFlightBoard(f, toWorld, yaw) {
    if (!f.board) return;
    const at = toWorld(-104, -19);
    const g = new THREE.Group();
    g.position.set(at.x, 0, at.z);
    g.rotation.y = -yaw - Math.PI / 2 + 0.34;
    this.group.add(g);

    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(16, 8),
      new THREE.MeshBasicMaterial({ map: f.board.tex, toneMapped: false }),
    );
    face.position.set(0, 8, 0.28);
    g.add(face);
    const back = new THREE.Mesh(
      new THREE.BoxGeometry(16.8, 8.8, 0.5),
      this.mats.metalDark,
    );
    back.position.set(0, 8, 0);
    back.castShadow = true;
    g.add(back);
    // An amber topper picks the board out of the apron clutter after dark.
    const topper = new THREE.Mesh(
      new THREE.BoxGeometry(16.8, 0.34, 0.62),
      this.mats.neonAmber,
    );
    topper.position.set(0, 12.55, 0);
    g.add(topper);
    for (const s of [-1, 1]) {
      const post = new THREE.Mesh(
        new THREE.BoxGeometry(0.42, 8.6, 0.42),
        this.mats.metalMid,
      );
      post.position.set(s * 7.7, 4.3, -0.05);
      post.castShadow = true;
      g.add(post);
      const foot = new THREE.Mesh(
        new THREE.BoxGeometry(1.1, 0.3, 1.1),
        this.mats.concreteDark,
      );
      foot.position.set(s * 7.7, 0.15, -0.05);
      g.add(foot);
    }
    // A slim collider on the panel line so a car meets the board instead of
    // driving through it; it stands clear of the gate's own ±7 m lane.
    const pts = [
      toWorld(-105.4, -28),
      toWorld(-102.6, -28),
      toWorld(-105.4, -10),
      toWorld(-102.6, -10),
    ];
    this.colliders.push({
      minX: Math.min(...pts.map((p) => p.x)),
      maxX: Math.max(...pts.map((p) => p.x)),
      minZ: Math.min(...pts.map((p) => p.z)),
      maxZ: Math.max(...pts.map((p) => p.z)),
      y0: 0,
      y1: 12.8,
      tag: "airport",
    });
  }

  _drawFlightBoard(f, b, rows) {
    const { ctx } = b;
    // Authored in 1024×512 logical space on a 1536×768 canvas: 1.5 px per
    // logical unit keeps the type crisp at reading distance, and the upload is
    // 2.25× smaller than the old 2048×1024 canvas.
    ctx.setTransform(1.5, 0, 0, 1.5, 0, 0);
    ctx.fillStyle = "#07090b";
    ctx.fillRect(0, 0, 1024, 512);
    ctx.fillStyle = "#111820";
    ctx.fillRect(0, 0, 1024, 64);
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = "#ffb020";
    ctx.font = '700 34px Bahnschrift, "Segoe UI", sans-serif';
    ctx.fillText(`${f.name.toUpperCase()}  ·  FLIGHTS`, 22, 33, 800);
    ctx.textAlign = "right";
    ctx.fillStyle = "#7cd6ff";
    ctx.font = '600 30px Bahnschrift, "Segoe UI", sans-serif';
    ctx.fillText(this._flightClock(this._planeClock), 1002, 33);
    for (const [side, label, x0] of [
      [0, "DEPARTURES", 22],
      [1, "ARRIVALS", 524],
    ]) {
      const right = x0 + 478;
      ctx.textAlign = "left";
      ctx.fillStyle = side ? "#7cd6ff" : "#ffb020";
      ctx.font = '700 26px Bahnschrift, "Segoe UI", sans-serif';
      ctx.fillText(label, x0, 92);
      ctx.fillStyle = "#1d262e";
      ctx.fillRect(x0, 110, 478, 2);
      // Column heads: time / flight / place / status, each in its own lane so
      // nothing overprints anything else.
      ctx.fillStyle = "#6d7c8a";
      ctx.font = '600 19px Bahnschrift, "Segoe UI", sans-serif';
      ctx.fillText("TIME", x0, 130);
      ctx.fillText("FLIGHT", x0 + 112, 130);
      ctx.fillText(side ? "FROM" : "TO", x0 + 214, 130);
      ctx.textAlign = "right";
      ctx.fillText("STATUS", right, 130);
      for (let i = 0; i < 4; i++) {
        const r = rows[side * 4 + i];
        const y = 172 + i * 84;
        const live = i === 0;
        if (live) {
          ctx.fillStyle = "rgba(255,176,32,0.10)";
          ctx.fillRect(x0 - 8, y - 34, 494, 68);
        }
        ctx.fillStyle = "#141c24";
        ctx.fillRect(x0, y + 40, 478, 1);
        ctx.textAlign = "left";
        ctx.fillStyle = "#e8eef3";
        ctx.font = '700 40px Bahnschrift, "Segoe UI", sans-serif';
        ctx.fillText(r.time, x0, y);
        ctx.fillStyle = "#7cd6ff";
        ctx.font = '700 28px Bahnschrift, "Segoe UI", sans-serif';
        ctx.fillText(r.flight, x0 + 112, y);
        ctx.fillStyle = "#e8eef3";
        ctx.font = '600 26px Bahnschrift, "Segoe UI", sans-serif';
        // maxWidth keeps long destinations inside their lane so they can never
        // overprint the right-aligned status column.
        ctx.fillText(r.place, x0 + 214, y, 168);
        ctx.textAlign = "right";
        ctx.fillStyle = live ? "#ffb020" : "#9fb0bd";
        ctx.font = '700 22px Bahnschrift, "Segoe UI", sans-serif';
        ctx.fillText(r.status, right, y, 92);
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  // One arrival, walked through its own waypoint list. Everything before the
  // approach and after the stand is simply parked — which is what makes the
  // arrival gate look used rather than merely painted.
  _stepArrival(p, local) {
    const g = p.group;
    const w = p.way;
    const D = p.dur;
    const end = w[w.length - 1];
    if (local < 0 || local > p.runTotal) {
      p.onStrip = false;
      g.visible = true;
      g.position.set(end.x, 0, end.z);
      g.rotation.set(0, end.yaw, 0);
      return;
    }
    let i = 0;
    let t = local;
    while (t > D[i]) {
      t -= D[i];
      i++;
    }
    const a = w[i];
    const b = w[i + 1];
    const u = t / D[i];
    g.visible = true;
    p.onStrip = i < 2;
    if (i === 0) {
      // The glide flattens itself over the last of the run. A straight line
      // down to the threshold ends with the nose still pointing at the ground
      // as the mains touch it, which is how a jet becomes a bulldozer.
      const e = 1 - Math.pow(1 - u, 1.6);
      g.position.set(lerp(a.x, b.x, u), a.y * (1 - e), lerp(a.z, b.z, u));
      g.rotation.set(
        lerp(0.15, -0.05, clamp((u - 0.72) / 0.28, 0, 1)),
        b.yaw,
        0,
      );
      return;
    }
    if (i === 1) {
      // Rollout decelerates, so distance is time's square root rather than time.
      const e = 1 - (1 - u) * (1 - u);
      g.position.set(lerp(a.x, b.x, e), 0, lerp(a.z, b.z, e));
      g.rotation.set(-0.05 * (1 - clamp(u * 3, 0, 1)), b.yaw, 0);
      return;
    }
    // Lead-in and taxi: the turn onto the taxiway and the straight run to stand
    // are both at a walk, and the heading swings across the corner with the
    // position so the jet never pivots on the spot.
    g.position.set(lerp(a.x, b.x, u), 0, lerp(a.z, b.z, u));
    g.rotation.set(0, lerp(a.yaw, b.yaw, u), 0);
  }

  setTowerEntryOpen(open, immediate = false) {
    this.apexTower.setEntryOpen(open, immediate);
    if (immediate && open) {
      this._towerDoorsReady = false;
      this._updateTowerDoors(0);
    }
  }

  // Four indexed panels, no per-frame allocations. The shared controller owns
  // the eased amounts; the collision hash changes only at the blocking threshold.
  _updateTowerDoors(dt) {
    const changed = this.apexTower.update(dt);
    if (!changed && this._towerDoorsReady) return;
    this._towerDoorsReady = true;
    const mechanisms = this.apexTowerMechanisms;
    for (let i = 0; i < this.apexTowerDoors.length; i++) {
      const definition = APEX_TOWER_DOORS[i];
      const state = this.apexTower.doors[i];
      const runtime = this.apexTowerDoors[i];
      runtime.panel.position.y = state.openAmt * APEX_TOWER.panelTravel;

      mechanisms.rotation.set(-state.openAmt * Math.PI * 6, 0, 0);
      mechanisms.quaternion.setFromEuler(mechanisms.rotation);
      mechanisms.position.set(
        definition.x,
        definition.height + 0.24,
        definition.z - 0.34,
      );
      mechanisms.scale.set(1, 1, 1);
      mechanisms.matrix.compose(
        mechanisms.position,
        mechanisms.quaternion,
        mechanisms.scale,
      );
      mechanisms.rollers.setMatrixAt(i, mechanisms.matrix);

      const panelBottom = 0.25 + runtime.panel.position.y;
      const length = Math.max(0.12, runtime.strutAnchorY - panelBottom);
      mechanisms.quaternion.identity();
      mechanisms.scale.set(1, length, 1);
      for (let j = 0; j < 2; j++) {
        const side = j === 0 ? -1 : 1;
        mechanisms.position.set(
          definition.x + side * (definition.width / 2 + 0.34),
          panelBottom + length / 2,
          definition.z - 0.62,
        );
        mechanisms.matrix.compose(
          mechanisms.position,
          mechanisms.quaternion,
          mechanisms.scale,
        );
        mechanisms.rods.setMatrixAt(i * 2 + j, mechanisms.matrix);
      }

      const statusColor =
        state.openAmt > 0.95
          ? 0x25e0ff
          : state.openAmt < 0.05
            ? 0xff334f
            : 0xffb020;
      if (statusColor !== runtime.statusColor) {
        mechanisms.color.setHex(statusColor).multiplyScalar(2.2);
        for (let j = 0; j < 2; j++) {
          const side = j === 0 ? -1 : 1;
          mechanisms.position.set(
            definition.x + side * (definition.width / 2 - 0.48),
            definition.height + 0.27,
            definition.z + 0.48,
          );
          mechanisms.scale.set(1, 1, 1);
          mechanisms.matrix.compose(
            mechanisms.position,
            mechanisms.quaternion,
            mechanisms.scale,
          );
          mechanisms.lamps.setMatrixAt(i * 2 + j, mechanisms.matrix);
          mechanisms.lamps.setColorAt(i * 2 + j, mechanisms.color);
        }
        mechanisms.lamps.instanceColor.needsUpdate = true;
        runtime.statusColor = statusColor;
      }
      syncTowerDoorCollider(this, state, runtime);
    }
    mechanisms.rollers.instanceMatrix.needsUpdate = true;
    mechanisms.rods.instanceMatrix.needsUpdate = true;
    mechanisms.lamps.instanceMatrix.needsUpdate = true;
  }

  // Gate leaves slide along the fence line; the collider only comes back once
  // they are mostly shut, so a car mid-crossing is never trapped by them.
  _updateAirfieldGates(dt) {
    for (const g of this.airfieldGates) {
      if (g.holdOpen > 0) g.holdOpen = Math.max(0, g.holdOpen - dt);
      const target = g.open || g.holdOpen > 0 ? 1 : 0;
      if (g.openAmt !== target) {
        const step = dt / 0.75;
        g.openAmt =
          target > g.openAmt
            ? Math.min(target, g.openAmt + step)
            : Math.max(target, g.openAmt - step);
        const z = g.leafClosed + g.openAmt * g.leafTravel;
        g.leafA.position.z = z;
        g.leafB.position.z = -z;
      }
      const blocking = g.openAmt < 0.55;
      // The bus gate keeps its collider whatever the leaves are doing: they
      // retract to let a service bus through, not to open the terminal to the
      // street. Only the bus names the tag and gets past it.
      if (blocking !== g.blocking && !g.busOnly) {
        g.blocking = blocking;
        if (blocking) this.addCollider(g.collider);
        else this.removeCollider(g.collider);
      }
    }
  }

  _updateParkourInspectionBays(dt) {
    for (const course of this.parkourCourses || []) {
      const bay = course.inspection;
      if (!bay || !bay.exitDoor) continue;
      const entryTarget = bay.entryOpen === false ? 0 : 1;
      const exitTarget = bay.exitOpen ? 1 : 0;
      const step = dt > 0 ? dt / 0.75 : 0;
      const nextEntry =
        entryTarget > bay.entryOpenAmt
          ? Math.min(1, bay.entryOpenAmt + step)
          : Math.max(0, bay.entryOpenAmt - step);
      const nextExit =
        exitTarget > bay.exitOpenAmt
          ? Math.min(1, bay.exitOpenAmt + step)
          : Math.max(0, bay.exitOpenAmt - step);
      if (nextEntry === bay.entryOpenAmt && nextExit === bay.exitOpenAmt)
        continue;
      bay.entryOpenAmt =
        nextEntry;
      bay.exitOpenAmt = nextExit;
      bay.openAmt = bay.exitOpenAmt;
      bay.entryDoor.position.y = 1.6 + bay.entryOpenAmt * 3.2;
      bay.exitDoor.position.y = 1.6 + bay.exitOpenAmt * 3.2;
      const blocked = bay.exitOpenAmt < 0.55;
      if (blocked !== bay.exitColliderActive) {
        bay.exitColliderActive = blocked;
        if (blocked) this.addCollider(bay.exitCollider);
        else this.removeCollider(bay.exitCollider);
      }
    }
  }

  /**
   * Snow lying on the ground, 0-1. Called every frame by the weather system;
   * it does nothing unless the amount actually moved, because the materials it
   * touches are shared by every chunk in the city.
   */
  setSnow(amount) {
    const a = clamp(amount || 0, 0, 1);
    if (Math.abs(a - this.snowTint) < 0.004) return;
    this.snowTint = a;
    // A dusting, not a snowfield: past about half white the tarmac reads as a
    // lit concrete slab and the lane paint disappears.
    const t = a * 0.52;
    for (const e of this.snowMats)
      e.mat.color.copy(e.base).lerp(this._snowCol, t);
  }

  updateSimulation(dt) {
    this._updateTowerDoors(dt);
    this._updateAirfieldGates(dt);
    this._updateParkourInspectionBays(dt);
  }

  update(dt, focus, sky, visualDt = dt) {
    this.updateSimulation(dt);
    if (focus) {
      this._focusX = focus.x;
      this._focusZ = focus.z;
    }
    this._time += visualDt;
    this._updateSignals(visualDt);
    this._updatePlanes(visualDt, focus);
    this._updateFlightBoards();
    this._flushBoardUploads();
    const night = sky.night;
    this.night = night;

    // Object.keys + a regex per facade every frame was steady-state garbage;
    // the style each key maps to never changes, so resolve it once.
    if (!this._facadeList) {
      this._facadeList = Object.entries(this.facadeMats).map(([key, mat]) => {
        const style = key.replace(/\d$/, "");
        return { mat, style, night: FACADE_NIGHT[style] ?? 0.85 };
      });
    }
    // The sun moves continuously, but these values are only visible after a
    // few thousandths of a night-cycle change. Material writes are GPU uniform
    // traffic, so keep the exact first-frame update and skip imperceptible
    // repeats while the car is catching up after a hitch.
    if (
      this._lastMaterialNight === null ||
      Math.abs(night - this._lastMaterialNight) >= 0.003
    ) {
      for (const f of this._facadeList) {
        const mat = f.mat;
        mat.emissiveIntensity = night * 1.15;
        // Albedo is authored for noon and dimmed to the style's night value, so
        // glass towers keep their daylight tone without turning into black slabs.
        mat.color.setScalar(1 - (1 - f.night) * night);
        mat.envMapIntensity =
          (f.style === "glass" ? 1.3 : 0.4) * (1 - night * 0.35);
      }
      this.mats.storefront.emissiveIntensity = night * 1.5;
      this.mats.lampHead.emissiveIntensity = 0.15 + night * 5.0;
      this.mats.pool.opacity = clamp(night * 0.55, 0, 0.55);
      this.poolMesh.visible = night > 0.06;
      this.lampPoints.material.opacity = clamp(night * 0.9, 0, 0.9);
      this.lampPoints.visible = night > 0.06;
      this.mats.billboard.color.setScalar(1 - night * 0.35);

      // Damp night asphalt: sharper reflections of lamps and neon.
      this.mats.asphalt.roughness = 0.94 - night * 0.2;
      this.mats.asphalt.metalness = 0.02 + night * 0.14;
      this.mats.concrete.roughness = 0.9 - night * 0.08;
      this._lastMaterialNight = night;
    }
    this._fillGlowPool(night, focus, visualDt);

    this.waterMat.uniforms.time.value = this._time;
    this.waterMat.uniforms.night.value = night;
    this.waterMat.uniforms.sunDir.value.copy(sky.sunDir);
    this.waterMat.uniforms.sunColor.value.copy(sky.uniforms.sunColor.value);
    this.waterMat.uniforms.horizon.value.copy(sky.uniforms.horizonColor.value);

    this.dealerTurntable.rotation.y += visualDt * 0.22;

    this._lampTimer -= visualDt;
    if (this._lampTimer <= 0) {
      this._lampTimer = 0.35;
      if (night > 0.2 && focus) {
        // Nearest four lamps, picked out of a coarse grid. Scanning every lamp
        // in the city and sorting the hits allocated a fresh array plus one
        // object per candidate, several hundred times a second.
        if (!this._lampGrid) {
          this._lampGrid = new Map();
          for (const p of this.lampPositions) {
            const key = lampCellKey(
              Math.floor(p.x / LAMP_CELL),
              Math.floor(p.z / LAMP_CELL),
            );
            const cell = this._lampGrid.get(key);
            if (cell) cell.push(p);
            else this._lampGrid.set(key, [p]);
          }
          this._lampNear = [];
          for (let i = 0; i < this.lampLights.length; i++)
            this._lampNear.push({ d2: Infinity, p: null });
        }
        const near = this._lampNear;
        const n = near.length;
        for (let i = 0; i < n; i++) {
          near[i].d2 = Infinity;
          near[i].p = null;
        }
        const cx = Math.floor(focus.x / LAMP_CELL),
          cz = Math.floor(focus.z / LAMP_CELL);
        for (let ix = cx - 1; ix <= cx + 1; ix++) {
          for (let iz = cz - 1; iz <= cz + 1; iz++) {
            const cell = this._lampGrid.get(lampCellKey(ix, iz));
            if (!cell) continue;
            for (const p of cell) {
              const dx = p.x - focus.x,
                dz = p.z - focus.z;
              const d2 = dx * dx + dz * dz;
              if (d2 >= LAMP_RADIUS2 || d2 >= near[n - 1].d2) continue;
              let k = n - 1;
              while (k > 0 && near[k - 1].d2 > d2) k--;
              for (let j = n - 1; j > k; j--) {
                near[j].d2 = near[j - 1].d2;
                near[j].p = near[j - 1].p;
              }
              near[k].d2 = d2;
              near[k].p = p;
            }
          }
        }
        for (let i = 0; i < n; i++) {
          const l = this.lampLights[i];
          const hit = near[i];
          if (hit.p) {
            l.position.set(hit.p.x, 1.15, hit.p.z);
            l.intensity = 16 * night;
          } else {
            l.intensity = 0;
          }
        }
      } else {
        // The pool keeps its four lights in the render list all day: hiding them
        // at dawn changed the light count and rebuilt every lit material.
        for (const l of this.lampLights) l.intensity = 0;
      }
    }
  }

  // Settle the visible light set before the boot shader warm-up. three.js keys
  // every material program by the number of visible lights, and the landmark
  // fixtures are only parked (made invisible) by the first _fillGlowPool call
  // inside update(). Compiling while they still counted as visible linked the
  // parked light count nowhere, so the first rendered frame had to link every
  // lit material again — a multi-second freeze on slow GPUs.
  primeLightState(night, focus) {
    this._fillGlowPool(night, focus, 0);
  }

  // Landmark fixtures no longer switch on at dusk. Their own lights stay parked
  // out of the render list for the whole session and the pooled glow lights — a
  // constant count, so no shader rebuild — stand in for the nearest ones.
  _fillGlowPool(night, focus, dt = 1 / 60) {
    const pool = this.glowLights;
    if (!pool || !pool.length) return;
    const spots = this.landmarkLights;
    if (this._parkedCount !== spots.length) {
      for (let i = 0; i < spots.length; i++) {
        spots[i].light.visible = false;
        spots[i].light.intensity = 0;
      }
      this._parkedCount = spots.length;
      this._glowNear = null;
      this._glowTimer = 0;
    }
    // Landmark lights are static, so index them once and query only the cells
    // around the driver. The old night path scanned every fixture every 100 ms;
    // that periodic city-wide scan was a visible CPU hitch on slower machines.
    if (!this._glowGrid || this._glowGridSource !== spots) {
      this._glowGrid = new Map();
      for (const e of spots) {
        const p = e.light.position;
        const key = lampCellKey(
          Math.floor(p.x / LAMP_CELL),
          Math.floor(p.z / LAMP_CELL),
        );
        const cell = this._glowGrid.get(key);
        if (cell) cell.push(e);
        else this._glowGrid.set(key, [e]);
      }
      this._glowGridSource = spots;
    }
    const on = clamp(night * 1.15, 0, 1);
    const n = pool.length;
    let near = this._glowNear;
    if (!near || near.length !== n) {
      near = this._glowNear = [];
      for (let i = 0; i < n; i++) near.push({ d2: Infinity, e: null, base: 0 });
      this._glowTimer = 0;
    }

    // Selection is a local grid query, not a city-wide scan. Ten hertz keeps
    // a moving driver's nearest fixtures fresh; low quality and adaptive relief
    // spend that small local query less often before any render-scale reduction.
    const step = Number.isFinite(dt) ? Math.max(0, dt) : 1 / 60;
    this._glowTimer -= step;
    if (!focus || on <= 0.02) {
      for (let i = 0; i < n; i++) near[i].base = 0;
    } else if (this._glowTimer <= 0) {
      const relief = clamp(
        Math.round(Number(this.performanceRelief) || 0),
        0,
        4,
      );
      this._glowTimer =
        (this.quality === "low" ? 0.2 : 0.1) * (1 + relief * 0.5);
      for (let i = 0; i < n; i++) {
        near[i].d2 = Infinity;
        near[i].e = null;
        near[i].base = 0;
      }
      const cx = Math.floor(focus.x / LAMP_CELL);
      const cz = Math.floor(focus.z / LAMP_CELL);
      // 160 m selection radius over 60 m cells: seven cells in each direction
      // fully cover the same radius without touching distant fixtures.
      for (let ix = cx - 3; ix <= cx + 3; ix++) {
        for (let iz = cz - 3; iz <= cz + 3; iz++) {
          const cell = this._glowGrid.get(lampCellKey(ix, iz));
          if (!cell) continue;
          for (const e of cell) {
            const p = e.light.position;
            const dx = p.x - focus.x;
            const dz = p.z - focus.z;
            const dy = p.y - 8;
            const d2 = dx * dx + dz * dz + dy * dy;
            if (d2 > 25600 || d2 >= near[n - 1].d2) continue;
            let k = n - 1;
            while (k > 0 && near[k - 1].d2 > d2) k--;
            for (let j = n - 1; j > k; j--) {
              near[j].d2 = near[j - 1].d2;
              near[j].e = e;
              near[j].base = e.base;
            }
            near[k].d2 = d2;
            near[k].e = e;
            near[k].base = e.base;
          }
        }
      }
    }

    // Ease the visible hand-off between fixtures and the dusk fade. The target
    // changes at the selection cadence, but every visible property settles each
    // frame without allocating or changing the number of lights in the shader.
    const blend = 1 - Math.exp(-8 * step);
    for (let i = 0; i < n; i++) {
      const l = pool[i];
      const hit = near[i].e;
      if (hit) {
        const src = hit.light;
        l.color.lerp(src.color, blend);
        l.distance = lerp(l.distance, src.distance, blend);
        l.decay = lerp(l.decay, src.decay, blend);
        l.position.lerp(src.position, blend);
      }
      l.intensity = lerp(l.intensity, near[i].base * on, blend);
    }
  }
}
