// Module responsibility: weather state, particles, and visual transitions.
import * as THREE from "three";
import { lerp, clamp, mulberry32, POINT_SCALE } from "../util.js";

const RAIN_DROPS = 9000;
const SNOW_FLAKES = 14000;
const RAIN_BOX = 120;
const RAIN_HEIGHT = 70;
const SNOW_BOX = 120;
const SNOW_HEIGHT = 54;
const SPLASH_MAX = 240;
// Seconds for the cloud deck to close over before the first drop, and (at the
// slower decay rate) to open again after the last one.
const COVER_SEC = 34;
// Lower bound on cloud deck coverage once a precipitation front is called.
const PRECIP_COVER = 0.95;

const RAIN_VERT = /* glsl */ `
  attribute float aTail;
  uniform vec3 uCam;
  uniform float uTime;
  uniform float uBox;
  uniform float uHeight;
  uniform float uStreak;
  uniform vec2 uWind;
  uniform vec2 uSlant;
  varying float vAlpha;
  void main() {
    vec3 p;
    p.x = position.x * uBox + uWind.x * uTime;
    p.z = position.z * uBox + uWind.y * uTime;
    p.y = position.y * uHeight - 44.0 * uTime;
    p.x = mod(p.x - uCam.x + uBox * 0.5, uBox) + uCam.x - uBox * 0.5;
    p.z = mod(p.z - uCam.z + uBox * 0.5, uBox) + uCam.z - uBox * 0.5;
    p.y = mod(p.y, uHeight) + uCam.y - 10.0;
    p.y += aTail * uStreak;
    // uSlant drives the visible tilt only; uWind stays fixed for the drift so
    // the field never scrolls or teleports when speed changes.
    p.x -= aTail * uSlant.x;
    p.z -= aTail * uSlant.y;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float dist = length(mv.xyz);
    float fade = 1.0 - smoothstep(uBox * 0.30, uBox * 0.52, dist);
    vAlpha = mix(0.9, 0.04, aTail) * fade;
  }
`;

const RAIN_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vAlpha;
  void main() {
    gl_FragColor = vec4(uColor, vAlpha * uOpacity);
  }
`;

const SNOW_VERT = /* glsl */ `
  uniform vec3 uCam;
  uniform float uTime;
  uniform float uBox;
  uniform float uHeight;
  uniform float uSize;
  uniform float uOpacity;
  uniform float uScale;
  varying float vAlpha;
  void main() {
    vec3 p;
    p.x = position.x * uBox + sin(uTime * 0.55 + position.z * 12.0) * 2.2;
    p.z = position.z * uBox + cos(uTime * 0.42 + position.x * 10.0) * 2.2;
    p.y = position.y * uHeight - 2.3 * uTime;
    p.x = mod(p.x - uCam.x + uBox * 0.5, uBox) + uCam.x - uBox * 0.5;
    p.z = mod(p.z - uCam.z + uBox * 0.5, uBox) + uCam.z - uBox * 0.5;
    p.y = mod(p.y, uHeight) + uCam.y - 8.0;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float dist = length(mv.xyz);
    gl_PointSize = clamp(uSize * uScale * (240.0 / max(1.0, -mv.z)), 1.0, 26.0 * uScale);
    vAlpha = (1.0 - smoothstep(uBox * 0.34, uBox * 0.55, dist)) * uOpacity;
  }
`;

const SNOW_FRAG = /* glsl */ `
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - vec2(0.5));
    float a = smoothstep(0.5, 0.16, d) * vAlpha;
    if (a < 0.01) discard;
    gl_FragColor = vec4(vec3(0.93, 0.96, 1.0), a * 0.9);
  }
`;

const SPLASH_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  uniform float uScale;
  varying float vA;
  void main() {
    vA = aAlpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = max(1.0, aSize * uScale * (300.0 / max(1.0, -mv.z)));
  }
`;

const SPLASH_FRAG = /* glsl */ `
  uniform vec3 uColor;
  varying float vA;
  void main() {
    float d = length(gl_PointCoord - vec2(0.5));
    float ring = smoothstep(0.5, 0.34, d) * smoothstep(0.12, 0.34, d);
    float a = ring * vA;
    if (a < 0.01) discard;
    gl_FragColor = vec4(uColor, a);
  }
`;

export class WeatherSystem {
  constructor(scene) {
    this.scene = scene;
    this.type = "clear";
    this._lastType = "clear";
    this.pending = null;
    this.intensity = 0;
    this.target = 0;
    this.strength = 0;
    this.cover = 0; // new: how much sky the cloud deck takes, lags the drops
    this.coverTarget = 0;
    this._lead = 0; // seconds of overcast still owed before precipitation starts
    this.timer = 300 + Math.random() * 240;
    this._label = "";
    this.wetness = 0; // new: 0-1 road wetness mirror for other modules
    this._groundSnow = 0; // snow actually lying on the ground, lags the flakes
    this._speed = 0;
    this._prevCam = null;
    this._srnd = mulberry32(7777);
    this._buildRain();
    this._buildSnow();
    this._buildSplashes();
    this._buildGroundFog();
  }

  _buildRain() {
    const rnd = mulberry32(4021);
    const verts = RAIN_DROPS * 2;
    const pos = new Float32Array(verts * 3);
    const tail = new Float32Array(verts);
    for (let i = 0; i < RAIN_DROPS; i++) {
      const x = rnd();
      const y = rnd();
      const z = rnd();
      for (let k = 0; k < 2; k++) {
        const j = i * 2 + k;
        pos[j * 3] = x;
        pos[j * 3 + 1] = y;
        pos[j * 3 + 2] = z;
        tail[j] = k;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("aTail", new THREE.BufferAttribute(tail, 1));
    this.rainUniforms = {
      uCam: { value: new THREE.Vector3() },
      uTime: { value: 0 },
      uBox: { value: RAIN_BOX },
      uHeight: { value: RAIN_HEIGHT },
      uStreak: { value: 1.7 },
      uWind: { value: new THREE.Vector2(6.0, 1.4) },
      uSlant: { value: new THREE.Vector2(0.27, 0.063) },
      uOpacity: { value: 0 },
      uColor: { value: new THREE.Color("#cfe0f2") },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.rainUniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
    });
    this.rain = new THREE.LineSegments(geo, mat);
    this.rain.frustumCulled = false;
    this.rain.renderOrder = 12;
    this.rain.visible = false;
    this.scene.add(this.rain);
  }

  _buildSnow() {
    this.snow = this._snowLayer(SNOW_FLAKES, SNOW_BOX, SNOW_HEIGHT, 0.26, 8803);
    this.snowNear = this._snowLayer(2200, 46, 22, 0.55, 9917);
  }

  _snowLayer(count, box, height, size, seed) {
    const rnd = mulberry32(seed);
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = rnd();
      pos[i * 3 + 1] = rnd();
      pos[i * 3 + 2] = rnd();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const uniforms = {
      uCam: { value: new THREE.Vector3() },
      uTime: { value: 0 },
      uBox: { value: box },
      uHeight: { value: height },
      uSize: { value: size },
      uOpacity: { value: 0 },
      uScale: POINT_SCALE,
    };
    const mat = new THREE.ShaderMaterial({
      uniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: SNOW_VERT,
      fragmentShader: SNOW_FRAG,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = 12;
    pts.visible = false;
    pts.userData.uniforms = uniforms;
    this.scene.add(pts);
    return pts;
  }

  // Pooled road-splash sprites near the car (built once; no per-frame alloc).
  _buildSplashes() {
    const max = SPLASH_MAX;
    const pos = new Float32Array(max * 3);
    const vel = new Float32Array(max * 3);
    const size = new Float32Array(max);
    const alpha = new Float32Array(max);
    this._splash = {
      pos,
      vel,
      size,
      alpha,
      life: new Float32Array(max),
      maxLife: new Float32Array(max),
      cursor: 0,
      spawnAccum: 0,
    };
    for (let i = 0; i < max; i++) pos[i * 3 + 1] = -500;
    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(pos, 3).setUsage(
      THREE.DynamicDrawUsage,
    );
    const sizeAttr = new THREE.BufferAttribute(size, 1).setUsage(
      THREE.DynamicDrawUsage,
    );
    const alphaAttr = new THREE.BufferAttribute(alpha, 1).setUsage(
      THREE.DynamicDrawUsage,
    );
    geo.setAttribute("position", posAttr);
    geo.setAttribute("aSize", sizeAttr);
    geo.setAttribute("aAlpha", alphaAttr);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color("#dce8f6") },
        uScale: POINT_SCALE,
      },
      transparent: true,
      depthWrite: false,
      vertexShader: SPLASH_VERT,
      fragmentShader: SPLASH_FRAG,
    });
    this.splash = new THREE.Points(geo, mat);
    this.splash.frustumCulled = false;
    this.splash.renderOrder = 13;
    this.splash.visible = false;
    this._splashGeo = geo;
    this.scene.add(this.splash);
  }

  // A soft ground-mist sheet that only appears with snow (built once).
  _buildGroundFog() {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const g = c.getContext("2d");
    const grad = g.createRadialGradient(128, 128, 8, 128, 128, 126);
    grad.addColorStop(0, "rgba(235,240,246,0.5)");
    grad.addColorStop(0.55, "rgba(235,240,246,0.22)");
    grad.addColorStop(1, "rgba(235,240,246,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      color: 0xe6ecf3,
    });
    this.groundFog = new THREE.Mesh(geo, mat);
    this.groundFog.scale.set(120, 1, 120);
    this.groundFog.frustumCulled = false;
    this.groundFog.renderOrder = 6;
    this.groundFog.visible = false;
    this.scene.add(this.groundFog);
  }

  _spawnSplash(cam) {
    const s = this._splash;
    const i = s.cursor;
    s.cursor = (s.cursor + 1) % SPLASH_MAX;
    const i3 = i * 3;
    // Scatter near the car on the road plane; the chase view is roughly flat here.
    const r = this._srnd();
    const ang = this._srnd() * Math.PI * 2;
    const rad = 3 + r * 15;
    const groundY = Math.max(0.05, cam.y - 1.35);
    s.pos[i3] = cam.x + Math.cos(ang) * rad;
    s.pos[i3 + 1] = groundY;
    s.pos[i3 + 2] = cam.z + Math.sin(ang) * rad;
    s.vel[i3] = (this._srnd() - 0.5) * 1.2;
    s.vel[i3 + 1] = 0.8 + this._srnd() * 1.1;
    s.vel[i3 + 2] = (this._srnd() - 0.5) * 1.2;
    s.size[i] = 1.1 + this._srnd() * 1.6;
    const life = 0.28 + this._srnd() * 0.22;
    s.life[i] = life;
    s.maxLife[i] = life;
    s.alpha[i] = 0.5;
  }

  _updateSplashes(dt, cam, intensity) {
    const s = this._splash;
    // Emission budget scales with how hard it is raining, capped for perf.
    s.spawnAccum += dt * (10 + intensity * 46);
    let budget = 6;
    while (s.spawnAccum >= 1 && budget-- > 0) {
      s.spawnAccum -= 1;
      this._spawnSplash(cam);
    }
    if (s.spawnAccum > 3) s.spawnAccum = 3;
    const { pos, vel, life, maxLife, alpha, size } = s;
    for (let i = 0; i < SPLASH_MAX; i++) {
      if (life[i] <= 0) continue;
      life[i] -= dt;
      if (life[i] <= 0) {
        pos[i * 3 + 1] = -500;
        alpha[i] = 0;
        continue;
      }
      const i3 = i * 3;
      vel[i3 + 1] -= 12 * dt;
      pos[i3] += vel[i3] * dt;
      pos[i3 + 1] += vel[i3 + 1] * dt;
      pos[i3 + 2] += vel[i3 + 2] * dt;
      if (pos[i3 + 1] < 0.04) {
        pos[i3 + 1] = 0.04;
        vel[i3 + 1] *= -0.25;
      }
      const t = life[i] / maxLife[i];
      size[i] += dt * 3.2;
      alpha[i] = t * 0.55;
    }
    this._splashGeo.attributes.position.needsUpdate = true;
    this._splashGeo.attributes.aSize.needsUpdate = true;
    this._splashGeo.attributes.aAlpha.needsUpdate = true;
  }

  /** Force a weather type. Used by the scheduler and by test hooks. */
  set(type, instant = false, strength = 1) {
    this.pending = null;
    if (type === "clear") {
      this.type = "clear";
      this.target = 0;
      // The front has to pass overhead before the sky opens, so the cloud deck
      // is left to decay on its own rather than snapping back to blue.
      this.coverTarget = 0;
      this._lead = 0;
      if (instant) {
        this.intensity = 0;
        this.cover = 0;
      }
      this.timer = 280 + Math.random() * 260;
      return;
    }
    this.type = type;
    this.strength = Math.min(1, Math.max(0.35, strength));
    // The deck closes over completely, whatever then falls. A light shower
    // under a broken sky reads as a scheduling bug; the whole point of the
    // lead-in is that you see the front arrive before you get wet.
    this.coverTarget = Math.max(PRECIP_COVER, this.strength);
    if (instant) {
      this.cover = this.coverTarget;
      this.intensity = this.strength;
      this.target = this.strength;
      this._lead = 0;
      this.timer = 80 + Math.random() * 80;
      return;
    }
    // No drops yet: the lead keeps the intensity pinned at zero while the
    // overcast builds, and the roll timer is pushed out so the storm gets to
    // actually fall once it arrives.
    this.target = 0;
    this._lead = COVER_SEC;
    this.timer = 80 + Math.random() * 80 + this._lead;
  }

  _roll() {
    const r = Math.random();
    if (this.type === "clear" && !this.pending) {
      // Long dry spells: rain/snow are a change of scene, not the default.
      if (r < 0.3) this.set("rain", false, 0.72 + Math.random() * 0.28);
      else if (r < 0.42) this.set("snow", false, 0.6 + Math.random() * 0.32);
      else this.timer = 180 + Math.random() * 240;
      return;
    }
    if (r < 0.7) {
      this.set("clear");
    } else if (r < 0.86 && this.type !== "clear") {
      this.pending = this.type === "rain" ? "snow" : "rain";
      this.strength = 0.7 + Math.random() * 0.28;
      this.target = 0;
    } else {
      this.timer = 90 + Math.random() * 120;
    }
  }

  update(dt, camera, sky, world, audio, hud, schedule = true) {
    if (schedule) {
      this.timer -= dt;
      if (this.timer <= 0) this._roll();
    }

    if (this.pending) {
      this.target = 0;
      this._lead = 0;
      if (this.intensity <= 0.015) {
        this.type = this.pending;
        this.pending = null;
        this.coverTarget = Math.max(PRECIP_COVER, this.strength);
        this.target = this.strength;
        this.timer = 80 + Math.random() * 80;
      }
    }

    // Cloud leads the rain and lags the clearing. The build rate is scaled to
    // the storm's strength so every front closes over in the same ~COVER_SEC,
    // while the slower fixed decay lets the grey hang around after the last drop.
    if (this.cover < this.coverTarget) {
      this.cover = Math.min(
        this.coverTarget,
        this.cover + dt * (this.coverTarget / COVER_SEC),
      );
    } else if (this.cover > this.coverTarget) {
      this.cover = Math.max(
        this.coverTarget,
        this.cover - dt / (COVER_SEC * 1.6),
      );
    }
    if (this._lead > 0 && !this.pending) {
      this._lead -= dt;
      if (this._lead <= 0) {
        this._lead = 0;
        this.target = this.strength;
      }
    }

    const step = dt / 9;
    if (this.intensity < this.target) {
      this.intensity = Math.min(this.target, this.intensity + step);
    } else if (this.intensity > this.target) {
      this.intensity = Math.max(this.target, this.intensity - step);
    }
    if (this.type === "clear" && this.intensity <= 0.002) this.intensity = 0;

    // A storm keeps its identity after the scheduler has switched it off: the
    // drops finish falling, the wet road stays wet and the grey sky lingers
    // until the last of it has genuinely cleared.
    const lookType =
      this.type === "clear" ? this._lastType || "clear" : this.type;
    const active = this.intensity > 0.001 && lookType !== "clear";
    const cam = camera ? camera.position : { x: 0, y: 2, z: 0 };
    const showRain = active && lookType === "rain";
    const showSnow = active && lookType === "snow";
    this.rain.visible = showRain;
    this.snow.visible = showSnow;
    this.snowNear.visible = showSnow;

    // Derive horizontal speed from camera motion so streak length and wind slant
    // read at a glance. Appearance only — does not touch the schedule.
    if (this._prevCam) {
      const dx = cam.x - this._prevCam.x;
      const dz = cam.z - this._prevCam.z;
      const inst = dt > 0 ? Math.hypot(dx, dz) / dt : 0;
      this._speed = lerp(this._speed, Math.min(inst, 90), 0.18);
    } else {
      this._prevCam = { x: cam.x, y: cam.y, z: cam.z };
    }
    if (this._prevCam) {
      this._prevCam.x = cam.x;
      this._prevCam.y = cam.y;
      this._prevCam.z = cam.z;
    }
    if (!showRain) this._speed = lerp(this._speed, 0, 0.1);

    if (showRain) {
      this.rainUniforms.uCam.value.copy(cam);
      this.rainUniforms.uTime.value += dt;
      this.rainUniforms.uOpacity.value = this.intensity * 0.85;
      // Longer streaks + stronger wind slant the faster you drive. uWind stays
      // fixed (it only drives the drift); uSlant is the visible tilt.
      this.rainUniforms.uStreak.value = 1.7 + this._speed * 0.055;
      const gust = 1 + 0.18 * Math.sin(this.rainUniforms.uTime.value * 0.7);
      const slant = clampWind(
        0.27 * (1 + this._speed * 0.05) * gust,
        0.27,
        1.05,
      );
      this.rainUniforms.uSlant.value.set(slant, slant * 0.23);
    }
    if (showSnow) {
      for (const layer of [this.snow, this.snowNear]) {
        const u = layer.userData.uniforms;
        u.uCam.value.copy(cam);
        u.uTime.value += dt;
        u.uOpacity.value = this.intensity;
      }
    }

    // Rain splashes on the road around the car.
    this.splash.visible = showRain && this.intensity > 0.06;
    if (this.splash.visible) this._updateSplashes(dt, cam, this.intensity);

    // Snow ground mist: a soft sheet that follows the camera.
    this.groundFog.visible = showSnow;
    if (showSnow) {
      const gy = Math.max(0.15, cam.y - 1.0);
      this.groundFog.position.set(cam.x, gy, cam.z);
      this.groundFog.material.opacity = this.intensity * 0.32;
    }

    if (sky && sky.setWeather)
      sky.setWeather(lookType, this.intensity, this.cover);
    if (this.type !== "clear") this._lastType = this.type;
    // New: expose a wetness value other systems may feed into a wet-road look.
    this.wetness =
      lookType === "rain"
        ? this.intensity
        : lookType === "snow"
          ? this.intensity * 0.55
          : 0;
    if (world) {
      world.weatherGrip =
        lookType === "rain"
          ? lerp(1, 0.86, this.intensity)
          : lookType === "snow"
            ? lerp(1, 0.68, this.intensity)
            : 1;
      // Snow lying on the ground. It is an accumulator rather than a direct
      // read of the intensity because a flake that lands does not vanish the
      // instant the cloud thins: the white builds over a couple of minutes of
      // falling and melts back at roughly a tenth of the rate, so a short
      // squall leaves a real dusting and the clearing is a slow brightening
      // instead of the whole city snapping grey.
      const fall = lookType === "snow" ? this.intensity : 0;
      const gain =
        fall > this._groundSnow ? (fall - this._groundSnow) * 0.011 : 0;
      this._groundSnow = clamp(this._groundSnow + gain - 0.0009, 0, 1);
      if (world.setSnow) world.setSnow(this._groundSnow);
    }
    if (audio && audio.setWeather)
      audio.setWeather(lookType, this.intensity, active);
    if (hud && hud.setWeather) {
      // An overcast sky is worth naming on its own — it is the only warning
      // the player gets before the weather changes.
      const label = showRain
        ? "RAIN"
        : showSnow
          ? "SNOW"
          : this.cover > 0.3
            ? "OVERCAST"
            : "";
      if (label !== this._label) {
        this._label = label;
        hud.setWeather(label, showSnow ? "snow" : "rain");
      }
    }
  }

  /** New optional getter other modules may read. */
  getWetness() {
    return this.wetness;
  }

  /** Cloud cover, 0 clear to 1 solid overcast — leads the precipitation. */
  getCover() {
    return this.cover;
  }
}

function clampWind(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
