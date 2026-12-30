// Module responsibility: sky, sun, fog, and shadow presentation.
import * as THREE from "three";
import { clamp, lerp, smoothstep, createCanvas, mulberry32 } from "../util.js";
import { shadowMapConfig, shadowSnapCell } from "./lighting.js";

// Warm, photographic palette. Greys are deliberately tinted (cool in shadow,
// amber in the highlight) so the city reads as sunlight instead of studio light.
// The `night` column is the one contract other modules rely on: it stays in the
// same 0-1 range and turns over at the same hours as before.
const KEYS = [
  {
    h: 0,
    top: "#060a14",
    horizon: "#131a26",
    fog: "#0d121b",
    sun: "#a8b8d8",
    sunI: 0.24,
    hs: "#2b3550",
    hg: "#141519",
    hi: 0.34,
    exp: 0.95,
    night: 1,
  },
  {
    h: 4.8,
    top: "#0a1220",
    horizon: "#232739",
    fog: "#171c27",
    sun: "#a8b8d8",
    sunI: 0.24,
    hs: "#2b3550",
    hg: "#141519",
    hi: 0.34,
    exp: 0.96,
    night: 0.95,
  },
  {
    h: 5.8,
    top: "#2c3c62",
    horizon: "#d9896a",
    fog: "#7c6b6c",
    sun: "#ffb07a",
    sunI: 0.95,
    hs: "#6a7da0",
    hg: "#2b2523",
    hi: 0.56,
    exp: 1.02,
    night: 0.42,
  },
  {
    h: 6.9,
    top: "#6a8fc0",
    horizon: "#ffb37c",
    fog: "#c49a84",
    sun: "#ffc48e",
    sunI: 2.0,
    hs: "#a8b8cc",
    hg: "#40382e",
    hi: 0.7,
    exp: 0.95,
    night: 0.1,
  },
  // A morning key of its own. The sunrise haze is warm and the midday haze is cool,
  // so blending straight between them put eight o'clock exactly on the crossing —
  // the two hues cancelled and the whole frame went neutral grey. This row sits the
  // morning on a clear cool haze with a warm horizon instead of on the midpoint.
  {
    h: 8.0,
    top: "#4180c6",
    horizon: "#f5d3ac",
    fog: "#a6c3e2",
    sun: "#fff1da",
    sunI: 2.8,
    hs: "#9fbcdd",
    hg: "#443f36",
    hi: 0.75,
    exp: 0.86,
    night: 0,
  },
  {
    h: 9.2,
    top: "#477fc4",
    horizon: "#e8cfae",
    fog: "#b7cdda",
    sun: "#fff0d6",
    sunI: 3.0,
    hs: "#a4bcda",
    hg: "#454138",
    hi: 0.76,
    exp: 0.84,
    night: 0,
  },
  {
    h: 12.4,
    top: "#3f7ac2",
    horizon: "#b9d3e6",
    fog: "#b6ccdd",
    sun: "#fffaf0",
    sunI: 3.2,
    hs: "#a8c4de",
    hg: "#4a473e",
    hi: 0.8,
    exp: 0.8,
    night: 0,
  },
  {
    h: 16.2,
    top: "#4d84c2",
    horizon: "#efd0a8",
    fog: "#cbbcab",
    sun: "#ffe0b4",
    sunI: 2.85,
    hs: "#b2c0cc",
    hg: "#4a4136",
    hi: 0.74,
    exp: 0.84,
    night: 0,
  },
  {
    h: 17.9,
    top: "#6b7fa8",
    horizon: "#ffb06a",
    fog: "#c08e6c",
    sun: "#ffae62",
    sunI: 2.25,
    hs: "#a3a5ad",
    hg: "#40342a",
    hi: 0.68,
    exp: 1.0,
    night: 0.05,
  },
  {
    h: 18.8,
    top: "#3f4f7c",
    horizon: "#ff8a52",
    fog: "#8f6a5a",
    sun: "#ff7a40",
    sunI: 1.3,
    hs: "#7f8098",
    hg: "#322a25",
    hi: 0.62,
    exp: 1.08,
    night: 0.32,
  },
  {
    h: 19.5,
    top: "#1d2747",
    horizon: "#a9586c",
    fog: "#4f4552",
    sun: "#d1789b",
    sunI: 0.44,
    hs: "#505573",
    hg: "#1a1a20",
    hi: 0.44,
    exp: 1.02,
    night: 0.72,
  },
  {
    h: 20.8,
    top: "#0c1428",
    horizon: "#302e46",
    fog: "#1a1e2a",
    sun: "#9fb0e0",
    sunI: 0.28,
    hs: "#2c3752",
    hg: "#121418",
    hi: 0.36,
    exp: 0.98,
    night: 0.94,
  },
  {
    h: 24,
    top: "#060a14",
    horizon: "#131a26",
    fog: "#0d121b",
    sun: "#a8b8d8",
    sunI: 0.24,
    hs: "#2b3550",
    hg: "#141519",
    hi: 0.34,
    exp: 0.95,
    night: 1,
  },
];

const tmpA = new THREE.Color();
const tmpB = new THREE.Color();
const tmpC = new THREE.Color();
const WHITE = new THREE.Color(0xffffff);
const BLACK = new THREE.Color("#05070c");
const CITY_GLOW = new THREE.Color(0x7a4a24);
const GOLD_WARM = new THREE.Color("#ff9a4a");

const RAIN_STORM = {
  fog: new THREE.Color("#3d4854"),
  top: new THREE.Color("#2a3341"),
  horizon: new THREE.Color("#4e5b69"),
  near: 34,
  far: 520,
  hemi: 0.7,
  key: 0.34,
  exposure: 0.88,
  cloud: 0.95,
  cloudColor: new THREE.Color("#5c6774"),
};
const SNOW_STORM = {
  fog: new THREE.Color("#b0bbc6"),
  top: new THREE.Color("#8b97a6"),
  horizon: new THREE.Color("#c2cad3"),
  near: 26,
  far: 340,
  hemi: 0.82,
  key: 0.28,
  exposure: 0.96,
  cloud: 1,
  cloudColor: new THREE.Color("#cbd3dd"),
};

function blendKey(hour) {
  const h = ((hour % 24) + 24) % 24;
  let a = KEYS[0],
    b = KEYS[KEYS.length - 1],
    t = 0;
  for (let i = 0; i < KEYS.length - 1; i++) {
    if (h >= KEYS[i].h && h <= KEYS[i + 1].h) {
      a = KEYS[i];
      b = KEYS[i + 1];
      t = smoothstep(0, 1, (h - a.h) / (b.h - a.h));
      break;
    }
  }
  const col = (key) =>
    tmpA
      .copy(new THREE.Color(a[key]))
      .lerp(tmpB.copy(new THREE.Color(b[key])), t)
      .clone();
  return {
    top: col("top"),
    horizon: col("horizon"),
    fog: col("fog"),
    sun: col("sun"),
    hs: col("hs"),
    hg: col("hg"),
    sunI: lerp(a.sunI, b.sunI, t),
    hi: lerp(a.hi, b.hi, t),
    exp: lerp(a.exp, b.exp, t),
    night: lerp(a.night, b.night, t),
  };
}

export class SkySystem {
  constructor(scene, renderer, quality = "medium", lean = false) {
    this.scene = scene;
    this.renderer = renderer;
    this.quality = quality;
    this.lean = lean;
    this.shadowDetail = "auto";
    this.shadowRelief = 0;
    this.hour = 18.35;
    this.night = 0;
    this.wetness = 0; // 0-1 road wetness, new readable field for other modules
    this._envHour = -99;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();

    this.group = new THREE.Group();
    this.group.name = "sky";
    scene.add(this.group);

    // A fixed galactic-plane normal so the milky-way band sits at a believable
    // tilt instead of hugging the horizon.
    const gal = new THREE.Vector3(0.32, 0.55, -0.74).normalize();

    this.uniforms = {
      topColor: { value: new THREE.Color("#2d3f6b") },
      skyMid: { value: new THREE.Color("#3a5a90") },
      horizonColor: { value: new THREE.Color("#ff8a4a") },
      hazeColor: { value: new THREE.Color("#ff9a5a") },
      sunColor: { value: new THREE.Color("#ff8a45") },
      sunDir: { value: new THREE.Vector3(0.3, 0.2, 0.4) },
      moonDir: { value: new THREE.Vector3(-0.3, 0.5, -0.4) },
      galDir: { value: gal },
      night: { value: 0.3 },
      time: { value: 0 },
      gold: { value: 0 },
      goldColor: { value: new THREE.Color("#ff9a4a") },
      cloudCover: { value: 0.12 },
      cloudCol: { value: new THREE.Color("#dfe8f5") },
      cloudLit: { value: new THREE.Color("#ffffff") },
      cloudDark: { value: new THREE.Color("#5a5560") },
    };

    const oct = quality === "low" ? 2 : 3;
    const skyGeo = new THREE.SphereGeometry(3600, 48, 32);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: this.uniforms,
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
        uniform vec3 topColor;
        uniform vec3 skyMid;
        uniform vec3 horizonColor;
        uniform vec3 hazeColor;
        uniform vec3 sunColor;
        uniform vec3 sunDir;
        uniform vec3 moonDir;
        uniform vec3 galDir;
        uniform vec3 goldColor;
        uniform vec3 cloudCol;
        uniform vec3 cloudLit;
        uniform vec3 cloudDark;
        uniform float night;
        uniform float time;
        uniform float gold;
        uniform float cloudCover;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash(i);
          float b = hash(i + vec2(1.0, 0.0));
          float c = hash(i + vec2(0.0, 1.0));
          float d = hash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }
        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < OCT; i++) {
            v += a * vnoise(p);
            p = p * 2.03 + vec2(1.7, 9.2);
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec3 dir = normalize(vWorld);
          float y = dir.y;

          // Three-stop day/night gradient: horizon -> mid sky -> zenith.
          // The two ramps are short so the low band of sky over the skyline is
          // already blue at noon instead of a bleached white strip.
          vec3 col = mix(horizonColor, skyMid, smoothstep(-0.02, 0.22, y));
          col = mix(col, topColor, smoothstep(0.02, 0.60, y));
          // Below the skyline fade to a darker, dirt-tinted ground haze.
          col = mix(col, horizonColor * 0.42, smoothstep(0.02, -0.16, y));
          float haze = smoothstep(0.12, 0.0, abs(y - 0.015));
          col = mix(col, hazeColor, haze * 0.20);

          // Mie-style forward scatter: brighten the sky toward the sun and pull
          // the low horizon toward warm haze near the sun's azimuth.
          float sd = max(dot(dir, sunDir), 0.0);
          float above = smoothstep(-0.10, 0.05, sunDir.y);
          vec3 lowSun = mix(sunColor, goldColor, smoothstep(0.28, 0.02, sunDir.y));
          col += lowSun * pow(sd, 5.0) * 0.10 * above;
          col += sunColor * pow(sd, 1.6) * 0.05;

          // Sun disc with a crisp limb (bright enough to bloom) plus a warm halo.
          float sunDisc = smoothstep(0.99972, 0.99992, dot(dir, sunDir));
          float sunGlow = pow(sd, 900.0);
          float sunHalo = pow(sd, 26.0);
          col += lowSun * (sunDisc * 6.0 + sunGlow * 2.4) * above;
          col += lowSun * sunHalo * 0.35 * above;

          // Moon disc opposite the sun, cool limb + faint surrounding glow.
          float md = max(dot(dir, moonDir), 0.0);
          float moonDisc = smoothstep(0.99976, 0.99994, md);
          float moonGlow = pow(md, 400.0);
          float moonHalo = pow(md, 30.0);
          vec3 moonCol = vec3(0.82, 0.87, 1.0);
          col += moonCol * moonDisc * 3.0 * night;
          col += vec3(0.5, 0.6, 0.9) * (moonGlow * 0.7 + moonHalo * 0.10) * night;

          // Faint milky-way band along the galactic plane, only at night.
          float band = smoothstep(0.62, 0.0, abs(dot(dir, galDir)));
          if (band > 0.001 && night > 0.01) {
            float mw = fbm(dir.xz * 6.0 + 3.0);
            vec3 mwCol = mix(vec3(0.35, 0.40, 0.62), vec3(0.75, 0.70, 0.62), mw);
            col += mwCol * band * night * (0.05 + 0.06 * mw);
          }

          // Short golden-hour band: warm light concentrated near the horizon on
          // the sun's side, strongest when the sun is low but still up.
          if (gold > 0.001) {
            float az = max(dot(normalize(vec2(dir.x, dir.z)), normalize(vec2(sunDir.x, sunDir.z))), 0.0);
            float gBand = smoothstep(0.55, 0.0, abs(y - 0.03)) * (0.45 + 0.55 * az);
            col += goldColor * gBand * gold * 0.55;
          }

          // Layered drifting cloud bands (two parallax altitudes) projected onto
          // the sky dome. Underside picks up warm city light glow after dark.
          if (cloudCover > 0.02 && y > 0.03) {
            float h = clamp(y, 0.06, 1.0);
            vec2 base = dir.xz / h;
            float c1 = fbm(base * 1.15 + vec2(time * 0.010, time * 0.004));
            float c2 = fbm(base * 2.35 + vec2(-time * 0.017, time * 0.006) + 12.0);
            // Coverage, not just tint: an overcast front has to close the gaps in
            // the noise, otherwise 0.95 cover still leaves two thirds of the dome
            // blue. The thresholds slide down with cover so the deck stitches
            // itself shut instead of only getting greyer.
            float shut = smoothstep(0.30, 0.92, cloudCover);
            float t1 = mix(0.52, 0.06, shut);
            float t2 = mix(0.58, 0.18, shut);
            float d1 = smoothstep(t1, t1 + 0.30, c1);
            float d2 = smoothstep(t2, t2 + 0.32, c2);
            float bandMask = smoothstep(0.03, 0.20, y) * smoothstep(0.95, 0.30, y);
            float dens = clamp((d1 * 0.75 + d2 * 0.35) * cloudCover * (0.4 + 0.6 * bandMask), 0.0, 0.97);
            if (dens > 0.01) {
              float lit = smoothstep(0.35, 0.95, fbm(base * 1.15 + sunDir.xz * 0.05 + vec2(time * 0.010, time * 0.004)));
              vec3 underside = mix(cloudDark, goldColor, 0.20 * gold);
              underside = mix(underside, underside + vec3(0.30, 0.16, 0.07), night * 0.5); // sodium city glow
              vec3 cloudCol3 = mix(underside, cloudCol, 0.45 + 0.55 * lit);
              cloudCol3 = mix(cloudCol3, cloudLit, lit * 0.35 * (1.0 - night * 0.6));
              col = mix(col, cloudCol3, dens);
            }
          }

          gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
        }
      `.replace(/OCT/g, String(oct)),
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.skyMesh.frustumCulled = false;
    // Draw the dome after the opaque city. Its material is created before every
    // city material, so without this the BackSide sphere sorted first and its
    // expensive cloud fbm ran for every covered pixel before buildings overwrote
    // it. depthWrite stays false, so the depth buffer now rejects hidden sky.
    this.skyMesh.renderOrder = 1000;
    this.group.add(this.skyMesh);

    this._buildStars();
    this._buildClouds();

    this.hemi = new THREE.HemisphereLight(0x8fb4e8, 0x1a1a1c, 0.7);
    scene.add(this.hemi);

    this.key = new THREE.DirectionalLight(0xffe6cc, 2.5);
    this.key.position.set(120, 220, 80);
    this.key.castShadow = true;
    this._configureShadow();
    scene.add(this.key);
    scene.add(this.key.target);

    this.ambient = new THREE.AmbientLight(0x2a3550, 0.14);
    scene.add(this.ambient);

    this.sunDir = new THREE.Vector3();
    this.moonDir = new THREE.Vector3();
    this.lightDir = new THREE.Vector3();
    this.fog = new THREE.Fog(0x9a7a6e, 220, 1650);
    scene.fog = this.fog;

    this.envMap = null;
    this._envScene = null;

    this.weatherType = "clear";
    this.weatherIntensity = 0;
    this.weatherCover = 0;
    this.wetness = 0;
    this.lightingDetail = "standard";
    this._baseline = {
      fogColor: new THREE.Color(),
      fogNear: 0,
      fogFar: 0,
      hemi: 0,
      key: 0,
      top: new THREE.Color(),
      horizon: new THREE.Color(),
      mid: new THREE.Color(),
      haze: new THREE.Color(),
      goldColor: new THREE.Color(),
      gold: 0,
      cloudCover: 0.12,
      cloudCol: new THREE.Color(),
      cloudLit: new THREE.Color(),
      cloudDark: new THREE.Color(),
      exposure: 1,
      stars: 0,
      clouds: 0,
      cloudColor: new THREE.Color(),
    };

    this.setHour(18.35);
  }

  _configureShadow() {
    const { size, span } = shadowMapConfig(
      this.quality,
      this.shadowDetail,
      this.lean,
      this.shadowRelief,
    );
    const cam = this.key.shadow.camera;
    cam.left = -span;
    cam.right = span;
    cam.top = span;
    cam.bottom = -span;
    cam.near = 1;
    cam.far = 520;
    this.key.shadow.mapSize.set(size, size);
    // Bias is a distance, so it belongs to the texel, not to the preset. Both
    // terms used to be fixed numbers fitted for the 1280 map: on a 4096 map that
    // much offset floats a shadow off the wall it came from, and on a coarse map
    // it lets the surface re-absorb its own shadow. Deriving them from metres per
    // texel keeps contact shadows attached at every tier.
    const texel = (2 * span) / size;
    this.key.shadow.bias = -clamp(texel * 0.0028, 0.00008, 0.0004);
    this.key.shadow.normalBias = clamp(texel * 0.42, 0.018, 0.05);
    // The projection matrix only rebuilds when the renderer finds no map to draw
    // into, so the disposal below is what makes a preset change take effect; do
    // it explicitly as well so the two are not coupled.
    cam.updateProjectionMatrix();
    if (this.key.shadow.map) {
      this.key.shadow.map.dispose();
      this.key.shadow.map = null;
    }
  }

  setQuality(q, shadowDetail = this.shadowDetail) {
    this.quality = q;
    this.shadowDetail =
      shadowDetail === "low" || shadowDetail === "high" ? shadowDetail : "auto";
    this._configureShadow();
  }

  setShadowDetail(detail) {
    const next = detail === "low" || detail === "high" ? detail : "auto";
    if (next === this.shadowDetail) return;
    this.shadowDetail = next;
    this._configureShadow();
  }

  setShadowRelief(relief) {
    const value = Number(relief);
    const next = Number.isFinite(value) ? clamp(Math.round(value), 0, 4) : 0;
    if (next === this.shadowRelief) return;
    this.shadowRelief = next;
    this._configureShadow();
  }

  setLightingDetail(detail) {
    this.lightingDetail = ["low", "standard", "high"].includes(detail)
      ? detail
      : "standard";
    this.setHour(this.hour);
  }

  _setStarFade(v) {
    // Stars fade in with `night`; drive the shader uniform, not PointsMaterial.
    if (this.starMat && this.starMat.uniforms && this.starMat.uniforms.uNight) {
      this.starMat.uniforms.uNight.value = v;
    }
  }

  _buildStars() {
    const rnd = mulberry32(1337);
    const count = 1500;
    const pos = new Float32Array(count * 3);
    const aSize = new Float32Array(count);
    const aPhase = new Float32Array(count);
    const aColor = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const theta = rnd() * Math.PI * 2;
      const phi = Math.acos(0.06 + rnd() * 0.94);
      const r = 3100;
      pos[i * 3] = Math.sin(phi) * Math.cos(theta) * r;
      pos[i * 3 + 1] = Math.cos(phi) * r;
      pos[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * r;
      // Mostly faint, a handful of bright anchor stars that clearly read.
      const bright = rnd();
      aSize[i] = 1.4 + bright * bright * 4.2;
      aPhase[i] = rnd() * Math.PI * 2;
      // Slight colour spread: cool blue-white with the occasional warm star.
      const warm = rnd();
      if (warm > 0.86) {
        aColor[i * 3] = 1.0;
        aColor[i * 3 + 1] = 0.82;
        aColor[i * 3 + 2] = 0.62;
      } else if (warm > 0.5) {
        aColor[i * 3] = 0.86;
        aColor[i * 3 + 1] = 0.92;
        aColor[i * 3 + 2] = 1.0;
      } else {
        aColor[i * 3] = 0.7;
        aColor[i * 3 + 1] = 0.8;
        aColor[i * 3 + 2] = 1.0;
      }
      const dim = 0.5 + bright * 0.5;
      aColor[i * 3] *= dim;
      aColor[i * 3 + 1] *= dim;
      aColor[i * 3 + 2] *= dim;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("aSize", new THREE.BufferAttribute(aSize, 1));
    geo.setAttribute("aPhase", new THREE.BufferAttribute(aPhase, 1));
    geo.setAttribute("aColor", new THREE.BufferAttribute(aColor, 3));
    this.starMat = new THREE.ShaderMaterial({
      uniforms: { uNight: { value: 0 }, uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aPhase;
        attribute vec3 aColor;
        uniform float uNight;
        uniform float uTime;
        varying vec3 vColor;
        varying float vA;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float tw = 0.62 + 0.38 * sin(uTime * 1.4 + aPhase);
          gl_PointSize = aSize * (0.8 + 0.35 * tw);
          vColor = aColor;
          vA = clamp(uNight, 0.0, 1.0) * tw;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vA;
        void main() {
          float d = length(gl_PointCoord - vec2(0.5));
          float a = smoothstep(0.5, 0.0, d);
          a *= a;
          float o = a * vA;
          if (o < 0.01) discard;
          gl_FragColor = vec4(vColor, o);
        }
      `,
    });
    this.stars = new THREE.Points(geo, this.starMat);
    this.stars.frustumCulled = false;
    this.group.add(this.stars);
  }

  _buildClouds() {
    const { canvas, ctx } = createCanvas(256, 128);
    const g = ctx.createRadialGradient(128, 70, 8, 128, 64, 120);
    g.addColorStop(0, "rgba(255,255,255,0.55)");
    g.addColorStop(0.4, "rgba(255,255,255,0.22)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 128);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.cloudMat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      fog: false,
      color: 0xdfe8f5,
    });
    this.clouds = new THREE.Group();
    const rnd = mulberry32(99);
    // A near, brighter band and a far, larger dimmer band for layered depth.
    for (let i = 0; i < 14; i++) {
      const s = new THREE.Sprite(this.cloudMat);
      const a = rnd() * Math.PI * 2;
      const r = 900 + rnd() * 1500;
      s.position.set(Math.cos(a) * r, 300 + rnd() * 480, Math.sin(a) * r);
      const sc = 420 + rnd() * 700;
      s.scale.set(sc, sc * (0.32 + rnd() * 0.2), 1);
      s.userData.speed = 1.5 + rnd() * 3;
      this.clouds.add(s);
    }
    this.group.add(this.clouds);
  }

  setHour(hour) {
    this.hour = ((hour % 24) + 24) % 24;
    const k = blendKey(this.hour);

    // Sun position: rises in the east (+X), sets in the west (-X).
    const dayFrac = (this.hour - 6.2) / 12.6;
    const theta = clamp(dayFrac, 0, 1) * Math.PI;
    const elev = Math.sin(theta);
    const az = lerp(Math.PI / 2, -Math.PI / 2, clamp(dayFrac, 0, 1));
    // Cap the noon height at ~46°: a sun straight overhead only lights
    // horizontal surfaces and flattens every facade into shadow, while a lower
    // arc rakes real direct light down the streets all day.
    const yCap = 0.72;
    const y = Math.min(elev * 0.9, yCap);
    const flat = Math.sqrt(Math.max(0.0001, 1 - y * y));
    const azX = Math.sin(az) * Math.max(0.2, 1 - Math.abs(dayFrac - 0.5) * 0.3);
    const azZ = Math.cos(az) * 0.35;
    // Rotate the whole arc ~30° off the street grid. Sunlight running straight
    // down the road axis lights every lane uniformly and casts shadows that
    // hide along the kerb; a skewed arc rakes building shadows across the
    // asphalt and gives each street a lit and a shaded side.
    const rot = 0.52;
    const rx = azX * Math.cos(rot) - azZ * Math.sin(rot);
    const rz = azX * Math.sin(rot) + azZ * Math.cos(rot);
    const azLen = Math.hypot(rx, rz) || 1;
    this.sunDir.set((rx / azLen) * flat, y, (rz / azLen) * flat);

    // Moon rides the opposite arc, so it climbs as the sun drops.
    const nightFrac = (((this.hour + 12) % 24) - 6.2) / 12.6;
    const mTheta = clamp(nightFrac, 0, 1) * Math.PI;
    this.moonDir
      .set(
        Math.sin(lerp(Math.PI / 2, -Math.PI / 2, clamp(nightFrac, 0, 1))),
        Math.max(0.22, Math.sin(mTheta) * 0.9),
        Math.cos(mTheta) * 0.4,
      )
      .normalize();

    const sunAbove = this.sunDir.y > 0.02;
    this.lightDir.copy(sunAbove ? this.sunDir : this.moonDir);
    this.night = k.night;

    // Derived atmosphere colours (do not touch the palette keys, just enrich).
    const mid = tmpC.copy(k.top).lerp(k.horizon, 0.22).clone();
    const haze = tmpC.copy(k.horizon).lerp(WHITE, 0.1).lerp(k.fog, 0.3).clone();
    // Golden hour peaks when the sun is low but still (or just) above the horizon.
    const sy = this.sunDir.y;
    const gold =
      smoothstep(0.3, 0.06, Math.abs(sy)) *
      smoothstep(-0.14, -0.02, sy) *
      (1 - k.night * 0.25);
    const goldColor = tmpC.copy(k.horizon).lerp(GOLD_WARM, 0.45).clone();
    const cloudCover = clamp(
      0.1 + 0.06 * (1 - k.night) + 0.14 * gold,
      0.08,
      0.34,
    );

    this.uniforms.topColor.value.copy(k.top);
    this.uniforms.skyMid.value.copy(mid);
    this.uniforms.horizonColor.value.copy(k.horizon);
    this.uniforms.hazeColor.value.copy(haze);
    this.uniforms.sunColor.value.copy(k.sun);
    this.uniforms.sunDir.value.copy(this.sunDir);
    this.uniforms.moonDir.value.copy(this.moonDir);
    this.uniforms.night.value = k.night;
    this.uniforms.gold.value = gold;
    this.uniforms.goldColor.value.copy(goldColor);
    this.uniforms.cloudCover.value = cloudCover;
    // Procedural cloud tints: lit top, mid body, shadowed underside.
    this.uniforms.cloudCol.value.copy(k.horizon).lerp(WHITE, 0.5);
    this.uniforms.cloudLit.value.copy(k.horizon).lerp(WHITE, 0.82);
    this.uniforms.cloudDark.value
      .copy(k.fog)
      .lerp(BLACK, 0.35)
      .lerp(CITY_GLOW, 0.28 * k.night);

    this.hemi.color.copy(k.hs);
    this.hemi.groundColor.copy(k.hg).lerp(CITY_GLOW, 0.28 * k.night);
    this.hemi.groundColor.lerp(GOLD_WARM, 0.28 * gold);
    const fillScale =
      this.lightingDetail === "low"
        ? 0.86
        : this.lightingDetail === "high"
          ? 1.08
          : 1;
    const keyScale =
      this.lightingDetail === "low"
        ? 0.9
        : this.lightingDetail === "high"
          ? 1.1
          : 1;
    this.hemi.intensity = k.hi * (1 + 0.3 * k.night) * fillScale;

    // Warm bounce light so shadows stay soft and coloured, not dead grey.
    this.ambient.color
      .copy(k.hs)
      .lerp(k.horizon, 0.32)
      .lerp(CITY_GLOW, 0.4 * k.night);
    this.ambient.color.lerp(GOLD_WARM, 0.18 * gold);
    this.ambient.intensity =
      (0.14 + 0.07 * (1 - k.night) + 0.05 * gold) * fillScale;

    if (sunAbove) {
      this.key.color.copy(k.sun).lerp(GOLD_WARM, 0.35 * gold);
      this.key.intensity = k.sunI * (1 + 0.08 * gold) * keyScale;
    } else {
      this.key.color.set("#b8ccff");
      this.key.intensity = (0.5 + (1 - k.night) * 0.35) * keyScale;
    }

    // A standing warm lean on top of whatever the hour key asked for, scaled to
    // how high the sun is rather than fixed. Measured on the road band at noon the
    // picture was 24 units bluer than it was red: at that hour the sun itself is
    // already warm, but the hemisphere and the bounce fill are the pale zenith
    // blue, and they carry most of the light on every shaded surface — so midday
    // was the coldest part of the day, which is the opposite of how it feels to
    // stand outside. At dawn and dusk the sun does the warming and this only adds
    // a trace; at noon it pulls the fill back to neutral-warm, which is enough to
    // take the blue cast out without turning the sky into a sunset.
    const dayness = sunAbove ? smoothstep(-0.05, 0.45, sy) : 0;
    const warm = 0.14 + 0.26 * dayness;
    this.key.color.lerp(GOLD_WARM, warm * 0.35);
    this.hemi.color.lerp(GOLD_WARM, warm * 0.85);
    this.ambient.color.lerp(GOLD_WARM, warm * 0.9);

    // Aerial perspective has to add colour, not remove it. The palette's fog is
    // the palest blue in the table, so taking it straight away turned every tower
    // past the third block into a washed cut-out: measured on a noon frame, 19%
    // of the pixels landed within 14 units of pure grey, and 59% at eight in the
    // morning. Pulling the zenith blue into it gives the distance an actual hue to
    // fade toward, and it self-clears at night because the zenith is black there.
    this.fog.color.copy(k.fog).lerp(GOLD_WARM, 0.1 * gold);
    this.fog.color.lerp(k.top, 0.22 * (1 - k.night));
    // Clear air carries the eye further by day: a 1900 m wall of haze turned
    // every distant tower and ridge into a pale cut-out.
    this.fog.near = lerp(420, 150, k.night);
    this.fog.far = lerp(2600, 950, k.night);

    // The grade pass now lifts brightness with a single gamma instead of
    // re-encoding the whole frame a second time, and a gamma cannot invent
    // exposure that the scene never had. So the light budget comes up here, at
    // the one place that owns exposure, and idempotently — multiplying the
    // renderer's value every frame would compound on any state that does not
    // run this update, such as the garage preview.
    this.renderer.toneMappingExposure = k.exp * (1.6 + 0.15 * k.night);

    const starFade = smoothstep(0.35, 0.9, k.night) * 0.9; // same timing as before
    this._setStarFade(starFade);
    this.cloudMat.opacity = 0.42 - k.night * 0.28;
    this.cloudMat.color.copy(k.horizon).lerp(WHITE, 0.55);

    if (Math.abs(this.hour - this._envHour) > 0.9 || this._envHour < 0) {
      this._envHour = this.hour;
      this._buildEnv(k);
    }

    const b = this._baseline;
    b.fogColor.copy(this.fog.color);
    b.fogNear = this.fog.near;
    b.fogFar = this.fog.far;
    b.hemi = this.hemi.intensity;
    b.key = this.key.intensity;
    b.top.copy(this.uniforms.topColor.value);
    b.mid.copy(this.uniforms.skyMid.value);
    b.horizon.copy(this.uniforms.horizonColor.value);
    b.haze.copy(this.uniforms.hazeColor.value);
    b.gold = this.uniforms.gold.value;
    b.goldColor.copy(this.uniforms.goldColor.value);
    b.cloudCover = this.uniforms.cloudCover.value;
    b.cloudCol.copy(this.uniforms.cloudCol.value);
    b.cloudLit.copy(this.uniforms.cloudLit.value);
    b.cloudDark.copy(this.uniforms.cloudDark.value);
    b.exposure = this.renderer.toneMappingExposure;
    b.stars = starFade;
    b.clouds = this.cloudMat.opacity;
    b.cloudColor.copy(this.cloudMat.color);
    this._applyWeather();
  }

  setWeather(type, intensity, cover = 0) {
    this.weatherType = type;
    this.weatherIntensity = intensity;
    // The sky clouds over before the first drop falls and un-clouds after the
    // last one, so `cover` is what the atmosphere is driven by while `intensity`
    // stays the precipitation itself.
    this.weatherCover = cover;
    // Wetness now feeds the shared look: rain soaks fast, snow drips slowly.
    // Tracks the intensity ramp, so it fades back to 0 as the last of it clears.
    const w = intensity || 0;
    this.wetness = type === "rain" ? w : type === "snow" ? w * 0.55 : 0;
    this._applyWeather();
  }

  /** New optional getter other modules may read to drive a wet-road look. */
  getWetness() {
    return this.wetness;
  }

  _applyWeather() {
    const b = this._baseline;
    if (!b) return;
    this.fog.color.copy(b.fogColor);
    this.fog.near = b.fogNear;
    this.fog.far = b.fogFar;
    this.hemi.intensity = b.hemi;
    this.key.intensity = b.key;
    this.uniforms.topColor.value.copy(b.top);
    this.uniforms.skyMid.value.copy(b.mid);
    this.uniforms.horizonColor.value.copy(b.horizon);
    this.uniforms.hazeColor.value.copy(b.haze);
    this.uniforms.gold.value = b.gold;
    this.uniforms.goldColor.value.copy(b.goldColor);
    this.uniforms.cloudCover.value = b.cloudCover;
    this.uniforms.cloudCol.value.copy(b.cloudCol);
    this.uniforms.cloudLit.value.copy(b.cloudLit);
    this.uniforms.cloudDark.value.copy(b.cloudDark);
    this.renderer.toneMappingExposure = b.exposure;
    this._setStarFade(b.stars);
    this.cloudMat.opacity = b.clouds;
    this.cloudMat.color.copy(b.cloudColor);

    // Two different amounts: the grey the sky wears follows the cloud deck,
    // which closes over before the first drop and opens again after the last.
    // Visibility only pays for what is actually falling, so an overcast day
    // stays clear-eyed while a storm fogs up.
    const fall = this.weatherIntensity || 0;
    const w = Math.max(fall, this.weatherCover || 0);
    if (w <= 0.001) return;
    const fogAmt = Math.max(fall, w * 0.55);
    const rain = this.weatherType !== "snow";
    const s = rain ? RAIN_STORM : SNOW_STORM;
    // Snow glare drops at night, so keep some of the warm city palette.
    const cw = rain ? w : w * (1 - 0.42 * this.night);

    this.fog.near = lerp(b.fogNear, s.near, fogAmt * 0.8);
    this.fog.far = lerp(b.fogFar, s.far, fogAmt * 0.84);
    this.fog.color.lerp(s.fog, cw * 0.66);
    this.uniforms.topColor.value.lerp(s.top, cw * 0.62);
    this.uniforms.skyMid.value.lerp(s.top, cw * 0.5);
    this.uniforms.horizonColor.value.lerp(s.horizon, cw * 0.58);
    this.uniforms.hazeColor.value.lerp(s.horizon, cw * 0.5);
    this.hemi.intensity = b.hemi * (1 - (rain ? 0.3 : 0.18) * w);
    this.key.intensity = b.key * (1 - (rain ? 0.66 : 0.72) * w);
    this.renderer.toneMappingExposure =
      b.exposure * (1 - (rain ? 0.12 : 0.06) * w);
    this._setStarFade(b.stars * (1 - w));
    // Storms thicken and flatten the procedural cloud deck, killing gold hour.
    this.uniforms.cloudCover.value = lerp(b.cloudCover, s.cloud, w);
    this.uniforms.cloudCol.value.lerp(s.cloudColor, cw * 0.85);
    this.uniforms.cloudLit.value.lerp(s.cloudColor, cw * 0.7);
    this.uniforms.cloudDark.value.lerp(s.cloudColor, cw * 0.6);
    this.uniforms.gold.value = b.gold * (1 - w * 0.85);
    this.cloudMat.opacity = lerp(b.clouds, s.cloud, w);
    this.cloudMat.color.lerp(s.cloudColor, cw * 0.85);
  }

  _buildEnv(k) {
    // The reflection source is the sharpest cue on the hero object: clearcoat
    // paint (roughness .035) and glass towers mirror this map almost specularly,
    // so a coarse source reads as a smeared highlight. A 512×256 canvas costs a
    // fraction more at boot (warmed with the shaders) and nothing per frame,
    // while the sun disc and city glow land as clean glints instead of blocks.
    const S = 4;
    const { canvas, ctx } = createCanvas(256 * S, 128 * S);
    const grad = ctx.createLinearGradient(0, 0, 0, 128 * S);
    grad.addColorStop(0, "#" + k.top.getHexString());
    grad.addColorStop(0.44, "#" + k.horizon.getHexString());
    grad.addColorStop(0.5, "#" + k.fog.getHexString());
    grad.addColorStop(0.62, "#101216");
    grad.addColorStop(1, "#05060a");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256 * S, 128 * S);

    const sunX = (128 + Math.sin((this.hour / 24) * Math.PI * 2) * 100) * S;
    const sunY = (52 - this.sunDir.y * 34) * S;
    if (this.sunDir.y > -0.1) {
      const g = ctx.createRadialGradient(sunX, sunY, 1, sunX, sunY, 34 * S);
      g.addColorStop(0, "#" + k.sun.getHexString());
      g.addColorStop(0.25, "rgba(255,220,170,0.75)");
      g.addColorStop(1, "rgba(255,200,140,0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 256 * S, 128 * S);
    }
    // What every shaded surface bounces is the sky band of this canvas, and at
    // noon that band is zenith blue: with the key, hemisphere and ambient all
    // leaned warm, the image-based fill was still the reason midday read cold.
    // Multiplying the sky half toward the horizon's warm side tints the bounce
    // itself, so a wall in shade keeps the hour's brightness but loses the cast.
    // The ground half is untouched — it is already neutral, and at night it is
    // nearly all there is, so tinting it would warm the moonlight nobody asked
    // for. Day scales the strength and the sun disc keeps the hour's own colour.
    if (k.night < 0.6) {
      const t = 0.35 * (1 - k.night / 0.6);
      const wg = ctx.createLinearGradient(0, 0, 0, 74 * S);
      wg.addColorStop(
        0,
        `rgba(255, ${Math.round(255 - 150 * t)}, ${Math.round(255 - 205 * t)}, 1)`,
      );
      wg.addColorStop(
        1,
        `rgba(255, ${Math.round(255 - 85 * t)}, ${Math.round(255 - 120 * t)}, 1)`,
      );
      ctx.globalCompositeOperation = "multiply";
      ctx.fillStyle = wg;
      ctx.fillRect(0, 0, 256 * S, 74 * S);
      ctx.globalCompositeOperation = "source-over";
    }
    // dim city light glow at night
    if (k.night > 0.4) {
      const g = ctx.createLinearGradient(0, 58 * S, 0, 78 * S);
      g.addColorStop(0, "rgba(70,60,45,0)");
      g.addColorStop(1, "rgba(255,150,60,0.12)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 58 * S, 256 * S, 20 * S);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    const env = this.pmrem.fromEquirectangular(tex).texture;
    tex.dispose();
    if (this.envMap) this.envMap.dispose();
    this.envMap = env;
    this.scene.environment = env;
  }

  update(dt, focus, camPos) {
    this.uniforms.time.value += dt;
    if (this.starMat)
      this.starMat.uniforms.uTime.value = this.uniforms.time.value;
    if (focus) {
      // The dome must stay centred on the camera, otherwise a lagging camera
      // pushes its far side past the projection far plane and clips a hole.
      this.skyMesh.position.set(
        camPos ? camPos.x : focus.x,
        0,
        camPos ? camPos.z : focus.z,
      );
      this.stars.position.set(focus.x, 0, focus.z);
      this.clouds.position.set(focus.x, 0, focus.z);
      this.clouds.children.forEach((c) => {
        c.position.x += c.userData.speed * dt;
        if (c.position.x > 1700) c.position.x = -1700;
      });
    }
    // Snap the shadow camera's focus to its own texel grid. Moving the light
    // by a fraction of a texel every frame made building shadows crawl and
    // shimmer at speed; a snapped focus keeps each texel on the same patch of
    // world. The snap step is a whole number of texels about 6.5 m wide: with a
    // one-texel step the map was rebuilt almost every frame at speed, and that
    // depth pass is the biggest cost in a moving frame.
    const ox = this.lightDir.x * 180;
    const oy = this.lightDir.y * 200 + 40;
    const oz = this.lightDir.z * 180;
    const ol = Math.hypot(ox, oy, oz) || 1;
    const dx = ox / ol,
      dy = oy / ol,
      dz = oz / ol;
    const rxz = Math.hypot(dz, dx) || 1;
    const rx = dz / rxz,
      rz = -dx / rxz;
    const ux = dy * rz,
      uy = dz * rx - dx * rz,
      uz = -dy * rx;
    const cam = this.key.shadow.camera;
    const mapSize = this.key.shadow.mapSize.x || 1024;
    const texel = (cam.right - cam.left) / mapSize;
    const cell = shadowSnapCell(texel);
    const su =
      Math.round((focus.x * rx + focus.z * rz) / cell) * cell -
      (focus.x * rx + focus.z * rz);
    const sv =
      Math.round((focus.x * ux + focus.z * uz) / cell) * cell -
      (focus.x * ux + focus.z * uz);
    const fx = focus.x + rx * su + ux * sv;
    const fy = uy * sv;
    const fz = focus.z + rz * su + uz * sv;
    this.key.position.set(fx + ox, fy + oy, fz + oz);
    this.key.target.position.set(fx, fy, fz);
    this.key.target.updateMatrixWorld();
    // Whether the depth pass would actually draw a different picture this frame.
    // The focus is snapped to the anchor grid, so a car within the same anchor
    // cell is re-rendering the same shadows into the same map; the caller uses
    // this to skip that pass.
    const prev =
      this._focusPose || (this._focusPose = [NaN, NaN, NaN, NaN, NaN, NaN]);
    this.shadowFocusMoved =
      prev[0] !== fx ||
      prev[1] !== fz ||
      prev[2] !== ox ||
      prev[3] !== oy ||
      prev[4] !== oz ||
      prev[5] !== fy;
    prev[0] = fx;
    prev[1] = fz;
    prev[2] = ox;
    prev[3] = oy;
    prev[4] = oz;
    prev[5] = fy;
  }
}
