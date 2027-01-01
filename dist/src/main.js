// Browser bootstrap: authenticates the session, restores progress, builds the
// renderer/world/game systems, then connects DOM controls to the game loop.
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

import { CAR_BY_ID } from "./data.js";
import {
  loadSave,
  newSave,
  preparePlayerSave,
  setSavePlayer,
  writeSave,
  onSaveWritten,
} from "./storage.js";
import { ProgressSync } from "./cloud-save.js";
import { request } from "./portal-api.js";
import { reportClientError } from "./client-error.js";
import { Input } from "./input.js";
import { GameAudio } from "./audio.js";
import { SkySystem } from "./world/sky.js";
import { WeatherSystem } from "./world/weather.js";
import { World } from "./world/city.js";
import { Effects } from "./car/effects.js";
import { Vehicle } from "./car/vehicle.js";
import { PhysicsWorld } from "./physics.js";
import { ChaseCamera } from "./game/camera.js";
import { Hud, MiniMap, BigMap } from "./ui/hud.js";
import { MenuNav } from "./ui/menuNav.js";
import { SettingsUI } from "./ui/settings.js";
import { padTip, padUi } from "./ui/padLabels.js";
import { Game } from "./game/game.js";
import { Nav } from "./game/nav.js";
import { LocalMulti } from "./game/localMulti.js";
import { Traffic } from "./game/traffic.js";
import { GarageUI } from "./ui/garage.js";
import { DealerUI } from "./ui/dealer.js";
import { SplitLobby } from "./ui/splitLobby.js";
import { SplitGarage } from "./ui/splitGarage.js";
import { SplitVote } from "./ui/splitVote.js";
import { OnlineLobby } from "./online-lobby.js";
import {
  APEX_TOWER,
  crossedTowerEntry,
  getTowerEntryPose,
  shouldRearmTowerEntry,
  shouldReopenTowerEntry,
} from "./world/apex-tower.js";
import {
  gate,
  onSessionEnd,
  onTuningChange,
  portalTuning,
  reportParkour,
  reportRace,
} from "./auth-open.js?v=mainauth2";
import {
  AdaptivePerformance,
  ShadowPacer,
  effectiveRenderScale,
  effectiveTrafficCount,
  shadowInterval,
} from "./adaptive-quality.js";
import { budgetPixelRatio, msaaSamples } from "./adaptive-quality.js";
import { LeaderboardDialog } from "./leaderboard-ui.js";
import { toggleHelper } from "./helper.js";

const $ = (id) => document.getElementById(id);
const nextFrame = () =>
  new Promise((resolve) => {
    let done = false;
    const fin = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    requestAnimationFrame(() => setTimeout(fin, 0));
    setTimeout(fin, 80);
  });

const loading = {
  bar: $("loadingBar"),
  text: $("loadingText"),
  tip: $("loadingTip"),
  screen: $("loading"),
};

const LOAD_TIPS = [
  "Tip: Q and E shift the manual gearbox down and up.",
  "Tip: shift before the limiter cuts power — watch the rev counter.",
  "Tip: tap SPACE to break traction, then feed in throttle to hold the slide.",
  "Tip: drifts and wheelspin recharge NOS faster than cruising.",
  "Tip: brake into a corner to rotate the car, then countersteer out.",
  "Tip: finish 1st to unlock new events across the city.",
  "Tip: the garage installs upgrades and paint instantly.",
  "Tip: press C to switch between chase and bonnet views.",
  "Tip: open the map with M and click to set a navigation route.",
  "Tip: speed traps and drift zones pay cash in free roam.",
  "Tip: the city is dangerous at night — use your headlights.",
];

// Same tips, worded for a controller. Loading text cannot carry icon markup, so
// it names the pad buttons instead of drawing them.
const PAD_TIPS = [
  "Tip: {lb} and {rb} shift the manual gearbox down and up.",
  "Tip: shift before the limiter cuts power — watch the rev counter.",
  "Tip: tap {a} to break traction, then feed in throttle to hold the slide.",
  "Tip: drifts and wheelspin recharge NOS faster than cruising.",
  "Tip: brake into a corner to rotate the car, then countersteer out.",
  "Tip: finish 1st to unlock new events across the city.",
  "Tip: the garage installs upgrades and paint instantly.",
  "Tip: press {b} to switch between chase and bonnet views.",
  "Tip: open the map with D-pad up and click to set a navigation route.",
  "Tip: speed traps and drift zones pay cash in free roam.",
  "Tip: the city is dangerous at night — use your headlights.",
];

let tipIndex = 0;
const tipTimer = setInterval(() => {
  tipIndex = (tipIndex + 1) % LOAD_TIPS.length;
  if (loading.tip)
    loading.tip.textContent = padUi()
      ? padTip(PAD_TIPS[tipIndex])
      : LOAD_TIPS[tipIndex];
}, 2600);

function setLoading(pct, text) {
  if (loading.bar) loading.bar.style.width = `${pct}%`;
  if (loading.text && text) loading.text.textContent = text;
}

async function boot() {
  // Create the audio driver before authentication so the sign-in/create-account
  // gesture can unlock the browser AudioContext. The old lifecycle created it
  // only after gate(), which missed the only user gesture most browsers allow.
  const audio = new GameAudio();
  const primeAudio = () => audio.init();
  window.addEventListener("pointerdown", primeAudio, { once: true, passive: true });
  window.addEventListener("keydown", primeAudio, { once: true });
  // No GPU work at all until the portal reports a live session. The account screen
  // is plain HTML over a black canvas, so the renderer, the city build and the
  // whole post chain now wait for the driver to commit rather than warming up
  // behind a form nobody has filled in yet.
  const leaderboardUI = new LeaderboardDialog({ request, document });
  const driver = await gate();

  const canvas = $("scene");
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    powerPreference: "high-performance",
    // Let the browser present completed frames with less compositor waiting.
    // This is a scheduling hint, not a request to consume all CPU/GPU memory.
    desynchronized: true,
    stencil: false,
  });
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    setLoading(100, "GRAPHICS CONTEXT LOST — reload to retry");
    void reportClientError(new Error("WebGL context lost during game boot"), "boot");
  }, { once: true, passive: false });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  preparePlayerSave(driver.id);
  setSavePlayer(driver.id);
  let save = loadSave();
  const returning = !!save;
  let game = null;
  let storageWarningShown = false;
  const warnStorageFailure = () => {
    if (storageWarningShown) return;
    storageWarningShown = true;
    window.alert(
      "Your career could not be stored in this browser. Cloud saving will keep trying, but this session may be lost if you leave before it syncs.",
    );
  };
  const progress = new ProgressSync({
    request,
    loadLocal: () => game?.save || save,
    persistLocal: (next) => {
      save = next;
      if (game) game.save = next;
      const stored = writeSave(next, { touch: false });
      if (!stored) warnStorageFailure();
      return stored;
    },
    createLocal: newSave,
    onRemoteRestore: () => window.location.reload(),
  });
  onSaveWritten((_save, touch, stored) => {
    if (!stored) warnStorageFailure();
    if (touch) progress.changed();
  });
  setLoading(24, "RESTORING CAREER");
  await progress.initialize();
  save = save || newSave();
  if (progress.persistenceFailed) warnStorageFailure();
  // The preset follows the GPU on a fresh career. A machine that boots straight
  // into a browser can hand WebGL a software rasteriser until the driver is
  // ready — that is the "everything is slow the morning after" case, and low is
  // the only playable preset then.
  const gl = renderer.getContext();
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  // Chrome reports names like "AMD Radeon(TM) RX 7600", with the trademark mark
  // between the vendor and the model. The plain /radeon rx/ test never matched
  // that, so every AMD card fell through to the integrated branch. Strip the
  // marks first so the card is classified by its model name.
  const gpu = (dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : "")
    .replace(/\((tm|r)\)|[\u00ae\u2122]/gi, "")
    .trim();
  const softwareGL =
    /swiftshader|llvmpipe|software (rasterizer|adapter)|microsoft basic/i.test(
      gpu,
    );
  // Integrated graphics share system memory and have very little fill bandwidth
  // per clock, so on a laptop Radeon/Intel the frame budget is dominated by how
  // many pixels the passes touch and how many bodies the sim steers — not by the
  // shader math. These machines get a leaner scene at the same native resolution
  // so smoothness improves without the picture going soft.
  const integrated =
    !softwareGL &&
    !/radeon rx|radeon pro|geforce|nvidia|apple m\d|arc a\d/i.test(gpu) &&
    /amd radeon|intel.*(hd|uhd|iris)|uhd graphics|hd graphics/i.test(gpu);
  // Mid-range mobile discrete parts (Radeon RX 5xxx/6xxx, GeForce MX/GT, low
  // RTX) share the integrated story: small dies, shared memory bandwidth and
  // no headroom for soft shadows or supersampling. Treating them as lean keeps
  // the drive smooth instead of thrashing the adaptive governor mid-race.
  const weakDiscrete =
    /radeon rx [56]\d{3}|geforce (mx|gt)|mx \d/i.test(gpu);
  // The line the 4K preset draws itself along. A GPU with its own memory can be
  // asked for more pixels, more bodies and more shadow depth; an integrated one
  // shares system memory and lives on fill bandwidth, so for it the preset may
  // only change what happens *inside* the pixels already being drawn.
  const leanGpu = integrated || softwareGL || weakDiscrete;
  const adaptiveQuality = new AdaptivePerformance();
  // A software rasteriser on a cold boot is a per-session accident, not a
  // preference, so it parks in a runtime flag instead of the save. Writing the
  // degraded preset into localStorage is what made every later session start
  // soft and slow — the morning after always looked worse than the night before.
  let parkedLow = softwareGL;
  if (!returning) {
    // Balanced is the neutral boot default; software rendering starts in
    // Performance mode because pixels are its dominant cost.
    save.settings.quality = softwareGL ? "low" : "medium";
  } else if (save.settings.hwQuality) {
    // One-time repair of saves an older build poisoned with quality 'low'.
    if (save.settings.quality === "low")
      save.settings.quality = save.settings.hwQuality;
    delete save.settings.hwQuality;
  }
  // Mark older saves as having passed through the three-mode selector without
  // changing a graphics choice the player already made.
  if (!save.settings.q4k) {
    save.settings.q4k = true;
  }
  const effQuality = () =>
    parkedLow ? "low" : save.settings.quality || "medium";
  const quality = effQuality();
  // Scene population that scales with the preset. Steered-and-drawn bodies are
  // the cheapest smoothness win on an integrated GPU — every traffic car is a
  // draw call plus steering, collision and routing work each frame — and it
  // touches no pixels, so it never makes the picture softer. An iGPU gets a
  // leaner target at every preset; discrete hardware keeps the busy city.
  // Traffic is simulated, collision-tested and drawn on the same fixed clock as
  // the player. Keep the city alive, but reserve headroom for the driver instead
  // of spending the entire frame budget on distant cars.
  const trafficBase = (q) =>
    q === "ultra"
      ? leanGpu
        ? softwareGL
          ? 8
          : 38
        : 52
      : q === "high"
        ? leanGpu
          ? softwareGL
            ? 8
            : 34
          : 46
      : q === "low"
        ? leanGpu
          ? softwareGL
            ? 8
            : 10
          : 14
          : leanGpu
            ? softwareGL
              ? 8
              : 24
            : 34;
  // The owner's traffic control scales this preset's own number rather than
  // replacing it, so an integrated GPU still starts from its lean target and only
  // ever gets thinner or thicker around it.
  const trafficTarget = (q) =>
    effectiveTrafficCount(
      trafficBase(q) *
        (portalTuning.trafficScale ?? 1) *
        ((save.settings.trafficDensity ?? 100) / 100),
      adaptiveQuality.profile,
    );
  // At high speed the player covers more road per frame and distant traffic
  // contributes little to the picture, but it still costs routing, collision
  // and draw work. Keep normal traffic at city speeds and reserve headroom for
  // the driving car/camera only when the car is moving fast enough to expose
  // that work as a hitch.
  const drivingTrafficTarget = (q, speedKmh = 0) => {
    const reserve = speedKmh > 170 ? 0.62 : speedKmh > 90 ? 0.8 : 1;
    return Math.max(0, Math.round(trafficTarget(q) * reserve));
  };
  const renderScaleFactor = () =>
    effectiveRenderScale(
      save.settings.renderScale ?? 100,
      adaptiveQuality.profile,
    );
  const effectsFactor = () =>
    save.settings.effectsQuality === "low"
      ? 0.78
      : save.settings.effectsQuality === "high"
        ? 1.12
        : 1;
  // Soft PCF is sixteen taps per fragment instead of four, and on this class of
  // GPU that filter is the single largest line in the frame: measured back to
  // back at 1080p, 55.6 ms per render with the soft disk against 34.0 ms with
  // plain PCF, i.e. twenty milliseconds of the frame spent blurring an edge two
  // pixels wide. An integrated GPU has to spend its pixels on the city, not on
  // the penumbra, so the lean path keeps the hard filter at every preset. The
  // edge is not actually softer for it either: with the shadow map holding only
  // thirty-one texels per metre, the sixteen taps are interpolating a step that
  // is already that wide, and plain PCF leaves the contact shadow crisper.
  renderer.shadowMap.type =
    leanGpu || quality === "low" ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
  // The canvas remains full-screen and grows with the browser window. Discrete
  // GPUs get a true 4K ceiling (3840x2160 = 8.3 million pixels) so the QUALITY
  // preset can render a real 4K buffer on a 4K panel and on a smaller high-DPI
  // panel. The adaptive governor scales this buffer down whenever the measured
  // frame time cannot hold 60 fps, so the ceiling is a quality target and not a
  // fixed cost. Integrated GPUs (see the budget in pixelRatio()) top out at
  // 1080p-class pixels instead. Browser software renderers have a much smaller
  // practical GPU budget than discrete cards. Capping their post-processing
  // target prevents the city boot from taking the tab down before the first
  // playable frame appears.
  const MAX_PIXELS = softwareGL ? 1600 * 900 : 3840 * 2160;
  const baseRatio = () => {
    const q = effQuality();
    const dpr = window.devicePixelRatio || 1;
    // QUALITY (ultra) is handled in pixelRatio(): it targets the true 4K pixel
    // budget directly, so a 1080p panel supersamples to 3840x2160 and a 4K
    // panel renders at its native size. The adaptive governor multiplies that
    // target and can step it down to a 1080p-equivalent buffer when needed.
    if (q === "high")
      return Math.min(2, Math.max(1, dpr)) * renderScaleFactor();
    // The low preset used to render at CSS resolution and let the browser
    // stretch it, which on any scaled panel (Windows 125%, retina) is a
    // deliberately blurry picture. A real GPU buys its frames from traffic,
    // shadows and bloom instead, so the buffer stays native. Only the software
    // fallback, where pixels are the whole cost, still keeps the downscale.
    if (q === "low")
      return (
        (parkedLow ? Math.min(1, dpr) : Math.min(1.5, Math.max(1, dpr))) *
        renderScaleFactor()
      );
    return Math.min(1.5, Math.max(1, dpr)) * renderScaleFactor();
  };
  const pixelRatio = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    // Performance mode is a frame-rate preset, not merely a lower shadow
    // preset. On a 2x-DPR laptop the old path still rendered the full city and
    // all post passes at up to 1.5x DPR, which could push 4K-sized buffers
    // through bloom and grading even though the selector said PERFORMANCE.
    // Cap that mode at 1080p-equivalent pixels; high/quality modes retain the
    // larger display budget, while software rendering keeps its stricter cap.
    const q = effQuality();
    // An integrated GPU shares system memory and has no fill-rate headroom to
    // supersample a small window up to 4K. It tops out at 1080p-class pixels in
    // every preset (including QUALITY), and the adaptive governor scales that
    // buffer down further when a frame runs late. Discrete GPUs keep the full
    // 4K ceiling in QUALITY.
    const budget = softwareGL
      ? 1600 * 900
      : q === "low" || leanGpu
        ? 1920 * 1080
        : MAX_PIXELS;
    const cap = Math.sqrt(budget / (w * h));
    if (q === "ultra") {
      // The QUALITY preset starts at the full budget regardless of panel size or
      // DPR: 100% render scale is 3840x2160 on discrete hardware and 1080p-class
      // pixels on an integrated GPU, lower slider values shrink it, and values
      // above 100% cannot exceed the ceiling. The adaptive profile then
      // multiplies the target; at the bottom level (0.5) this is a 1080p buffer
      // on discrete hardware, which clears 60 fps on a fill-bound GPU.
      const saved = Math.min(100, save.settings.renderScale ?? 100);
      return (
        cap * effectiveRenderScale(saved, adaptiveQuality.profile)
      );
    }
    const raw = baseRatio();
    // Cap the *base* ratio first, then apply the adaptive render-scale factor,
    // so every governor level actually shrinks the framebuffer even when the
    // display budget already clipped it (4K / high-DPI).
    return budgetPixelRatio(raw, adaptiveQuality.profile.renderScale, cap);
  };
  renderer.setPixelRatio(pixelRatio());
  renderer.setSize(window.innerWidth, window.innerHeight);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    62,
    window.innerWidth / window.innerHeight,
    0.1,
    4000,
  );
  camera.position.set(0, 6, -12);

  setLoading(8, "Calibrating sky and atmosphere…");
  await nextFrame();
  const sky = new SkySystem(scene, renderer, quality, leanGpu);
  sky.setShadowDetail(save.settings.shadowQuality || "auto");
  sky.setLightingDetail(save.settings.lightingQuality || "standard");
  sky.setHour(save.timeOfDay ?? 18.35);

  setLoading(26, "Paving 40 kilometres of road…");
  await nextFrame();
  const chunkOverride = Number(
    new URLSearchParams(window.location.search).get("chunk"),
  );
  const world = new World(
    scene,
    renderer,
    sky,
    quality,
    leanGpu,
    Number.isFinite(chunkOverride) && chunkOverride > 0
      ? chunkOverride
      : softwareGL
        ? 16
        : null,
  );
  const weather = new WeatherSystem(scene);
  // The starting sky the owner asked for. The weather scheduler keeps running from
  // there, so this is a starting condition and not a lock on the whole session.
  if (portalTuning.weather) weather.set(portalTuning.weather, true);

  setLoading(64, "Warming up the tyre model…");
  await nextFrame();
  const effects = new Effects(scene, quality, leanGpu);
  const physics = new PhysicsWorld(scene, world, effects);

  const owned = save.owned[save.active] || save.owned.sp320;
  const def = CAR_BY_ID[save.active] || CAR_BY_ID.sp320;
  audio.applySettings(save.settings);
  const player = new Vehicle(scene, def, owned.upgrades, owned.cosmetics, {
    isPlayer: true,
    effects,
    audio,
    x: save.position?.x ?? -640,
    z: save.position?.z ?? 402,
    yaw: save.position?.yaw ?? 0,
    headlights: true,
    fuel: owned.fuel ?? 100,
    damage: owned.damage ?? 0,
  });
  player.setNight(sky.night);

  const chase = new ChaseCamera(camera, world);
  const input = new Input(canvas, save.settings.controls);

  const hud = new Hud();
  const minimap = new MiniMap();
  const bigmap = new BigMap();
  const menuNav = new MenuNav();
  const nav = new Nav(scene);
  const traffic = new Traffic(scene, nav.graph, {
    world,
    effects,
    count: trafficTarget(quality),
    avoid: player.pos,
  });
  traffic.setNight(sky.night);

  // A dashboard change reaches a driver who is already out on the city. The purse
  // reads the tuning itself on every payout; traffic density and the sky live in
  // these two objects, so the heartbeat hands them here. The sky eases in the way
  // the scheduler's own change does rather than snapping, and traffic thins or
  // fills out as cars despawn, so neither interrupts the drive.
  onTuningChange((tuning) => {
    if (traffic && traffic.setCount)
      traffic.setCount(trafficTarget(effQuality()));
    if (tuning.weather && weather.type !== tuning.weather)
      weather.set(tuning.weather, false);
  });

  const sceneMsaaSamples = () =>
    msaaSamples(effQuality(), {
      lean: leanGpu,
      relief: adaptiveQuality.level,
      antiAliasing: save.settings.antiAliasing || "auto",
    });
  const sceneTarget = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    samples: sceneMsaaSamples(),
  });
  const composer = new EffectComposer(renderer, sceneTarget);
  // OutputPass and grade swap twice, so target 1 only holds fullscreen postprocessing.
  composer.renderTarget1.samples = 0;
  composer.renderTarget1.depthBuffer = false;
  composer.setPixelRatio(pixelRatio());
  composer.setSize(window.innerWidth, window.innerHeight);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.34,
    0.45,
    0.86,
  );
  composer.addPass(bloom);

  // Final look pass. OutputPass tone maps AND encodes to sRGB even when it is
  // not the last pass (it reads renderer.outputColorSpace unconditionally), so
  // the buffer arriving here is already display-encoded. Encoding it a second
  // time is what made the frame look soft: it cuts mid-band local contrast from
  // a slope of 1.22 to 0.71 while lifting mid grey from .56 to .77, which reads
  // as a milky, out-of-focus picture rather than a dark one. So this pass grades
  // in display space directly and only lifts brightness with a gamma.
  //
  // Dropping OutputPass and doing its ACES curve plus the sRGB encode inside
  // this pass was tried and measured: the frame shifted by up to 51 levels on
  // 8-bit values, and the two-pass chain was no slower (35.9 ms against
  // 36.9 ms over 21 interleaved gl.finish() frames). The conversion is worth
  // exactly one full-resolution buffer, and this is where it stays.
  const GradeShader = {
    uniforms: {
      tDiffuse: { value: null },
      resolution: { value: new THREE.Vector2(1, 1) },
      amount: { value: 0.85 },
      saturation: { value: 1.1 },
      contrast: { value: 1.06 },
      split: { value: 0.45 },
      lift: { value: 0 },
      gamma: { value: 1.85 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform sampler2D tDiffuse;
      uniform vec2 resolution;
      uniform float amount;
      uniform float saturation;
      uniform float contrast;
      uniform float split;
      uniform float lift;
      uniform float gamma;
      varying vec2 vUv;
      void main() {
        // 1.5 texels rather than 1: a one-texel mask only touches the very
        // finest structure and rings on it, while this radius lifts the edges
        // that read as detail — kerbs, mullions, panel gaps, lane paint.
        vec3 c = texture2D(tDiffuse, vUv).rgb;
        // Downscaled Performance mode disables sharpening. Avoid four full-screen
        // texture reads in that path; the remaining grade is unchanged.
        if (amount > 0.0) {
          vec2 r = 1.5 / resolution;
          vec3 blur = (
            texture2D(tDiffuse, vUv + vec2(0.0, r.y)).rgb +
            texture2D(tDiffuse, vUv - vec2(0.0, r.y)).rgb +
            texture2D(tDiffuse, vUv + vec2(r.x, 0.0)).rgb +
            texture2D(tDiffuse, vUv - vec2(r.x, 0.0)).rgb
          ) * 0.25;
          // A flat gain on the detail term is what makes a strong unsharp mask
          // ring: the brightest edges already sit near clipping, so adding to them
          // paints a white halo into the neighbour pixel. Taper the detail as it
          // grows instead — mid-strength structure (kerbs, mullions, lane paint,
          // tarmac grain) gets the full extra bite and only the extreme edges are
          // held back.
          vec3 detail = c - blur;
          float dm = max(max(abs(detail.r), abs(detail.g)), abs(detail.b));
          detail *= mix(1.0, 0.42 / (0.30 + dm), smoothstep(0.05, 0.26, dm));
          c += detail * amount;
        }
        // Brightness compensation only. The old second encode lifted mid grey by
        // roughly this much, but it did it with a fixed 2.2 curve that flattened
        // every edge on the way up. A single pow at 1.45 puts the exposure back
        // where the eye is used to it and keeps ~40% more edge contrast.
        c = pow(max(c, vec3(0.0)), vec3(1.0 / gamma));

        float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(luma), c, saturation);
        c = clamp((c - 0.5) * contrast + 0.5, 0.0, 1.0);
        // Split tone: cool the shadows, warm the highlights. Sunlit concrete and
        // shaded concrete are both grey in the source, which is why a clear
        // afternoon frame measured as flat as an overcast one — the shadow side of
        // a street covers most of the picture and carries no hue at all. Only the
        // near-neutral pixels get the tone: applied to the whole frame it cancelled
        // out the blue of a bright sky (noon measured flatter with it than without),
        // and a hue that only touches grey adds colour without taking any away.
        float spread = max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b);
        float achroma = 1.0 - smoothstep(0.02, 0.17, spread);
        // Both ends of the split lean warm now. The shadow end used to be pushed
        // blue, which is what a clear sky does bounce onto a wall — but against a
        // blue sky, blue tarmac and blue glass it made the whole frame cool in the
        // way a white-balanced security camera is cool. It keeps a little lift so
        // shaded stone still separates from sunlit stone, only now that lift is
        // nearly neutral. The highlight end goes further into amber, so what the
        // sun touches is the warm half of the picture.
        vec3 tone = mix(vec3(0.955, 0.984, 1.045), vec3(1.135, 1.0, 0.812), smoothstep(0.16, 0.74, luma));
        c *= mix(vec3(1.0), tone, split * achroma);
        // The contrast step pushes anything under about .04 to pure black. That is
        // fine in daylight and ruinous after dark: unlit facades, the far end of an
        // empty street and everything under an overhang all live in that band, and
        // crushing them throws away the only detail a night frame has left. The
        // lift uniform is zero by day, so daylight is untouched.
        float toe = 1.0 - smoothstep(0.0, 0.13, luma);
        c = clamp(c + toe * lift * vec3(0.072, 0.06, 0.046), 0.0, 1.0);
        gl_FragColor = vec4(c, 1.0);
      }`,
  };
  const grade = new ShaderPass(GradeShader);
  composer.addPass(new OutputPass());
  composer.addPass(grade);

  function syncMsaa() {
    const want = sceneMsaaSamples();
    const rt = composer.renderTarget2;
    if (rt.samples !== want) {
      rt.samples = want;
      rt.dispose();
    }
  }

  function applyPostLook() {
    syncMsaa();
    const dpr = window.devicePixelRatio || 1;
    // The post chain works at the composer buffer size, which can be lower
    // than the canvas while adaptive resolution relief is active during a drive.
    const ratio = bufferPixelRatio || pixelRatio();
    // Keep a restrained sharpen pass even when performance mode renders below
    // display DPR. Disabling it made adaptive/performance frames visibly blurry
    // after the browser upscaled the smaller composer buffer.
    sharpenBase = (effQuality() === "ultra" ? 1.02 : 0.9) * effectsFactor();
    const w = window.innerWidth;
    const h = window.innerHeight;
    const q = effQuality();
    const bloomScale =
      (q === "low"
        ? 0.24
        : q === "ultra" && !leanGpu
          ? 0.6
          : q === "medium"
            ? 0.42
            : 0.5) *
      effectsFactor() *
      adaptiveQuality.profile.bloomScale;
    bloom.setSize(
      Math.round(w * ratio * bloomScale),
      Math.round(h * ratio * bloomScale),
    );
    grade.uniforms.resolution.value.set(
      Math.max(1, w * ratio),
      Math.max(1, h * ratio),
    );
  }

  // What the post chain and the canvas were last built for. The scene is drawn
  // into the composer's buffer, and rebuilding that buffer is one cheap call
  // (measured 0.1-0.2 ms, plus one frame of allocation), so a governor step can
  // shrink it at any speed and the driver gets the relief while moving. The
  // canvas backing store is the costly one (34-150 ms per resize), so its size
  // only follows at a stop or behind a full-screen panel.
  let bufferPixelRatio = 0;
  let canvasPixelRatio = 0;
  let postLevel = 0;
  let sharpenBase = 0.85;
  function applyBuffer(ratio = pixelRatio()) {
    if (ratio !== bufferPixelRatio) {
      const w = window.innerWidth;
      const h = window.innerHeight;
      composer.setPixelRatio(ratio);
      composer.setSize(w, h);
      bufferPixelRatio = ratio;
    }
    applyPostLook();
  }
  function applyRes() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const ratio = pixelRatio();
    renderer.setPixelRatio(ratio);
    renderer.setSize(w, h);
    canvasPixelRatio = ratio;
    applyBuffer(ratio);
    postLevel = adaptiveQuality.level;
  }
  function applyQualityPost() {
    // Multisampling lives in the framebuffer's layout, so a preset change has to
    // throw the scene target away for it to take effect on the next frame.
    syncMsaa();
    applyRes();
  }
  applyQualityPost();

  game = new Game({
    scene,
    renderer,
    camera: chase,
    cameraObject: camera,
    composer,
    bloom,
    sky,
    world,
    effects,
    player,
    input,
    audio,
    hud,
    minimap,
    bigmap,
    save,
    nav,
    traffic,
    physics,
    weather,
    VehicleClass: Vehicle,
    menuScreen: $("menuScreen"),
    pauseScreen: $("pauseScreen"),
    mapScreen: $("mapScreen"),
    guideScreen: $("guideScreen"),
    volumeRange: $("volumeRange"),
  });
  game.adaptiveQuality = adaptiveQuality;

  setLoading(86, "Unlocking the garage…");
  await nextFrame();

  window.game = game;
  game.driver = driver;
  // The owner can end this session from the dashboard while the car is moving.
  // The heartbeat hears it on the next tick; the career is written first so being
  // signed out never costs the driver the distance they just drove.
  onSessionEnd(async () => {
    game.saveNow();
    await progress.flush();
  });
  game.portalRace = (ms, raceId, position) => reportRace(ms, raceId, position);
  game.portalParkour = (seconds, course) => reportParkour(seconds, course);
  // Every prize purse reads this live object, and the heartbeat refreshes the
  // multiplier while the driver is out on the city, so a reward change made on the
  // dashboard is in the next payout rather than the next page load.
  game.portalTuning = portalTuning;
  game.garageUI = new GarageUI(game);
  game.dealerUI = new DealerUI(game);
  game.multi = new LocalMulti(game);
  game.splitLobby = new SplitLobby(game);
  game.splitGarage = new SplitGarage(game);
  game.vote = new SplitVote(game);
  game.onlineLobby = new OnlineLobby(game);
  game.flushOnlineSave = async () => {
    game.saveNow();
    return progress.flush();
  };
  if (save.nav && isFinite(save.nav.x) && isFinite(save.nav.z)) {
    nav.setDestination(
      save.nav.x,
      save.nav.z,
      typeof save.nav.label === "string" ? save.nav.label : null,
      true,
    );
  }
  nav.setBeaconVisible(false);
  game.begin();
  if (softwareGL) {
    game.toast(
      "SOFTWARE RENDERING",
      "Hardware acceleration is off",
      "Restart the browser for full speed and sharpness.",
      "",
    );
  }

  const params = new URLSearchParams(window.location.search);
  if (params.has("play")) {
    $("menuScreen").classList.add("hidden");
    game.startRun();
    if (params.has("x")) {
      game.player.setPose(
        Number(params.get("x")),
        Number(params.get("z")),
        Number(params.get("yaw")) || 0,
      );
      chase.snap(game.player);
    }
    if (params.has("auto")) {
      game.debugAuto = true;
      game.debugSteer = Number(params.get("steer")) || 0;
      game.player.manual = false;
    }
    if (params.has("hour")) {
      game.debugHour = Number(params.get("hour"));
      game.setHour(game.debugHour);
    }
    if (params.has("orbit")) {
      const radius = Number(params.get("r")) || 7;
      const height = Number(params.get("h")) || 1.6;
      chase.orbitAround(
        0,
        { x: game.player.pos.x, z: game.player.pos.z },
        radius,
        height,
        0,
      );
      if (params.has("a")) chase.orbitAngle = Number(params.get("a"));
    }
    if (params.has("race"))
      setTimeout(() => game.startRace(params.get("race")), 60);
    if (params.has("garage")) setTimeout(() => game.openGarage(), 90);
    if (params.has("dealer")) setTimeout(() => game.openDealer(), 90);
    if (params.has("map")) setTimeout(() => game.openMap(), 90);
    if (params.has("nav")) {
      const [nx, nz] = String(params.get("nav")).split(",").map(Number);
      if (isFinite(nx) && isFinite(nz)) {
        setTimeout(
          () => game.setNavDestination(nx, nz, "TEST WAYPOINT", true),
          120,
        );
      }
    }
    if (params.has("traffic") && game.traffic) {
      const p = game.player;
      const fx = Math.sin(p.yaw),
        fz = Math.cos(p.yaw);
      const rx = Math.cos(p.yaw),
        rz = -Math.sin(p.yaw);
      game.traffic.cars.slice(0, 4).forEach((car, i) => {
        const dist = 16 + i * 11;
        const side = i % 2 ? 4.4 : -4.4;
        const x = p.pos.x + fx * dist + rx * side;
        const z = p.pos.z + fz * dist + rz * side;
        car.pos.set(x, 0, z);
        car.yaw = p.yaw;
        car.route = [
          { x, z },
          { x: x + fx * 140, z: z + fz * 140 },
        ];
        car.idx = 1;
        car.speed = car.maxSpeed * 0.7;
        car.root.position.set(x, 0, z);
        car.root.rotation.y = car.yaw;
      });
    }
    if (params.has("hud")) $("hud").classList.remove("hidden");
  }

  // menu info
  const saveInfo = $("menuSaveInfo");
  if (saveInfo) {
    const wins = save.wins || 0;
    saveInfo.textContent = returning
      ? `CAREER LOADED · ${def.brand} ${def.name} · $${Math.round(save.money).toLocaleString("en-US")} · ${wins} WIN${wins === 1 ? "" : "S"}`
      : "No career yet — a starter BAVARIS is waiting at the APEX GARAGE.";
  }
  const startLabel = $("btnStartLabel");
  if (startLabel)
    startLabel.textContent = returning ? "CONTINUE CAREER" : "START ENGINE";

  // A shader program links the first time something is drawn with it, and the
  // link blocks that frame. The city carries a thousand materials, so the cost
  // used to arrive in pieces while driving: a second when a district's facades
  // came over the horizon for the first time, a second and a half when the
  // garage opened, half a second at the race grid. Asking for every program up
  // front turns those scattered freezes into one stretch of the loading bar —
  // and the driver does the linking off the main thread, so the frames
  // underneath it keep running.
  //
  // The city is drawn two different ways: straight to the canvas for the
  // split-screen cells, and into the composer's half-float buffer for
  // everything else. Those are two output colour spaces, and three.js keys a
  // separate program per material for each — so compiling only the screen set
  // leaves the whole linear set to link during the first seconds of play,
  // which is where the remaining quarter-second stalls were coming from.
  setLoading(90, "Warming shaders…");
  await nextFrame();
  // The light set the first rendered frame will see has to exist before the
  // programs are linked. world.update() parks the landmark fixtures on its
  // first call; a program compiled while they still count as visible carries a
  // different light count, so the first frames of play relinked a dozen
  // programs in one frame — a multi-second freeze on slow GPUs.
  if (game.world && game.sky && game.player)
    game.world.primeLightState(game.sky.night, game.player.pos);
  renderer.setRenderTarget(composer.renderTarget1);
  await renderer.compileAsync(scene, camera);
  renderer.setRenderTarget(null);
  await renderer.compileAsync(scene, camera);
  // One real frame through the post chain, behind the loading panel: the shadow
  // depth passes and the bloom mips are their own programs and nothing else
  // asks for them. Frustum culling is skipped for that single draw so every
  // vertex buffer of the city reaches the GPU here: the rest uploaded the
  // first time a district came into view, a half-second stall on the opening
  // drive out of the garage.
  const unculled = [];
  scene.traverse((o) => {
    if (o.frustumCulled) {
      o.frustumCulled = false;
      unculled.push(o);
    }
  });
  composer.render();
  for (const o of unculled) o.frustumCulled = true;
  // Both showrooms are their own WebGL context, so neither shares a program with
  // the city. Building and linking them here is what keeps the click that opens
  // them from freezing the menu.
  await game.garageUI.warm(def, owned.cosmetics);
  await game.dealerUI.warm(def, owned.cosmetics);

  setLoading(100, "Ready.");
  await new Promise((r) => setTimeout(r, 420));
  clearInterval(tipTimer);
  loading.screen.classList.add("hidden");

  // Start the menu soundtrack as soon as the authenticated menu is ready. If
  // authentication unlocked audio, this begins immediately; otherwise the
  // pre-auth gesture listeners above and the menu controls resume it safely.
  audio.init();
  audio.startMenuMusic();

  window.addEventListener("resize", () => {
    const w = window.innerWidth,
      h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    applyRes();
  });

  // ── menu / screens ────────────────────────────────────────
  const unlockAudio = () => {
    audio.init();
    if (game.state === "menu") audio.startMenuMusic();
  };
  window.addEventListener("pointerdown", unlockAudio, { once: true, passive: true });
  window.addEventListener("keydown", unlockAudio, { once: true });

  $("btnStart").addEventListener("click", () => {
    if (!returning && firstTimePrompt && !firstTimePrompt.classList.contains("hidden")) return;
    startCareer();
  });

  $("btnLocal").addEventListener("click", () => {
    audio.ui();
    game.openSplitLobby();
  });

  $("btnResetProgress").addEventListener("click", async () => {
    if (
      !window.confirm(
        "Erase your career, cars and money? This cannot be undone.",
      )
    )
      return;
    const reset = await progress.reset();
    if (!reset) {
      window.alert(
        "Your career could not be reset. Your progress is still here; check your connection and try again.",
      );
      return;
    }
    window.location.reload();
  });

  document.querySelectorAll("[data-close]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.close;
      if (id === "mapScreen") game.closeMap();
      else if (id === "settingsScreen") settingsUI.close();
      else if (id === "pauseScreen") game.closePause();
      else if (id === "guideScreen") $("guideScreen").classList.add("hidden");
      else if (id === "garageScreen" && game.garageUI) game.garageUI.close();
      else if (id === "dealerScreen" && game.dealerUI) game.dealerUI.close();
      else if (id === "multiScreen") game.cancelSplitLobby();
      else if (id === "onlineScreen") game.onlineLobby.leave();
      else if (id === "leaderboardScreen") leaderboardUI.close();
      else $(id)?.classList.add("hidden");
    });
  });

  $("btnResume").addEventListener("click", () => game.closePause());
  $("btnSaveQuit").addEventListener("click", () => {
    const split = game._pausedFrom === "split";
    if (!split) game.saveNow();
    game.closePause();
    $("menuScreen").classList.remove("hidden");
    game.returnToMenu();
  });

  $("btnResultRetry").addEventListener("click", () => game.retryRace());
  $("btnResultContinue").addEventListener("click", () =>
    game.continueAfterRace(),
  );
  $("btnSplitRematch").addEventListener("click", () => game.splitRematch());
  $("btnSplitVote").addEventListener("click", () => game.vote.open());
  $("btnSplitFree").addEventListener("click", () => game.splitFreeRoam());

  function applyShadowFilter(q = effQuality()) {
    const shadowPref = save.settings.shadowQuality || "auto";
    const soft =
      shadowPref !== "low" &&
      (shadowPref === "high" || q === "high" || q === "ultra") &&
      !leanGpu;
    if (
      renderer.shadowMap.type !==
      (soft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap)
    ) {
      renderer.shadowMap.type = soft
        ? THREE.PCFSoftShadowMap
        : THREE.PCFShadowMap;
      scene.traverse((o) => {
        if (!o.material) return;
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
          m.needsUpdate = true;
        });
      });
    }
  }

  // Every preset change lands here: the button and the boot-time repair both
  // drive the same re-apply, so nothing can half-change.
  function applyQuality(q) {
    sky.setQuality(q, save.settings.shadowQuality || "auto");
    sky.setLightingDetail(save.settings.lightingQuality || "standard");
    world.quality = q;
    if (traffic && traffic.setCount) traffic.setCount(trafficTarget(q));
    applyShadowFilter(q);
    applyQualityPost();
    renderer.shadowMap.needsUpdate = true;
  }

  function applyAdvanced(settings = save.settings, section = "all") {
    save.settings = settings;
    if (section === "all" || section === "traffic") {
      if (traffic && traffic.setCount)
        traffic.setCount(trafficTarget(effQuality()));
    }
    if (section === "all" || section === "shadow") {
      sky.setShadowDetail(save.settings.shadowQuality || "auto");
      applyShadowFilter();
      renderer.shadowMap.needsUpdate = true;
    }
    if (section === "all" || section === "lighting") {
      sky.setLightingDetail(save.settings.lightingQuality || "standard");
    }
    if (section === "all" || section === "antiAliasing") syncMsaa();
    if (section === "all" || section === "effects") applyPostLook();
    if (section === "all" || section === "renderScale") applyRes();
  }

  // Settings owns the quality/volume controls now; a manual preset ends the
  // software park only when it asks for more than the parked low-cost path.
  const settingsUI = new SettingsUI(
    game,
    input,
    menuNav,
    (q) => {
      if (q !== "low") parkedLow = false;
      applyQuality(effQuality());
    },
    applyAdvanced,
  );
  game.settingsUI = settingsUI;

  // New drivers get a non-blocking choice before their first run. Returning
  // careers never see this. A new driver who chooses the tutorial can read the
  // existing manual and then use its explicit completion button to start.
  const firstTimePrompt = $("firstTimePrompt");
  const firstTimeStart = $("firstTimeStartButton");
  const startCareer = () => {
    firstTimePrompt?.classList.add("hidden");
    firstTimeStart?.classList.add("hidden");
    audio.init();
    audio.ui();
    $("menuScreen").classList.add("hidden");
    game.startRun();
  };
  if (!returning && firstTimePrompt) {
    firstTimePrompt.classList.remove("hidden");
    firstTimePrompt.querySelector("[data-first-time-known]")?.addEventListener("click", startCareer);
    firstTimePrompt.querySelector("[data-first-time-new]")?.addEventListener("click", () => {
      firstTimePrompt.classList.add("hidden");
      firstTimeStart?.classList.remove("hidden");
      settingsUI.open();
      settingsUI.selectTab($("settingsTabGuide"));
    });
  }
  firstTimeStart?.addEventListener("click", () => {
    settingsUI.close();
    startCareer();
  });
  $("btnSettings").addEventListener("click", () => {
    audio.ui();
    settingsUI.open();
  });
  $("btnPauseSettings").addEventListener("click", () => {
    audio.ui();
    settingsUI.open();
  });
  $("hudHelpButton").addEventListener("click", () => {
    audio.ui();
    // Pause before opening the shared chatbot so the car never moves underneath
    // the overlay. The same conversation is used from the sign-in screen.
    if (game.state === "play" || game.state === "split") game.openPause();
    if (game.state !== "paused") return;
    toggleHelper();
  });

  window.addEventListener("keydown", (e) => {
    if (e.code === "Escape") {
      if (!$("guideScreen").classList.contains("hidden")) {
        $("guideScreen").classList.add("hidden");
      } else if (game.state === "map") {
        game.closeMap();
      } else if (game.state === "paused") {
        game.closePause();
      } else if (game.state === "garage") {
        game.garageUI?.close();
      } else if (game.state === "dealer") {
        game.dealerUI?.close();
      } else if (!$("onlineScreen").classList.contains("hidden")) {
        game.onlineLobby?.leave();
      } else if (game.state === "lobby") {
        if (!game.splitLobby?.handleEscape()) game.cancelSplitLobby();
      } else if (game.state === "play" || game.state === "split") {
        if (game.vote && game.vote.isOpen) game.vote.close();
        else game.openPause();
      }
    }
    if (e.code === "KeyM" && game.state === "map") game.closeMap();
  });

  let last = performance.now();
  let rawDt = 1 / 60;
  let shadowT = 0;
  // A shadow refresh is a full depth render of the city. Starting one on a
  // frame that already missed its slot turns a late frame into a 50-70 ms drop,
  // so a refresh only starts on an on-time frame unless the map is overdue. The
  // pacer stretches the cadence on GPUs where a refresh keeps overrunning.
  let shadowPace = new ShadowPacer();
  let shadowPending = false;
  let shadowPendingClean = false;
  let cellView = false;

  // Coming back from sleep or a long tab switch can leave the frame budget stale
  // even though the machine is healthy again. Reset the shadow ladder to native.
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      // Saves are handed to idle time while the car is moving, so a tab that is
      // closed or frozen mid-drive would otherwise lose the last payout. Hidden
      // is the last moment the page is guaranteed to get work done.
      hiddenAt = performance.now();
      game._flushSave();
      return;
    }
    const hiddenFor = hiddenAt ? performance.now() - hiddenAt : 0;
    hiddenAt = 0;
    if (hiddenFor < 30000) {
      // A quick alt-tab must not throw away the relief the machine earned.
      // Keep the level and only restart the measurement window.
      adaptiveQuality.resetWindow();
      return;
    }
    adaptiveQuality.reset();
    sky.setShadowRelief(0);
    world.performanceRelief = 0;
    applyQualityPost();
    traffic.setCount(trafficTarget(effQuality()));
    renderer.shadowMap.needsUpdate = true;
  });

  // Simulation steps are fixed at 60 Hz and the loop catches up to wall time.
  // Passing one clamped dt per frame made the entire city run in slow motion
  // whenever the frame rate dipped under 20 fps, which read as "the game is
  // slow" rather than "the game is laggy" — and a small step is also what keeps
  // a fast car from tunnelling a 0.5 m wall.
  const SIM_STEP = 1 / 60;
  const SIM_MAX = 12;
  let simAcc = 0;
  // A display frame is not locked to the 60 Hz tick: on a high-refresh screen
  // some frames run no tick and a few run two, and a slow frame runs several.
  // Drawing the car at the last tick made it advance in bursts, and handing the
  // chase rig the tick block as its time made the view surge and hold every
  // frame — the shake the driver reported. Keep the tick before the last one
  // and blend the drawn car and the camera target between the two ticks by the
  // fraction of a tick the frame has reached.
  let tickPrev = { x: 0, y: 0, z: 0, yaw: 0, ramp: 0 };
  let tickCurr = { x: 0, y: 0, z: 0, yaw: 0, ramp: 0 };
  const viewPose = { x: 0, y: 0, z: 0, yaw: 0 };
  let tickSeen = false;
  // ChaseCamera reads the car through fields and two direction methods. This
  // proxy reports the blended render pose while speed, drift, roll and boost
  // stay the live simulation values, so nothing is mutated for the frame.
  let viewCarProxy = null;
  let viewCarTarget = null;
  function viewCar(car, pose) {
    viewPose.x = pose.x;
    viewPose.y = pose.y;
    viewPose.z = pose.z;
    viewPose.yaw = pose.yaw;
    if (viewCarProxy === null || viewCarTarget !== car) {
      viewCarTarget = car;
      viewCarProxy = new Proxy(car, {
        get(target, prop) {
          if (prop === "pos") return viewPose;
          if (prop === "y") return viewPose.y;
          if (prop === "yaw") return viewPose.yaw;
          if (prop === "forward")
            return () => ({
              x: Math.sin(viewPose.yaw),
              z: Math.cos(viewPose.yaw),
            });
          if (prop === "left")
            return () => ({
              x: Math.cos(viewPose.yaw),
              z: -Math.sin(viewPose.yaw),
            });
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }
    return viewCarProxy;
  }
  let towerPrevX = game.player.pos.x;
  let towerPrevZ = game.player.pos.z;
  let towerPrevYaw = game.player.yaw;
  let towerEntryLatched = false;
  let towerOnlineOpened = false;
  let trafficSpeedTier = -1;
  let reliefApplyPending = false;

  function animate(now) {
    requestAnimationFrame(animate);
    rawDt = Math.min(0.25, (now - last) / 1000 || 0.016);
    const dt = Math.min(0.05, rawDt);
    last = now;
    if (shadowPending) {
      shadowPending = false;
      shadowPace.observe(rawDt, shadowPendingClean);
    }

    input.setMenuMode(game.state !== "play" && game.state !== "split");
    input.pollGamepad();
    settingsUI.update();
    simAcc = Math.min(
      simAcc + Math.min(rawDt, SIM_STEP * SIM_MAX),
      SIM_STEP * SIM_MAX,
    );
    let simSteps = 0;
    const plannedSteps = Math.min(
      SIM_MAX,
      Math.floor((simAcc + 1e-9) / SIM_STEP),
    );
    if (plannedSteps > 0) menuNav.update(input);
    const presentationDt = plannedSteps * SIM_STEP;
    // Cumulative rAF timestamps can land a few ulps short of an exact tick.
    while (simAcc + 1e-9 >= SIM_STEP && simSteps < SIM_MAX) {
      const present = simSteps === plannedSteps - 1;
      const stepPlayer = game.player;
      if (stepPlayer) {
        tickPrev.x = stepPlayer.pos.x;
        tickPrev.y = stepPlayer.y || 0;
        tickPrev.z = stepPlayer.pos.z;
        tickPrev.yaw = stepPlayer.yaw;
        tickPrev.ramp = stepPlayer.rampPitch || 0;
      }
      game.update(SIM_STEP, {
        presentation: present,
        presentationDt,
        camera: game.state !== "play",
      });

      // APEX Tower is the only entry to online play. Check each fixed step so a
      // fast frame cannot carry the car through the doorway and back out before
      // the segment is tested. Watch the lobby's session lifetime rather than
      // its visible overlay: transport setup can hide the panel while active.
      if (shouldReopenTowerEntry(towerOnlineOpened, game.onlineLobby)) {
        world.setTowerEntryOpen(true);
        towerOnlineOpened = false;
      }
      if (game._towerEntryRearm) {
        towerEntryLatched = false;
        game._towerEntryRearm = false;
      }
      const towerPlayer = game.player;
      const towerPos = towerPlayer.pos;
      if (
        game.state === "play" &&
        !game.raceManager?.active &&
        !game.parkourBusy() &&
        !towerOnlineOpened
      ) {
        if (
          !towerEntryLatched &&
          crossedTowerEntry(towerPrevX, towerPrevZ, towerPos.x, towerPos.z)
        ) {
          towerEntryLatched = true;
          const pose = getTowerEntryPose();
          const returnPose = {
            x: towerPrevX,
            z: towerPrevZ,
            yaw: towerPrevYaw,
          };
          towerPlayer.setPose(pose.x, pose.z, pose.yaw);
          game.camera.snap(towerPlayer);
          towerOnlineOpened = true;
          game.openTowerGate(returnPose);
        } else if (
          shouldRearmTowerEntry(towerEntryLatched, towerPos.x, towerPos.z)
        ) {
          // One visit activates once. Any exit from the bounded approach rearms
          // it, including a sideways departure without crossing z = 42.
          towerEntryLatched = false;
        }
      }
      towerPrevX = towerPos.x;
      towerPrevZ = towerPos.z;
      towerPrevYaw = towerPlayer.yaw;

      // Action edges belong to the first step of the frame; without this a
      // shift, a gear change or a menu press would fire once per substep.
      if (simSteps === 0) input.endFrame();
      simAcc = Math.max(0, simAcc - SIM_STEP);
      simSteps++;
    }

    // The chase rig follows the blended render pose with the true frame time on
    // every play frame, including a high-refresh frame that ran no fixed tick.
    // Using the tick block as the camera's dt made its speed alternate from one
    // frame to the next, which read as the camera shaking while driving.
    if (game.state === "play" && game.player) {
      const p = game.player;
      tickCurr.x = p.pos.x;
      tickCurr.y = p.y || 0;
      tickCurr.z = p.pos.z;
      tickCurr.yaw = p.yaw;
      tickCurr.ramp = p.rampPitch || 0;
      if (!tickSeen) {
        tickSeen = true;
        Object.assign(tickPrev, tickCurr);
      }
      const alpha = Math.min(1, Math.max(0, simAcc / SIM_STEP));
      let dYaw = tickCurr.yaw - tickPrev.yaw;
      dYaw = Math.atan2(Math.sin(dYaw), Math.cos(dYaw));
      // A reset, tow or tower teleport must land on the new pose at once, not
      // sweep across the city for a frame.
      const jumped =
        Math.hypot(tickCurr.x - tickPrev.x, tickCurr.z - tickPrev.z) > 6 ||
        Math.abs(dYaw) > 1.2 ||
        Math.abs(tickCurr.y - tickPrev.y) > 3;
      const pose = viewPose;
      pose.x = jumped ? tickCurr.x : tickPrev.x + (tickCurr.x - tickPrev.x) * alpha;
      pose.y = jumped ? tickCurr.y : tickPrev.y + (tickCurr.y - tickPrev.y) * alpha;
      pose.z = jumped ? tickCurr.z : tickPrev.z + (tickCurr.z - tickPrev.z) * alpha;
      pose.yaw = jumped ? tickCurr.yaw : tickPrev.yaw + dYaw * alpha;
      p.root.position.set(pose.x, pose.y, pose.z);
      p.root.rotation.y = pose.yaw;
      p.root.rotation.x = jumped
        ? tickCurr.ramp
        : tickPrev.ramp + (tickCurr.ramp - tickPrev.ramp) * alpha;
      const racing = !!(game.raceManager && game.raceManager.active);
      game.camera.update(rawDt, viewCar(p, pose), racing ? null : input);
    }

    // Change the pooled traffic count only when crossing a speed tier; avoiding
    // a rebuild on every frame keeps this relief itself off the frame budget.
    const speedKmh = game.player?.speedKmh ?? 0;
    const nextTrafficSpeedTier = speedKmh > 170 ? 2 : speedKmh > 90 ? 1 : 0;
    if (nextTrafficSpeedTier !== trafficSpeedTier) {
      trafficSpeedTier = nextTrafficSpeedTier;
      traffic.setCount(drivingTrafficTarget(effQuality(), speedKmh));
    }

    // Bloom is a neon tool. In daylight a 0.34-strength threshold at 0.86
    // blooms white lane paint, pale facades and the sky into a milky veil, so
    // daytime keeps only a trace of it for the sun and headlights.
    const night = sky.night;
    bloom.strength =
      (0.08 + 0.26 * night) *
      effectsFactor() *
      adaptiveQuality.profile.bloomScale;
    bloom.threshold = 0.95 - 0.09 * night;

    // The grade follows the light, not the clock. Daylight wants bite: full
    // sharpen, a saturation and contrast lift to keep it from reading flat.
    // After dark the same numbers work against the frame — unsharp amplifies the
    // dither in the blacks, saturation pushes neon past clipping into the bloom,
    // and contrast crushes the shadow detail that is the only thing left to see.
    // Each of these is a straight line to the daytime values, so dusk inherits a
    // blend rather than a switch and golden hour looks the same as it did.
    grade.uniforms.amount.value = sharpenBase * (1 - 0.34 * night);
    // Brightness the old second encode used to hand out for free is now a single
    // gamma, so the exposure lands where the eye expects without flattening the
    // edges on the way up. It rises slightly after dark: with almost no mid-band
    // signal left in a moonlit street, the toe of the curve is what keeps the
    // shadow readable, and there are few enough edges down there to trade away.
    grade.uniforms.gamma.value = 1.85 + 0.1 * night;
    // ACES rolls bright daylight off toward white, and the sunlit city is bright
    // everywhere at once, so noon measured 28 units of channel spread against 36
    // after dark — the day frame was the flatter of the two. The night end of
    // these lines is unchanged; only daylight gets the colour and separation back.
    // Saturation stays where the daylight fix put it; contrast comes down,
    // because around mid grey it was doing the same job the sharper curve now
    // does for real, and at night it was crushing the shadows it should reveal.
    grade.uniforms.saturation.value = 1.22 - 0.23 * night;
    grade.uniforms.contrast.value = 1.04 - 0.045 * night;
    // Strongest split by day, when the shadow side of a street fills the frame;
    // at night the neon already carries the colour and a strong tone would tint it.
    grade.uniforms.split.value = 0.72 - 0.42 * night;
    grade.uniforms.lift.value = 0.75 * night;

    // Shadows follow the sun, not the car: the player's own shadow is now painted
    // by its footprint on the body (see Vehicle._updateShadowBlob), which frees
    // the depth map to be a slow pass again. Everything still in it is static
    // stone and steel, and a static caster cannot go stale.
    // What *can* go stale is the map itself: the frustum rides along with the car,
    // so a building that has just entered it stays unshadowed until the next
    // refresh — the fast tier trades refresh rate for that distance. It is a
    // daylight trade only. After dark the key light is the moon at its floor
    // intensity, and a shadow that arrives nineteen metres late in that light is
    // not a shadow anyone can see, while the depth pass it costs is the most
    // expensive thing in the frame.
    shadowT += Math.min(dt, 1 / 30);
    const moving = game.player ? game.player.speedKmh > 4 : false; // Daylight is where a stale map shows: the frustum rides with the car, so at
    // six refreshes a second every building that has just entered it stands in
    // full sun with no shadow for a sixth of a second. While the car is moving
    // the depth pass now runs at frame rate, and only the dark hours keep the
    // cheap cadence — a moonlit shadow nobody can see is not worth the fill.
    // On top of the parkour tower or the viaduct deck, though, frame rate is the
    // wrong answer twice over: the frustum is centred on the car, so at 120 m the
    // same pass that covered four blocks now sweeps the whole skyline, and the
    // buildings whose shadows would arrive late are forty metres tall and seen
    // edge-on. Fifteen refreshes a second keeps the depth pass off the frame
    // budget without changing anything the eye can resolve up there.
    const aloft = game.player ? game.player.y > 45 : false;
    // Frame rate while moving in daylight is kept: at 40 m/s the snapped frustum
    // has crossed several texels every frame, so nothing below frame rate would
    // be skipped anyway and the depth pass only buys back stalls by letting
    // building shadows arrive a metre late.
    // Verified rather than assumed in split: with the renderer synchronised by
    // gl.finish() after every frame, forcing the depth pass on all three cells
    // cost no measurable time (12.05 ms against 13.76 ms skipped, 671 casters
    // into the 1792 px map), so the extra refreshes are free and the freshness
    // stays.
    // The focus is snapped to the shadow map's own texel grid and traffic is not
    // a caster, so a driver parked at a lights or creeping through a jam is
    // asking for a depth pass whose output is the map already holding. Only a
    // frame that moved the frustum down a texel can change the picture. In split
    // the map is centred on the host's car while the other drivers roll through
    // it, so a still host does not mean a still picture and the pass stays on.
    const splitDriving = !!game.multi && game.multi.active;
    // The parkour towers are dense landmarks. Their shadow casters enter the
    // moving frustum as the driver approaches, so refreshing the full city depth
    // map can monopolize the same frame the car is trying to stop on the
    // inspection line. The car's own footprint shadow remains live; while the
    // car is moving in either approach zone, keep the last stable landmark map
    // instead of starting a multi-frame full-city depth render. Stopped cars can
    // still refresh the map for a clean inspection view.
    const nearParkourTower =
      Math.hypot(
        game.player.pos.x - APEX_TOWER.x,
        game.player.pos.z - APEX_TOWER.z,
      ) <
        APEX_TOWER.width / 2 + 96 ||
      world.jumpTower &&
      Math.hypot(
        game.player.pos.x - world.jumpTower.x,
        game.player.pos.z - world.jumpTower.z,
      ) <
        world.jumpTower.half + 96;
    const shadowStep = nearParkourTower
      ? Math.max(
          4,
          shadowInterval({
            moving,
            night,
            aloft,
            lean: leanGpu,
            split: splitDriving,
            quality: effQuality(),
            relief: adaptiveQuality.profile.shadowRelief,
          }),
        )
      : shadowInterval({
          moving,
          night,
          aloft,
          lean: leanGpu,
          split: splitDriving,
          quality: effQuality(),
          relief: adaptiveQuality.profile.shadowRelief,
        });
    const shadowPaced = shadowStep * shadowPace.scale;
    const onTimeFrame = rawDt <= 1 / 55;
    const shadowOverdue = shadowT >= shadowPaced * 2;
    if (
      !(nearParkourTower && moving) &&
      shadowT >= shadowPaced &&
      (shadowOverdue || onTimeFrame) &&
      (splitDriving || sky.shadowFocusMoved !== false || physics.hasMovingProps)
    ) {
      renderer.shadowMap.needsUpdate = true;
      shadowT = 0;
      shadowPending = true;
      shadowPendingClean = onTimeFrame;
    }

    // Shops use their own renderers over opaque screens; the hidden city needs no GPU work.
    const hidden3d =
      game.state === "map" ||
      game.state === "garage" ||
      game.state === "dealer";
    const measured = hidden3d ? 0 : rawDt;
    const levelChanged = adaptiveQuality.observe(measured, { active: !hidden3d });
    if (levelChanged) reliefApplyPending = true;
    // A quality step has two halves with very different costs. The cheap half
    // changes no GPU buffer that is already drawing: shadow map size and
    // cadence, glow cadence, bloom strength, traffic target. Measured on the
    // laptop GPU, one renderer.setSize call alone took 119-134 ms, and the whole
    // step froze a driving frame for 200-570 ms - the freeze a driver feels
    // mid-drive. The composer targets are the cheap part of the resolution step
    // (see below); only the canvas resize waits for a stop. So the relief that
    // needs no resize lands at once at any speed.
    if (reliefApplyPending) {
      reliefApplyPending = false;
      sky.setShadowRelief(adaptiveQuality.profile.shadowRelief);
      world.performanceRelief = adaptiveQuality.profile.shadowRelief;
      traffic.setCount(drivingTrafficTarget(effQuality(), speedKmh));
      renderer.shadowMap.needsUpdate = true;
    }
    // Resolution relief is applied only while stationary. Rebuilding composer
    // targets during active driving can allocate GPU textures and caused the
    // recurring one-second freeze reported by drivers. The governor still
    // records the new level; this block applies it on the first stopped frame.
    const driving =
      (game.state === "play" || game.state === "split") &&
      !hidden3d &&
      speedKmh >= 8;
    const bufferTarget = pixelRatio();
    if (
      bufferTarget !== bufferPixelRatio ||
      adaptiveQuality.level !== postLevel
    ) {
      if (!driving) {
        if (bufferTarget !== canvasPixelRatio) {
          applyRes();
        } else {
          applyBuffer(bufferTarget);
          postLevel = adaptiveQuality.level;
        }
      }
    }

    // Split races and the 3D lobby render one viewport per driver (the lobby
    // rail reserves the left strip), everything else uses the post chain.
    const multi = game.multi;
    const staged = !!multi && !!multi.players.length;
    const cells =
      staged &&
      (game.state === "split" ||
        game.state === "splitResults" ||
        game.state === "lobby");
    if (cells) {
      multi.render(renderer);
      cellView = true;
    } else {
      // The cell pass rewrites viewport, scissor, autoClear and even the host
      // camera's aspect for the last quadrant. Hand the whole canvas back
      // before the post chain runs, or the story view keeps drawing — and
      // blooming — inside the split cell it came from.
      if (cellView) {
        cellView = false;
        const w = window.innerWidth,
          h = window.innerHeight;
        renderer.autoClear = true;
        renderer.setScissorTest(false);
        renderer.setRenderTarget(null);
        renderer.setViewport(0, 0, w, h);
        renderer.setScissor(0, 0, w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        // The host cell shares this camera, and its aspect was just widened to
        // the whole canvas for the post chain. Drop the cell's cached projection
        // key so the first split frame back re-applies the quadrant aspect once,
        // instead of leaving player one stretched and crawling until a resize.
        if (multi && multi.players[0]) multi.players[0]._viewKey = "";
      }
      if (!hidden3d) composer.render();
    }
    // A zero-step high-refresh frame must leave action edges intact until the
    // next fixed step can consume them.
    if (plannedSteps > 0) input.endFrame();
  }
  requestAnimationFrame(animate);
}

boot().catch((err) => {
  console.error("Boot failed", err);
  void reportClientError(err, "boot");
  setLoading(100, "FAILED TO START — see console");
  if (loading.tip)
    loading.tip.textContent = String(err && err.message ? err.message : err);
});
