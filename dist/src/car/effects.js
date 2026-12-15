// Module responsibility: vehicle and world visual effects.
import * as THREE from "three";
import { POINT_SCALE } from "../util.js";

function spriteTexture(inner, outer, soft = true) {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(32, 32, soft ? 2 : 12, 32, 32, 31);
  grad.addColorStop(0, inner);
  grad.addColorStop(0.55, outer);
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Tall soft streak used for windscreen droplets (built once).
function streakTexture() {
  const c = document.createElement("canvas");
  c.width = 32;
  c.height = 64;
  const g = c.getContext("2d");
  const grad = g.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0, "rgba(220,235,255,0)");
  grad.addColorStop(0.4, "rgba(220,235,255,0.85)");
  grad.addColorStop(1, "rgba(220,235,255,0)");
  g.fillStyle = grad;
  g.fillRect(11, 0, 10, 64);
  const grad2 = g.createRadialGradient(16, 46, 1, 16, 46, 8);
  grad2.addColorStop(0, "rgba(235,245,255,0.95)");
  grad2.addColorStop(1, "rgba(235,245,255,0)");
  g.fillStyle = grad2;
  g.beginPath();
  g.arc(16, 46, 8, 0, Math.PI * 2);
  g.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function skidTexture() {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const g = c.getContext("2d");
  const grad = g.createLinearGradient(0, 0, 64, 0);
  grad.addColorStop(0, "rgba(255,255,255,0)");
  grad.addColorStop(0.22, "rgba(255,255,255,0.9)");
  grad.addColorStop(0.78, "rgba(255,255,255,0.9)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  g.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 90; i++) {
    g.fillStyle = `rgba(0,0,0,${Math.random() * 0.35})`;
    g.fillRect(
      Math.random() * 64,
      Math.random() * 64,
      2 + Math.random() * 4,
      1 + Math.random() * 2,
    );
  }
  const tex = new THREE.CanvasTexture(c);
  return tex;
}

function skidGeometry() {
  const g = new THREE.BufferGeometry();
  g.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(
      [-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5],
      3,
    ),
  );
  g.setAttribute(
    "uv",
    new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2),
  );
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.computeVertexNormals();
  return g;
}

const PARTICLE_VERT = `
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3 aColor;
  uniform float uScale;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vAlpha = aAlpha;
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = max(1.0, aSize * uScale * (420.0 / max(1.0, -mv.z)));
    gl_Position = projectionMatrix * mv;
  }
`;

const PARTICLE_FRAG = `
  uniform sampler2D uMap;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vec4 t = texture2D(uMap, gl_PointCoord);
    float a = t.a * vAlpha;
    if (a < 0.01) discard;
    gl_FragColor = vec4(vColor * t.rgb, a);
  }
`;

// kind 0 = quick fade (embers/sparks), 1 = soft lingering puff (smoke/dust/spray).
class ParticlePool {
  constructor(scene, max, tex, additive) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.grow = new Float32Array(max);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.gravity = new Float32Array(max);
    this.kind = new Uint8Array(max);
    this.cursor = 0;
    this.alive = 0;
    this.time = 0;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      "position",
      new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage),
    );
    geo.setAttribute(
      "aSize",
      new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage),
    );
    geo.setAttribute(
      "aAlpha",
      new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage),
    );
    geo.setAttribute(
      "aColor",
      new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage),
    );
    geo.setDrawRange(0, 0);
    this.geo = geo;

    const mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: tex }, uScale: POINT_SCALE },
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 4 : 3;
    scene.add(this.points);

    for (let i = 0; i < max; i++) this.pos[i * 3 + 1] = -500;
    geo.setDrawRange(0, max);
  }

  spawn(
    x,
    y,
    z,
    vx,
    vy,
    vz,
    size,
    grow,
    life,
    color,
    drag = 0.9,
    gravity = 0,
    kind = 0,
  ) {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    const i3 = i * 3;
    this.pos[i3] = x;
    this.pos[i3 + 1] = y;
    this.pos[i3 + 2] = z;
    this.vel[i3] = vx;
    this.vel[i3 + 1] = vy;
    this.vel[i3 + 2] = vz;
    this.col[i3] = color.r;
    this.col[i3 + 1] = color.g;
    this.col[i3 + 2] = color.b;
    this.size[i] = size;
    this.grow[i] = grow;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.alpha[i] = 1;
    this.drag[i] = drag;
    this.gravity[i] = gravity;
    this.kind[i] = kind;
    this.alive = this.max;
    return i;
  }

  update(dt) {
    const { pos, vel, life, maxLife, alpha, size, grow, drag, gravity, kind } =
      this;
    this.time += dt;
    let any = false;
    for (let i = 0; i < this.max; i++) {
      if (life[i] <= 0) continue;
      any = true;
      life[i] -= dt;
      if (life[i] <= 0) {
        pos[i * 3 + 1] = -500;
        alpha[i] = 0;
        continue;
      }
      const i3 = i * 3;
      const d = Math.pow(drag[i], dt * 60);
      vel[i3] *= d;
      vel[i3 + 1] = vel[i3 + 1] * d + gravity[i] * dt;
      vel[i3 + 2] *= d;
      pos[i3] += vel[i3] * dt;
      pos[i3 + 1] += vel[i3 + 1] * dt;
      pos[i3 + 2] += vel[i3 + 2] * dt;
      if (kind[i] === 1) {
        // Soft swirl so puffs hang in the air instead of marching straight.
        pos[i3] += Math.sin(this.time * 1.6 + i) * 0.32 * dt;
        pos[i3 + 2] += Math.cos(this.time * 1.3 + i * 1.7) * 0.32 * dt;
      }
      if (pos[i3 + 1] < 0.04) {
        pos[i3 + 1] = 0.04;
        vel[i3 + 1] = Math.abs(vel[i3 + 1]) * 0.15;
      }
      const t = life[i] / maxLife[i];
      // Puffs spread fastest while young; left unchecked a lingering one grows
      // past ten metres and swallows the chase view.
      size[i] += grow[i] * dt * (kind[i] === 1 ? Math.max(0.25, t) : 1);
      if (kind[i] === 1) {
        const age = 1 - t;
        // Ramp in quickly, then a long soft tail so the puff lingers. The tail
        // fades to nothing: a six-metre sprite dying at a quarter opacity in
        // front of a chase camera reads as screen-filling fog.
        alpha[i] =
          Math.min(1, age / 0.1) * (0.28 + 0.72 * t) * Math.min(1, t / 0.3);
      } else {
        alpha[i] = t * Math.min(1, t * 3.2);
      }
    }
    if (any) {
      this.geo.attributes.position.needsUpdate = true;
      this.geo.attributes.aSize.needsUpdate = true;
      this.geo.attributes.aAlpha.needsUpdate = true;
      this.geo.attributes.aColor.needsUpdate = true;
    }
  }

  clear() {
    for (let i = 0; i < this.max; i++) {
      this.life[i] = 0;
      this.alpha[i] = 0;
      this.pos[i * 3 + 1] = -500;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aAlpha.needsUpdate = true;
  }
}

const WIND_VERT = `
  attribute float aSize;
  attribute float aAlpha;
  uniform float uScale;
  varying float vA;
  void main() {
    vA = aAlpha;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = max(1.0, aSize * uScale);
  }
`;

const WIND_FRAG = `
  uniform sampler2D uMap;
  varying float vA;
  void main() {
    vec4 t = texture2D(uMap, gl_PointCoord);
    float a = t.a * vA;
    if (a < 0.01) discard;
    gl_FragColor = vec4(t.rgb, a);
  }
`;

export class Effects {
  constructor(scene, quality = "medium", lean = false) {
    this.scene = scene;
    // The 4K preset raises these pools only where the GPU has its own memory.
    // Every one of them is a per-frame transform and a transparent fill, which
    // is exactly what an integrated GPU is short of — so on that hardware the
    // preset's detail stays in the textures and the filtering, and the effects
    // budget matches the preset one rung below.
    const full = (quality === "high" || quality === "ultra") && !lean;
    const maxSkids = quality === "low" ? 500 : full ? 3000 : 1600;
    this.skidMax = maxSkids;
    this.skidIdx = 0;
    this.skidDirty = false;

    this.skidMesh = new THREE.InstancedMesh(
      skidGeometry(),
      new THREE.MeshBasicMaterial({
        map: skidTexture(),
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
        vertexColors: true,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      }),
      maxSkids,
    );
    this.skidMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.skidMesh.frustumCulled = false;
    this.skidMesh.renderOrder = 1;
    this.skidMesh.count = maxSkids;
    const white = new THREE.Color(0x1a1a1a);
    this._zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < maxSkids; i++) {
      this.skidMesh.setMatrixAt(i, this._zero);
      this.skidMesh.setColorAt(i, white);
    }
    this.skidMesh.instanceMatrix.needsUpdate = true;
    scene.add(this.skidMesh);

    const smokeTex = spriteTexture(
      "rgba(255,255,255,0.85)",
      "rgba(190,190,190,0.4)",
    );
    const sparkTex = spriteTexture(
      "rgba(255,255,220,1)",
      "rgba(255,150,40,0.8)",
      false,
    );
    const glowTex = spriteTexture(
      "rgba(255,255,255,0.95)",
      "rgba(255,120,40,0.55)",
    );
    this.smoke = new ParticlePool(
      scene,
      quality === "low" ? 140 : full ? 420 : 280,
      smokeTex,
      false,
    );
    this.sparks = new ParticlePool(
      scene,
      quality === "low" ? 80 : 220,
      sparkTex,
      true,
    );
    // Additive ember/glow pool used by the new optional brake/light hooks.
    this.glow = new ParticlePool(
      scene,
      quality === "low" ? 40 : full ? 140 : 90,
      glowTex,
      true,
    );
    // Nitro needs its own pool: the spark sprite fades through orange, which turns
    // a blue jet into a brown cloud, and its halo is far wider than a tailpipe.
    const nitroTex = spriteTexture(
      "rgba(255,255,255,1)",
      "rgba(90,190,255,0.5)",
      false,
    );
    this.nitro = new ParticlePool(
      scene,
      quality === "low" ? 70 : 150,
      nitroTex,
      true,
    );

    // Windscreen droplets: prebuilt, parented to scene, only shown when a caller
    // drives it via windscreen(). Dormant cost is a single invisible draw.
    this._buildWindscreen();

    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0);
    this._smokeColor = new THREE.Color();
    this._sparkColor = new THREE.Color(0xffa347);
    this._nitroJet = new THREE.Color(0x4fb8ff);
    this._nitroCore = new THREE.Color(0xdcf3ff);
    this._nitroHot = new THREE.Color(0xff8a2a);
    this._dustColor = new THREE.Color(0.62, 0.51, 0.36);
    this._damageColor = new THREE.Color(0.3, 0.28, 0.27);
    this._brakeColor = new THREE.Color(1.0, 0.32, 0.14);
  }

  _buildWindscreen() {
    const max = 40;
    this._ws = {
      max,
      pos: new Float32Array(max * 3),
      speed: new Float32Array(max),
      life: new Float32Array(max),
      alpha: new Float32Array(max),
      size: new Float32Array(max),
      cursor: 0,
    };
    const rnd = mulberryLocal(2024);
    for (let i = 0; i < max; i++) {
      this._ws.pos[i * 3] = (rnd() - 0.5) * 1.7;
      this._ws.pos[i * 3 + 1] = (rnd() - 0.5) * 1.0;
      this._ws.pos[i * 3 + 2] = -1.0;
      this._ws.speed[i] = 0.6 + rnd() * 1.2;
      this._ws.life[i] = 0;
      this._ws.alpha[i] = 0;
      this._ws.size[i] = 6 + rnd() * 10;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      "position",
      new THREE.BufferAttribute(this._ws.pos, 3).setUsage(
        THREE.DynamicDrawUsage,
      ),
    );
    geo.setAttribute(
      "aAlpha",
      new THREE.BufferAttribute(this._ws.alpha, 1).setUsage(
        THREE.DynamicDrawUsage,
      ),
    );
    geo.setAttribute(
      "aSize",
      new THREE.BufferAttribute(this._ws.size, 1).setUsage(
        THREE.DynamicDrawUsage,
      ),
    );
    const mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: streakTexture() }, uScale: POINT_SCALE },
      vertexShader: WIND_VERT,
      fragmentShader: WIND_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });
    this.windscreenPoints = new THREE.Points(geo, mat);
    this.windscreenPoints.frustumCulled = false;
    this.windscreenPoints.renderOrder = 999;
    this.windscreenPoints.visible = false;
    this.wsGeo = geo;
    this.scene.add(this.windscreenPoints);
  }

  /** Lay a rubber mark between two ground points. */
  addSkid(x0, z0, x1, z1, width = 0.3, strength = 1) {
    const dx = x1 - x0,
      dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.04 || len > 4) return;
    const angle = Math.atan2(dx, dz);
    this._q.setFromAxisAngle(this._up, angle);
    this._v.set((x0 + x1) / 2, 0.045, (z0 + z1) / 2);
    this._s.set(width, 1, len * 1.08);
    this._m.compose(this._v, this._q, this._s);
    this.skidMesh.setMatrixAt(this.skidIdx, this._m);
    const shade = 0.055 + 0.12 * (1 - Math.min(1, strength));
    this.skidMesh.setColorAt(
      this.skidIdx,
      new THREE.Color(shade, shade, shade),
    );
    this.skidIdx = (this.skidIdx + 1) % this.skidMax;
    this.skidDirty = true;
  }

  smokePuff(x, y, z, count = 4, power = 1, tint = 0.72) {
    // Route colour off the existing tint argument so surface-tied puffs
    // (grass = dust, damage = dark smoke) read differently without a new API.
    let col = this._smokeColor;
    if (tint < 0.4) col.copy(this._damageColor);
    else if (tint < 0.62)
      col.copy(this._dustColor).multiplyScalar(0.6 + tint * 0.7);
    else col.setRGB(tint * 0.9, tint * 0.9, tint * 0.94);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 1.4 * power;
      this.smoke.spawn(
        x + Math.cos(a) * r * 0.3,
        y + Math.random() * 0.2,
        z + Math.sin(a) * r * 0.3,
        Math.cos(a) * r,
        0.5 + Math.random() * 0.9,
        Math.sin(a) * r,
        0.7 + Math.random() * 0.7,
        2.2 + Math.random() * 1.8,
        1.3 + Math.random() * 1.1,
        col,
        0.965,
        0.5,
        1,
      );
    }
  }

  sparkBurst(x, y, z, count = 12, dirX = 0, dirZ = 0, power = 1) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = (3 + Math.random() * 9) * power;
      this.sparks.spawn(
        x,
        y + 0.2 + Math.random() * 0.4,
        z,
        Math.cos(a) * sp + dirX * 3,
        1.4 + Math.random() * 3.6,
        Math.sin(a) * sp + dirZ * 3,
        0.1 + Math.random() * 0.14,
        -0.05,
        0.24 + Math.random() * 0.42,
        this._sparkColor,
        0.9,
        -9.8,
      );
    }
  }

  nitroFlame(x, y, z, dirX, dirZ, carVX = 0, carVZ = 0, dirY = 0, carVY = 0) {
    const rx = -dirX;
    const ry = -dirY;
    const rz = -dirZ;
    // The gas leaves the pipe already carrying the car's speed, so the jet is given
    // that velocity too. Without it every frame's flame was dropped into the air
    // behind a moving car and smeared into a cloud the length of the street, which
    // is what made the boost look like it vented out of the whole rear bumper. Each
    // call also lays a short string out to the end of the jet: one dot per frame at
    // 60 Hz would read as a dotted line, and the sprites stay at the bore's own
    // diameter (~10 cm) with almost no lateral spread.
    const cvx = carVX * 0.92;
    const cvz = carVZ * 0.92;
    for (let i = 0; i < 3; i++) {
      const t = (i + Math.random()) / 3;
      const len = 1.15 * t;
      const col = t < 0.34 ? this._nitroCore : this._nitroJet;
      const jet = 7 + Math.random() * 5;
      this.nitro.spawn(
        x + rx * len + (Math.random() - 0.5) * 0.03,
        y + ry * len + (Math.random() - 0.5) * 0.03,
        z + rz * len + (Math.random() - 0.5) * 0.03,
        cvx + rx * jet,
        carVY + ry * jet + (Math.random() - 0.5) * 0.04,
        cvz + rz * jet,
        0.17 - 0.05 * t,
        -0.4,
        0.09 + Math.random() * 0.05,
        col,
        0.94,
        0,
      );
    }
  }

  // ── new optional hooks (safe to call; unused until wired elsewhere) ────────

  /** Explicit surface plume: 'dust' | 'spray' | 'smoke' | 'gravel'. */
  spawnPlume(x, y, z, kind = "dust", power = 1) {
    const col = this._smokeColor;
    if (kind === "spray") col.setRGB(0.8, 0.86, 0.95);
    else if (kind === "gravel") col.setRGB(0.5, 0.46, 0.42);
    else if (kind === "smoke") col.setRGB(0.7, 0.7, 0.72);
    else col.copy(this._dustColor);
    const a = Math.random() * Math.PI * 2;
    const r = Math.random() * 1.2 * power;
    this.smoke.spawn(
      x + Math.cos(a) * r * 0.25,
      y,
      z + Math.sin(a) * r * 0.25,
      Math.cos(a) * r,
      0.5 + Math.random() * 0.8,
      Math.sin(a) * r,
      0.7 + Math.random() * 0.6,
      2.0 + Math.random() * 1.6,
      1.1 + Math.random() * 1.0,
      col,
      0.965,
      0.4,
      1,
    );
  }

  /** Warm glow on a brake disc after hard braking. */
  brakeGlow(x, y, z, intensity = 1) {
    const amt = Math.min(1, intensity);
    this.glow.spawn(
      x,
      y,
      z,
      (Math.random() - 0.5) * 0.4,
      0.2 + Math.random() * 0.3,
      (Math.random() - 0.5) * 0.4,
      0.25 + amt * 0.35,
      0.2,
      0.5 + amt * 0.4,
      this._brakeColor,
      0.9,
      0.4,
    );
  }

  /** Persistent point bloom (headlights / tail-lights) that reads at night. */
  lightBloom(x, y, z, color, scale = 1) {
    const col = this._smokeColor.copy(color);
    this.glow.spawn(x, y, z, 0, 0, 0, 0.5 * scale, 0.05, 0.28, col, 0.9, 0);
  }

  /** Visual exhaust pop: a gear change, or every step of a jump. */
  exhaustPop(x, y, z, dirX, dirZ, dirY = 0) {
    const col = Math.random() < 0.5 ? this._nitroHot : this._sparkColor;
    for (let i = 0; i < 3; i++) {
      this.sparks.spawn(
        x,
        y,
        z,
        -dirX * (2 + Math.random() * 3) + (Math.random() - 0.5) * 0.12,
        -dirY * (2 + Math.random() * 3) + (Math.random() - 0.5) * 0.16,
        -dirZ * (2 + Math.random() * 3) + (Math.random() - 0.5) * 0.12,
        0.14 + Math.random() * 0.12,
        -0.4,
        0.12 + Math.random() * 0.1,
        col,
        0.85,
        0,
      );
    }
  }

  /** Screen-facing rain droplets streaking the windscreen (call each frame). */
  windscreen(camera, rainIntensity = 0, speed = 0, dt = 0) {
    if (!camera || rainIntensity < 0.02) {
      this.windscreenPoints.visible = false;
      return;
    }
    this.windscreenPoints.visible = true;
    this.windscreenPoints.position.copy(camera.position);
    this.windscreenPoints.quaternion.copy(camera.quaternion);
    const w = this._ws;
    w.cursor = (w.cursor + 1) % w.max;
    // Bleed existing streaks down with speed.
    for (let i = 0; i < w.max; i++) {
      if (w.life[i] > 0) {
        w.life[i] -= dt;
        w.pos[i * 3 + 1] -= (w.speed[i] + speed * 0.02) * dt;
        if (w.pos[i * 3 + 1] < -0.55) w.life[i] = 0;
        const t = Math.max(0, w.life[i]);
        w.alpha[i] = Math.min(1, t * 2.2) * rainIntensity * 0.7;
        w.size[i] = 6 + speed * 0.12;
      } else {
        w.alpha[i] = 0;
      }
    }
    // Spawn a couple of new droplets near the top of the pane.
    for (let k = 0; k < 2; k++) {
      if (Math.random() < rainIntensity) {
        const i = (w.cursor + k) % w.max;
        w.pos[i * 3] = (Math.random() - 0.5) * 1.7;
        w.pos[i * 3 + 1] = 0.5 - Math.random() * 0.3;
        w.pos[i * 3 + 2] = -1.0;
        w.speed[i] = 0.6 + Math.random() * 1.2;
        w.life[i] = 0.6 + Math.random() * 0.5;
      }
    }
    this.wsGeo.attributes.position.needsUpdate = true;
    this.wsGeo.attributes.aAlpha.needsUpdate = true;
    this.wsGeo.attributes.aSize.needsUpdate = true;
  }

  update(dt) {
    if (this.skidDirty) {
      this.skidMesh.instanceMatrix.needsUpdate = true;
      this.skidMesh.instanceColor.needsUpdate = true;
      this.skidDirty = false;
    }
    this.smoke.update(dt);
    this.sparks.update(dt);
    this.glow.update(dt);
    this.nitro.update(dt);
  }

  clear() {
    for (let i = 0; i < this.skidMax; i++)
      this.skidMesh.setMatrixAt(i, this._zero);
    this.skidMesh.instanceMatrix.needsUpdate = true;
    this.skidIdx = 0;
    this.smoke.clear();
    this.sparks.clear();
    this.glow.clear();
    this.nitro.clear();
    this.windscreenPoints.visible = false;
    const w = this._ws;
    for (let i = 0; i < w.max; i++) {
      w.life[i] = 0;
      w.alpha[i] = 0;
    }
    this.wsGeo.attributes.aAlpha.needsUpdate = true;
  }
}

// Small local deterministic generator so the windscreen layer is seeded without
// pulling an extra dependency into this module.
function mulberryLocal(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
