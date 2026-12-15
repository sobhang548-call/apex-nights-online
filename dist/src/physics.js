// Fixed-step prop physics: simulates lightweight street furniture near active
// vehicles and updates its instanced meshes without owning car driving physics.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { mulberry32, clamp } from "./util.js";

const GRAVITY = 26;
const ACTIVE_RADIUS = 300;
const FIXED_STEP = 1 / 90;
const MAX_STEPS = 4;

const _r = new THREE.Vector3();
const _vp = new THREE.Vector3();
const _dq = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _unit = new THREE.Vector3(1, 1, 1);

function coloredGeometry(parts) {
  const geos = parts.map(({ geo, color }) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    const c = new THREE.Color(color);
    for (let i = 0; i < n; i++) {
      arr[i * 3] = c.r;
      arr[i * 3 + 1] = c.g;
      arr[i * 3 + 2] = c.b;
    }
    g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
    if (g.attributes.uv) g.deleteAttribute("uv");
    return g;
  });
  const merged = mergeGeometries(geos, false);
  geos.forEach((g) => g.dispose());
  return merged;
}

function box(w, h, d, x, y, z, color) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return { geo: g, color };
}

function cyl(rt, rb, h, seg, x, y, z, color, rot) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  if (rot) g[rot.fn](rot.a);
  g.translate(x, y, z);
  return { geo: g, color };
}

function buildPropTypes() {
  const types = {};

  // Traffic cone
  types.cone = {
    half: [0.24, 0.35, 0.24],
    mass: 2.2,
    rest: 0.09,
    friction: 0.5,
    geo: coloredGeometry([
      box(0.48, 0.07, 0.48, 0, -0.315, 0, 0x15171a),
      cyl(0.045, 0.2, 0.62, 10, 0, 0.03, 0, 0xff6a12),
      cyl(0.135, 0.168, 0.12, 10, 0, -0.03, 0, 0xeef1f3),
    ]),
  };

  // construction barrel
  types.barrel = {
    half: [0.31, 0.52, 0.31],
    mass: 11,
    rest: 0.12,
    friction: 0.45,
    geo: coloredGeometry([
      cyl(0.3, 0.26, 1.0, 12, 0, 0, 0, 0xe2621a),
      cyl(0.312, 0.302, 0.13, 12, 0, -0.16, 0, 0xf2f4f6),
      cyl(0.316, 0.308, 0.13, 12, 0, 0.2, 0, 0xf2f4f6),
      cyl(0.31, 0.31, 0.06, 12, 0, 0.49, 0, 0x24272b),
      cyl(0.33, 0.33, 0.06, 12, 0, -0.49, 0, 0x24272b),
    ]),
  };

  // roadworks barrier
  types.barrier = {
    half: [0.9, 0.52, 0.32],
    mass: 15,
    rest: 0.07,
    friction: 0.62,
    geo: coloredGeometry([
      box(1.8, 0.34, 0.07, 0, 0.2, 0, 0xe8e8e4),
      box(0.22, 0.36, 0.075, -0.62, 0.2, 0, 0xc2261f),
      box(0.22, 0.36, 0.075, -0.2, 0.2, 0, 0xc2261f),
      box(0.22, 0.36, 0.075, 0.22, 0.2, 0, 0xc2261f),
      box(0.22, 0.36, 0.075, 0.64, 0.2, 0, 0xc2261f),
      box(0.09, 0.72, 0.5, -0.82, -0.16, 0, 0x3a3f45),
      box(0.09, 0.72, 0.5, 0.82, -0.16, 0, 0x3a3f45),
      box(0.16, 0.09, 0.72, -0.82, -0.48, 0, 0x2a2e33),
      box(0.16, 0.09, 0.72, 0.82, -0.48, 0, 0x2a2e33),
    ]),
  };

  // street bin
  types.bin = {
    half: [0.33, 0.55, 0.33],
    mass: 7,
    rest: 0.08,
    friction: 0.66,
    geo: coloredGeometry([
      cyl(0.3, 0.26, 0.95, 10, 0, -0.03, 0, 0x2f4b3c),
      cyl(0.33, 0.315, 0.09, 10, 0, 0.47, 0, 0x24292c),
      cyl(0.305, 0.27, 0.07, 10, 0, -0.4, 0, 0x20262a),
      box(0.1, 0.1, 0.06, 0, 0.56, 0, 0x111417),
    ]),
  };

  // wooden crate
  types.crate = {
    half: [0.4, 0.4, 0.4],
    mass: 16,
    rest: 0.05,
    friction: 0.68,
    geo: coloredGeometry([
      box(0.8, 0.8, 0.8, 0, 0, 0, 0x7a5a3c),
      box(0.06, 0.84, 0.06, -0.37, 0, -0.37, 0x4a3524),
      box(0.06, 0.84, 0.06, 0.37, 0, -0.37, 0x4a3524),
      box(0.06, 0.84, 0.06, -0.37, 0, 0.37, 0x4a3524),
      box(0.06, 0.84, 0.06, 0.37, 0, 0.37, 0x4a3524),
      box(0.84, 0.06, 0.06, 0, 0.36, 0.37, 0x4a3524),
      box(0.84, 0.06, 0.06, 0, -0.36, 0.37, 0x4a3524),
    ]),
  };

  // wooden pallet
  types.pallet = {
    half: [0.6, 0.1, 0.45],
    mass: 6,
    rest: 0.04,
    friction: 0.7,
    geo: coloredGeometry([
      box(1.2, 0.05, 0.16, 0, 0.05, -0.36, 0x8a6a48),
      box(1.2, 0.05, 0.16, 0, 0.05, -0.18, 0x8a6a48),
      box(1.2, 0.05, 0.16, 0, 0.05, 0, 0x8a6a48),
      box(1.2, 0.05, 0.16, 0, 0.05, 0.18, 0x8a6a48),
      box(1.2, 0.05, 0.16, 0, 0.05, 0.36, 0x8a6a48),
      box(1.2, 0.05, 0.18, 0, -0.065, -0.36, 0x6d5236),
      box(1.2, 0.05, 0.18, 0, -0.065, 0.36, 0x6d5236),
      box(0.18, 0.11, 0.18, -0.5, -0.005, 0, 0x5f472e),
      box(0.18, 0.11, 0.18, 0, -0.005, 0, 0x5f472e),
      box(0.18, 0.11, 0.18, 0.5, -0.005, 0, 0x5f472e),
    ]),
  };

  // A-frame sidewalk sign
  types.board = {
    half: [0.38, 0.52, 0.3],
    mass: 5,
    rest: 0.08,
    friction: 0.52,
    geo: coloredGeometry([
      (() => {
        const g = new THREE.BoxGeometry(0.72, 0.94, 0.035);
        g.rotateX(0.22);
        g.translate(0, 0.01, -0.12);
        return { geo: g, color: 0xe8e2d4 };
      })(),
      (() => {
        const g = new THREE.BoxGeometry(0.72, 0.94, 0.035);
        g.rotateX(-0.22);
        g.translate(0, 0.01, 0.12);
        return { geo: g, color: 0xe8e2d4 };
      })(),
      box(0.74, 0.08, 0.42, 0, 0.48, 0, 0x202326),
      box(0.5, 0.06, 0.05, 0, 0.06, -0.24, 0x202326),
    ]),
  };

  // loose tyre
  types.tire = {
    half: [0.4, 0.12, 0.4],
    mass: 6,
    rest: 0.18,
    friction: 0.5,
    geo: coloredGeometry([
      (() => {
        const g = new THREE.TorusGeometry(0.28, 0.11, 8, 16);
        g.rotateX(-Math.PI / 2);
        return { geo: g, color: 0x17181a };
      })(),
      cyl(0.12, 0.12, 0.11, 10, 0, 0, 0, 0x3b4046),
    ]),
  };

  for (const key of Object.keys(types)) {
    types[key].geo.computeBoundingSphere();
  }
  return types;
}

class RigidBody {
  constructor(type, spawn, slot, rnd) {
    this.half = new THREE.Vector3(type.half[0], type.half[1], type.half[2]);
    this.pos = new THREE.Vector3(spawn.x, this.half.y, spawn.z);
    this.vel = new THREE.Vector3();
    this.quat = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      spawn.yaw ?? rnd() * Math.PI * 2,
    );
    this.angVel = new THREE.Vector3();
    this.mass = type.mass;
    this.invMass = 1 / type.mass;
    const h = this.half;
    this.invI = 1 / (type.mass * (h.x * h.x + h.y * h.y + h.z * h.z) * 0.35);
    this.rest = type.rest;
    this.friction = type.friction;
    this.radius = Math.sqrt(h.x * h.x + h.y * h.y + h.z * h.z);
    this.span = Math.max(h.x, h.z);
    this.slot = slot;
    this.sleeping = true;
    this.sleepTimer = 0;
    this.hitCooldown = 0;
    this.grounded = true;
  }

  writeMatrix(m) {
    m.compose(this.pos, this.quat, _unit);
  }

  integrate(h, world) {
    this.dirty = true;
    this.hitCooldown = Math.max(0, this.hitCooldown - h);
    this.vel.y -= GRAVITY * h;
    this.vel.multiplyScalar(1 - 0.08 * h);
    this.pos.addScaledVector(this.vel, h);

    if (this.angVel.lengthSq() > 1e-6) {
      _dq.set(this.angVel.x, this.angVel.y, this.angVel.z, 0);
      _dq.multiply(this.quat);
      this.quat.x += 0.5 * h * _dq.x;
      this.quat.y += 0.5 * h * _dq.y;
      this.quat.z += 0.5 * h * _dq.z;
      this.quat.w += 0.5 * h * _dq.w;
      this.quat.normalize();
    }
    this.angVel.multiplyScalar(1 - 1.4 * h);

    this.grounded = this._ground(h);

    // static city geometry
    const p = { x: this.pos.x, z: this.pos.z };
    const v = { x: this.vel.x, z: this.vel.z };
    const hit = world.collideCircle(p, this.span * 0.88, v);
    if (hit) {
      this.pos.x = p.x;
      this.pos.z = p.z;
      this.vel.x = v.x;
      this.vel.z = v.z;
      if (hit.impact > 3) {
        this.angVel.x += this.vel.z * 0.18 * 0.3;
        this.angVel.z -= this.vel.x * 0.18 * 0.3;
      }
    } else {
      this.pos.x = p.x;
      this.pos.z = p.z;
    }

    // hard clamps so nothing escapes the world
    this.vel.clampLength(0, 40);
    this.angVel.clampLength(0, 24);

    const linSq = this.vel.lengthSq();
    const angSq = this.angVel.lengthSq();
    if (this.grounded && linSq < 0.05 && angSq < 0.16) {
      this.sleepTimer += h;
      if (this.sleepTimer > 0.8) {
        this.sleeping = true;
        this.vel.set(0, 0, 0);
        this.angVel.set(0, 0, 0);
      }
    } else {
      this.sleepTimer = 0;
    }
  }

  _ground(h) {
    const half = this.half;
    let grounded = false;
    for (let sx = -1; sx <= 1; sx += 2) {
      for (let sy = -1; sy <= 1; sy += 2) {
        for (let sz = -1; sz <= 1; sz += 2) {
          _r.set(sx * half.x, sy * half.y, sz * half.z).applyQuaternion(
            this.quat,
          );
          const worldY = this.pos.y + _r.y;
          if (worldY >= 0) continue;
          grounded = true;
          this.pos.y -= worldY * 0.62;

          _vp.copy(this.angVel).cross(_r).add(this.vel);
          const vn = _vp.y;
          if (vn >= 0) continue;

          const rnx = _r.z;
          const rnz = -_r.x;
          const denom = this.invMass + this.invI * (rnx * rnx + rnz * rnz);
          const j = (-(1 + this.rest) * vn) / denom;
          this.vel.y += j * this.invMass;
          this.angVel.x += this.invI * rnx * j;
          this.angVel.z += this.invI * rnz * j;

          const vt = Math.hypot(_vp.x, _vp.z);
          if (vt > 1e-4) {
            const tx = -_vp.x / vt;
            const tz = -_vp.z / vt;
            const cx = _r.y * tz;
            const cy = _r.z * tx - _r.x * tz;
            const cz = -_r.y * tx;
            const denomT =
              this.invMass + this.invI * (cx * cx + cy * cy + cz * cz);
            const jt = Math.min(this.friction * j, vt / denomT);
            this.vel.x += jt * this.invMass * tx;
            this.vel.z += jt * this.invMass * tz;
            this.angVel.x += this.invI * cx * jt;
            this.angVel.y += this.invI * cy * jt;
            this.angVel.z += this.invI * cz * jt;
          }
        }
      }
    }

    if (grounded) {
      // On the tarmac a prop should skid a short way and lie flat. The old
      // damping let a crate slide and tumble for seconds after one brush.
      const damp = Math.exp(-3.4 * h);
      this.vel.x *= damp;
      this.vel.z *= damp;
      this.angVel.multiplyScalar(Math.exp(-6 * h));
      if (this.vel.y > 0 && this.vel.y < 0.45) this.vel.y = 0;
      if (this.pos.y < this.half.y * 0.5) this.pos.y = this.half.y * 0.5;
    }
    return grounded;
  }
}

export class PhysicsWorld {
  constructor(scene, world, effects = null) {
    this.scene = scene;
    this.world = world;
    this.effects = effects;
    this.rnd = mulberry32(1337);
    this.bodies = [];
    this.types = buildPropTypes();
    this.meshes = {};

    const counts = {};
    for (const p of world.props || [])
      counts[p.type] = (counts[p.type] || 0) + 1;
    for (const key of Object.keys(counts)) {
      const mesh = new THREE.InstancedMesh(
        this.types[key].geo,
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.72,
          metalness: 0.08,
        }),
        counts[key],
      );
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      scene.add(mesh);
      this.meshes[key] = { mesh, next: 0 };
    }

    for (const p of world.props || []) {
      const type = this.types[p.type];
      const slot = this.meshes[p.type];
      if (!type || !slot) continue;
      const body = new RigidBody(type, p, slot.next++, this.rnd);
      body.type = p.type;
      this.bodies.push(body);
      body.writeMatrix(_m);
      slot.mesh.setMatrixAt(body.slot, _m);
    }
    for (const key of Object.keys(this.meshes)) {
      this.meshes[key].mesh.instanceMatrix.needsUpdate = true;
    }
  }

  get hasMovingProps() {
    return !!this._dirtyTypes?.size;
  }

  // A frame's worth of drivers is around sixty entries, and rebuilding them from
  // scratch every step put sixty fresh objects plus an array on the young
  // generation 60 times a second — enough allocation pressure to make the
  // collector pause in the middle of a drive. The entries are fixed-shape and
  // only read inside update(), so they are filled in place from a grow-only pool.
  _vehicles(player, traffic, extra) {
    const pool = this._vehPool || (this._vehPool = []);
    const list = this._vehList || (this._vehList = []);
    list.length = 0;
    let slot = 0;
    const push = (v, halfL, halfW) => {
      if (!v || !v.pos) return;
      let o = pool[slot];
      if (!o)
        pool.push(
          (o = {
            ref: null,
            x: 0,
            z: 0,
            yaw: 0,
            sy: 0,
            cy: 0,
            vx: 0,
            vz: 0,
            speed: 0,
            halfL: 0,
            halfW: 0,
          }),
        );
      slot++;
      const yaw = v.yaw ?? 0;
      const sy = Math.sin(yaw);
      const cy = Math.cos(yaw);
      let vx = 0;
      let vz = 0;
      if (typeof v.vLong === "number") {
        vx = sy * v.vLong + cy * (v.vLat || 0);
        vz = cy * v.vLong - sy * (v.vLat || 0);
      } else if (typeof v.speed === "number") {
        vx = sy * v.speed;
        vz = cy * v.speed;
      }
      if (v.knock) {
        vx += v.knock.vx;
        vz += v.knock.vz;
      }
      o.ref = v;
      o.x = v.pos.x;
      o.z = v.pos.z;
      o.yaw = yaw;
      o.sy = sy;
      o.cy = cy;
      o.vx = vx;
      o.vz = vz;
      o.speed = Math.sqrt(vx * vx + vz * vz);
      o.halfL = halfL;
      o.halfW = halfW;
      list.push(o);
    };
    if (player && player.pos) {
      const sh = player.def?.shape;
      push(player, (sh?.length ?? 4.4) / 2, (sh?.width ?? 1.9) / 2);
    }
    if (traffic && traffic.cars) {
      for (const c of traffic.cars)
        push(c, (c.length ?? 4.4) / 2, c.halfWidth ?? 1.05);
    }
    if (extra) {
      for (const v of extra) {
        if (!v || !v.pos) continue;
        const sh = v.def?.shape;
        push(v, (sh?.length ?? 4.4) / 2, (sh?.width ?? 1.9) / 2);
      }
    }
    return list;
  }

  update(dt, player, traffic = null, extraVehicles = null) {
    if (!player || !this.bodies.length) return 0;
    const step = Math.min(dt, 0.05);
    const vehicles = this._vehicles(player, traffic, extraVehicles);
    let impact = 0;

    // Prop culling walks every body in the city, so it runs five times a second
    // instead of every frame: at 90 m/s the driver moves ~14 m in that window,
    // far inside the 300 m radius, and nothing about a sleeping prop changes.
    this._cullTimer = (this._cullTimer || 0) - dt;
    if (this._cullTimer <= 0) {
      this._cullTimer = 0.2;
      const near = this._near || (this._near = []);
      near.length = 0;
      for (const body of this.bodies) {
        const dx = body.pos.x - player.pos.x;
        const dz = body.pos.z - player.pos.z;
        if (dx * dx + dz * dz < ACTIVE_RADIUS * ACTIVE_RADIUS) {
          near.push(body);
          if (body.sleeping) {
            for (const v of vehicles) {
              if (v.speed < 3) continue;
              const d = Math.hypot(body.pos.x - v.x, body.pos.z - v.z);
              if (d < v.halfL + body.span + 5) {
                body.sleeping = false;
                body.sleepTimer = 0;
                break;
              }
            }
          }
        } else if (!body.sleeping) {
          body.sleeping = true;
          body.vel.set(0, 0, 0);
          body.angVel.set(0, 0, 0);
        }
      }
    }
    const near = this._near;

    const steps = clamp(Math.ceil(step / FIXED_STEP), 1, MAX_STEPS);
    const h = step / steps;
    for (let s = 0; s < steps; s++) {
      for (const body of near) {
        if (!body.sleeping) body.integrate(h, this.world);
      }
    }

    // vehicles
    // Only drivers that are actually rolling can put a crate in motion, and the
    // sweep is bodies x vehicles over the whole active radius — the parked half
    // of the traffic was tested 148 times a frame to answer "no" every time.
    const movers = this._movers || (this._movers = []);
    movers.length = 0;
    for (const v of vehicles) if (v.speed >= 1.5) movers.push(v);
    for (const body of near) {
      for (const v of movers) {
        const dx = body.pos.x - v.x;
        const dz = body.pos.z - v.z;
        const sy = v.sy;
        const cy = v.cy;
        const u = dx * sy + dz * cy;
        const w = dx * cy - dz * sy;
        const rXZ = body.span * 0.85;
        const hL = v.halfL + rXZ;
        const hW = v.halfW + rXZ;
        if (Math.abs(u) > hL || Math.abs(w) > hW) continue;

        const penU = hL - Math.abs(u);
        const penW = hW - Math.abs(w);
        let nx;
        let nz;
        let pen;
        if (penU < penW) {
          const sgn = u >= 0 ? 1 : -1;
          nx = sy * sgn;
          nz = cy * sgn;
          pen = penU;
        } else {
          const sgn = w >= 0 ? 1 : -1;
          nx = cy * sgn;
          nz = -sy * sgn;
          pen = penW;
        }

        body.pos.x += nx * (pen + 0.02);
        body.pos.z += nz * (pen + 0.02);
        body.sleeping = false;
        body.sleepTimer = 0;
        body.grounded = false;

        const closing = v.vx * nx + v.vz * nz;
        if (closing < -1.5) continue;

        // A shove, not a launch: the old numbers threw a crate at walking-car
        // speed with metres of hop and a fast tumble, so every brush looked like
        // a wreck and the prop bounced back across the lane for seconds.
        const power = Math.max(1.2, v.speed * 0.3 + closing * 0.14);
        body.vel.x =
          nx * power * 0.55 + v.vx * 0.14 + (this.rnd() - 0.5) * power * 0.1;
        body.vel.z =
          nz * power * 0.55 + v.vz * 0.14 + (this.rnd() - 0.5) * power * 0.1;
        body.vel.y = Math.max(
          body.vel.y,
          Math.min(1.5, 0.18 + v.speed * 0.035),
        );
        body.angVel.set(
          (this.rnd() - 0.5) * (0.5 + v.speed * 0.07),
          (this.rnd() - 0.5) * 1.4,
          (this.rnd() - 0.5) * (0.5 + v.speed * 0.07),
        );

        const heavy = body.mass > 12;
        const force = power * clamp(body.mass / 9, 0.5, 1.7);
        impact = Math.max(impact, force * (body.mass > 10 ? 1 : 0.35));

        if (body.hitCooldown <= 0 && v.speed > 6) {
          body.hitCooldown = 0.4;
          if (v.ref.isPlayer) {
            // The car barely notices street furniture. Any real scrub shows up as
            // a jolt through the whole body, and a box is not worth one.
            v.ref.vLong *= heavy ? 0.95 : 0.99;
            v.ref.vLat *= 0.985;
            if (heavy && v.ref.fuel != null)
              v.ref.fuel = Math.max(0, v.ref.fuel - 0.6);
            // Street furniture is meant to be brushed aside: a cone or crate
            // never costs condition, so small knocks cannot wreck the car.
            if (this.effects && v.speed > 9) {
              this.effects.sparkBurst(
                body.pos.x,
                0.8,
                body.pos.z,
                heavy ? 12 : 6,
                -nx,
                -nz,
                1.0,
              );
            }
            if (v.ref.audio && v.speed > 13)
              v.ref.audio.crash(clamp(v.speed / 90, 0.12, 0.5));
          } else if (typeof v.ref.speed === "number") {
            v.ref.speed *= heavy ? 0.84 : 0.94;
          } else if (typeof v.ref.vLong === "number") {
            // A rival or a split guest is a full vehicle model, not a traffic
            // scalar, so it loses speed through the same channel it gains it.
            // Without this arm a car bulldozing a crate row kept full throttle,
            // which is exactly what reads as a car with no body on it.
            v.ref.vLong *= heavy ? 0.9 : 0.985;
            if (typeof v.ref.vLat === "number") v.ref.vLat *= 0.98;
          }
        }
        break;
      }
    }

    // prop vs prop
    // A pair of sleeping props has nothing to resolve, and every pair is visited
    // once whichever member starts the loop — so only the awake bodies need to
    // open the inner sweep. Most of the street furniture is asleep.
    for (let i = 0; i < near.length; i++) {
      const a = near[i];
      if (a.sleeping) continue;
      for (let j = 0; j < near.length; j++) {
        if (j === i) continue;
        const b = near[j];
        // Two awake bodies are still only met once, from the lower index.
        if (j < i && !b.sleeping) continue;
        const dx = b.pos.x - a.pos.x;
        const dz = b.pos.z - a.pos.z;
        const rsum = a.span + b.span;
        if (Math.abs(dx) > rsum || Math.abs(dz) > rsum) continue;
        const d2 = dx * dx + dz * dz;
        if (d2 > rsum * rsum || d2 < 1e-6) continue;
        const d = Math.sqrt(d2);
        const nx = dx / d;
        const nz = dz / d;
        const pen = rsum - d;
        const totalInv = a.invMass + b.invMass;
        a.pos.x -= nx * pen * (a.invMass / totalInv);
        a.pos.z -= nz * pen * (a.invMass / totalInv);
        b.pos.x += nx * pen * (b.invMass / totalInv);
        b.pos.z += nz * pen * (b.invMass / totalInv);

        const rvn = (b.vel.x - a.vel.x) * nx + (b.vel.z - a.vel.z) * nz;
        a.sleeping = false;
        b.sleeping = false;
        a.sleepTimer = 0;
        b.sleepTimer = 0;
        if (rvn < 0) {
          const jimp = (-1.15 * rvn) / totalInv;
          a.vel.x -= nx * jimp * a.invMass;
          a.vel.z -= nz * jimp * a.invMass;
          b.vel.x += nx * jimp * b.invMass;
          b.vel.z += nz * jimp * b.invMass;
          a.angVel.y += (this.rnd() - 0.5) * 1.4;
          b.angVel.y += (this.rnd() - 0.5) * 1.4;
        }
      }
    }

    const dirtyTypes = this._dirtyTypes || (this._dirtyTypes = new Set());
    dirtyTypes.clear();
    for (const body of near) {
      if (body.sleeping && !body.dirty) continue;
      body.writeMatrix(_m);
      const slot = this.meshes[body.type];
      if (slot) {
        slot.mesh.setMatrixAt(body.slot, _m);
        dirtyTypes.add(body.type);
      }
      body.dirty = false;
    }
    for (const key of dirtyTypes) {
      this.meshes[key].mesh.instanceMatrix.needsUpdate = true;
    }
    return impact;
  }

  reset() {
    for (const body of this.bodies) {
      body.sleeping = true;
      body.vel.set(0, 0, 0);
      body.angVel.set(0, 0, 0);
    }
  }

  dispose() {
    for (const key of Object.keys(this.meshes)) {
      const { mesh } = this.meshes[key];
      this.scene.remove(mesh);
      mesh.material.dispose();
      mesh.dispose();
    }
    for (const key of Object.keys(this.types)) this.types[key].geo.dispose();
    this.meshes = {};
    this.bodies.length = 0;
  }
}
