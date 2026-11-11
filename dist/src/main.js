import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import { CAR_BY_ID } from './data.js';
import { loadSave, newSave, hasSave, clearSave } from './storage.js';
import { Input } from './input.js';
import { GameAudio } from './audio.js';
import { SkySystem } from './world/sky.js';
import { WeatherSystem } from './world/weather.js';
import { World } from './world/city.js';
import { Effects } from './car/effects.js';
import { Vehicle } from './car/vehicle.js';
import { PhysicsWorld } from './physics.js';
import { ChaseCamera } from './game/camera.js';
import { Hud, MiniMap, BigMap } from './ui/hud.js';
import { MenuNav } from './ui/menuNav.js';
import { padTip, padUi } from './ui/padLabels.js';
import { Game } from './game/game.js';
import { Nav } from './game/nav.js';
import { LocalMulti } from './game/localMulti.js';
import { Traffic } from './game/traffic.js';
import { GarageUI } from './ui/garage.js';
import { DealerUI } from './ui/dealer.js';
import { SplitLobby } from './ui/splitLobby.js';
import { SplitVote } from './ui/splitVote.js';
import { gate, onSessionEnd, portalTuning, reportRace } from './auth.js';

const $ = (id) => document.getElementById(id);
const nextFrame = () => new Promise((resolve) => {
  let done = false;
  const fin = () => { if (!done) { done = true; resolve(); } };
  requestAnimationFrame(() => setTimeout(fin, 0));
  setTimeout(fin, 80);
});

const loading = {
  bar: $('loadingBar'),
  text: $('loadingText'),
  tip: $('loadingTip'),
  screen: $('loading'),
};

const LOAD_TIPS = [
  'Tip: Q and E shift the manual gearbox down and up.',
  'Tip: shift before the limiter cuts power — watch the rev counter.',
  'Tip: tap SPACE to break traction, then feed in throttle to hold the slide.',
  'Tip: drifts and wheelspin recharge NOS faster than cruising.',
  'Tip: brake into a corner to rotate the car, then countersteer out.',
  'Tip: finish 1st to unlock new events across the city.',
  'Tip: the garage installs upgrades and paint instantly.',
  'Tip: press C to switch between chase and bonnet views.',
  'Tip: open the map with M and click to set a navigation route.',
  'Tip: speed traps and drift zones pay cash in free roam.',
  'Tip: the city is dangerous at night — use your headlights.',
];

// Same tips, worded for a controller. Loading text cannot carry icon markup, so
// it names the pad buttons instead of drawing them.
const PAD_TIPS = [
  'Tip: {lb} and {rb} shift the manual gearbox down and up.',
  'Tip: shift before the limiter cuts power — watch the rev counter.',
  'Tip: tap {a} to break traction, then feed in throttle to hold the slide.',
  'Tip: drifts and wheelspin recharge NOS faster than cruising.',
  'Tip: brake into a corner to rotate the car, then countersteer out.',
  'Tip: finish 1st to unlock new events across the city.',
  'Tip: the garage installs upgrades and paint instantly.',
  'Tip: press {b} to switch between chase and bonnet views.',
  'Tip: open the map with D-pad up and click to set a navigation route.',
  'Tip: speed traps and drift zones pay cash in free roam.',
  'Tip: the city is dangerous at night — use your headlights.',
];

let tipIndex = 0;
const tipTimer = setInterval(() => {
  tipIndex = (tipIndex + 1) % LOAD_TIPS.length;
  if (loading.tip) loading.tip.textContent = padUi() ? padTip(PAD_TIPS[tipIndex]) : LOAD_TIPS[tipIndex];
}, 2600);

function setLoading(pct, text) {
  if (loading.bar) loading.bar.style.width = `${pct}%`;
  if (loading.text && text) loading.text.textContent = text;
}

async function boot() {
  // No GPU work at all until the portal reports a live session. The account screen
  // is plain HTML over a black canvas, so the renderer, the city build and the
  // whole post chain now wait for the driver to commit rather than warming up
  // behind a form nobody has filled in yet.
  const driver = await gate();

  const canvas = $('scene');
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
    stencil: false,
  });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  let save = loadSave();
  const returning = !!save;
  if (!save) save = newSave();
  // The preset follows the GPU on a fresh career. A machine that boots straight
  // into a browser can hand WebGL a software rasteriser until the driver is
  // ready — that is the "everything is slow the morning after" case, and low is
  // the only playable preset then.
  const gl = renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
  const softwareGL = /swiftshader|llvmpipe|software (rasterizer|adapter)|microsoft basic/i.test(gpu);
  // Integrated graphics share system memory and have very little fill bandwidth
  // per clock, so on a laptop Radeon/Intel the frame budget is dominated by how
  // many pixels the passes touch and how many bodies the sim steers — not by the
  // shader math. These machines get a leaner scene at the same native resolution
  // so smoothness improves without the picture going soft.
  const integrated = !softwareGL
    && !/radeon rx|radeon pro|geforce|nvidia|apple m\d|arc a\d/i.test(gpu)
    && /amd radeon|intel.*(hd|uhd|iris)|uhd graphics|hd graphics/i.test(gpu);
  // The line the 4K preset draws itself along. A GPU with its own memory can be
  // asked for more pixels, more bodies and more shadow depth; an integrated one
  // shares system memory and lives on fill bandwidth, so for it the preset may
  // only change what happens *inside* the pixels already being drawn.
  const leanGpu = integrated || softwareGL;
  // A software rasteriser on a cold boot is a per-session accident, not a
  // preference, so it parks in a runtime flag instead of the save. Writing the
  // degraded preset into localStorage is what made every later session start
  // soft and slow — the morning after always looked worse than the night before.
  let parkedLow = softwareGL;
  if (!returning) {
    // The 4K preset is the boot default on any real GPU; only the software
    // fallback starts lower, because there the pixels are the whole cost.
    save.settings.quality = softwareGL ? 'medium' : 'ultra';
  } else if (save.settings.hwQuality) {
    // One-time repair of saves an older build poisoned with quality 'low'.
    if (save.settings.quality === 'low') save.settings.quality = save.settings.hwQuality;
    delete save.settings.hwQuality;
  }
  // A save from before the preset existed carries whatever the older build
  // picked, so promote it once instead of waiting for the player to find the
  // button. A hand-set LOW is left alone — that is a machine that asked for
  // fewer frames — and the flag makes the promotion a one-off so it can never
  // undo a choice made afterwards.
  if (!save.settings.q4k) {
    if (save.settings.quality === 'medium' || save.settings.quality === 'high') save.settings.quality = 'ultra';
    save.settings.q4k = true;
  }
  const effQuality = () => (parkedLow ? 'low' : (save.settings.quality || 'medium'));
  const quality = effQuality();
  // Scene population that scales with the preset. Steered-and-drawn bodies are
  // the cheapest smoothness win on an integrated GPU — every traffic car is a
  // draw call plus steering, collision and routing work each frame — and it
  // touches no pixels, so it never makes the picture softer. An iGPU gets a
  // leaner target at every preset; discrete hardware keeps the busy city.
  const trafficBase = (q) => (q === 'ultra'
    ? (leanGpu ? 30 : 64)
    : q === 'high'
      ? (leanGpu ? 42 : 56)
      : q === 'low'
        ? (leanGpu ? 18 : 26)
        : (leanGpu ? 30 : 44));
  // The owner's traffic control scales this preset's own number rather than
  // replacing it, so an integrated GPU still starts from its lean target and only
  // ever gets thinner or thicker around it.
  const trafficTarget = (q) => Math.max(0, Math.round(trafficBase(q) * (portalTuning.trafficScale ?? 1)));
  // Soft PCF is sixteen taps per fragment instead of four, and on this class of
  // GPU that filter is the single largest line in the frame: measured back to
  // back at 1080p, 55.6 ms per render with the soft disk against 34.0 ms with
  // plain PCF, i.e. twenty milliseconds of the frame spent blurring an edge two
  // pixels wide. An integrated GPU has to spend its pixels on the city, not on
  // the penumbra, so the lean path keeps the hard filter at every preset. The
  // edge is not actually softer for it either: with the shadow map holding only
  // thirty-one texels per metre, the sixteen taps are interpolating a step that
  // is already that wide, and plain PCF leaves the contact shadow crisper.
  renderer.shadowMap.type = leanGpu || quality === 'low' ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
  // Shadows are the first performance valve. If they have already been relaxed
  // and a machine is still missing its frame budget, the renderer can then trim
  // a small amount of supersampling. This preserves native detail for as long as
  // possible, avoids a binary jump to a blurry preset, and restores the full
  // image once the frame rate has held steady again.
  let shadowRelief = 0;
  let renderRelief = 0;
  // 4K is the ceiling for the internal buffer: high quality supersamples on
  // smaller displays, but a 4K panel is never pushed to 8K where the extra
  // pixels cost frames and buy nothing back.
  const MAX_PIXELS = 3840 * 2160;
  const baseRatio = () => {
    const q = effQuality();
    const dpr = window.devicePixelRatio || 1;
    // This is the one place the 4K label means something different per machine,
    // and it is the honest reason for that: 3840x2160 is 8.3 million pixels a
    // frame, which a discrete GPU can spend and an integrated one cannot. So on
    // hardware with fill to spare the preset supersamples to the 4K ceiling —
    // real edge detail on any panel, since the browser then downsamples the
    // buffer — and on an iGPU it renders exactly the native pixel count of the
    // panel and buys its 4K look from the texture and filtering work below
    // instead. Neither branch ever renders below native: a preset cannot make
    // the picture softer in exchange for frames, that is the shadow ladder's job.
    if (q === 'ultra') return leanGpu ? Math.max(1, dpr) : Math.min(2, Math.max(1.5, dpr));
    if (q === 'high') return Math.min(2, Math.max(1, dpr));
    // The low preset used to render at CSS resolution and let the browser
    // stretch it, which on any scaled panel (Windows 125%, retina) is a
    // deliberately blurry picture. A real GPU buys its frames from traffic,
    // shadows and bloom instead, so the buffer stays native. Only the software
    // fallback, where pixels are the whole cost, still keeps the downscale.
    if (q === 'low') return parkedLow ? Math.min(1, dpr) : Math.min(1.5, Math.max(1, dpr));
    return Math.min(1.5, Math.max(1, dpr));
  };
  const pixelRatio = () => {
    const raw = baseRatio() * (1 - renderRelief * 0.12);
    const px = window.innerWidth * window.innerHeight * raw * raw;
    return px > MAX_PIXELS ? Math.sqrt(MAX_PIXELS / (window.innerWidth * window.innerHeight)) : raw;
  };
  renderer.setPixelRatio(pixelRatio());
  renderer.setSize(window.innerWidth, window.innerHeight);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 4000);
  camera.position.set(0, 6, -12);

  setLoading(8, 'Calibrating sky and atmosphere…');
  await nextFrame();
  const sky = new SkySystem(scene, renderer, quality, leanGpu);
  sky.setHour(save.timeOfDay ?? 18.35);

  setLoading(26, 'Paving 40 kilometres of road…');
  await nextFrame();
  const chunkOverride = Number(new URLSearchParams(window.location.search).get('chunk'));
  const world = new World(scene, renderer, sky, quality, leanGpu,
    Number.isFinite(chunkOverride) && chunkOverride > 0 ? chunkOverride : null);
  const weather = new WeatherSystem(scene);
  // The starting sky the owner asked for. The weather scheduler keeps running from
  // there, so this is a starting condition and not a lock on the whole session.
  if (portalTuning.weather) weather.set(portalTuning.weather, true);

  setLoading(64, 'Warming up the tyre model…');
  await nextFrame();
  const effects = new Effects(scene, quality, leanGpu);
  const physics = new PhysicsWorld(scene, world, effects);

  const owned = save.owned[save.active] || save.owned.sp320;
  const def = CAR_BY_ID[save.active] || CAR_BY_ID.sp320;
  const audio = new GameAudio();
  audio.volume = (save.settings.volume ?? 70) / 100;
  audio.setVolume(audio.volume);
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
  const input = new Input(canvas);

  const hud = new Hud();
  const minimap = new MiniMap();
  const bigmap = new BigMap();
  const menuNav = new MenuNav();
  const nav = new Nav(scene);
  const traffic = new Traffic(scene, nav.graph, {
    world, effects, count: trafficTarget(quality), avoid: player.pos,
  });
  traffic.setNight(sky.night);

  // Nothing in this pipeline anti-aliases the frame: the canvas asks for no
  // MSAA, and an EffectComposer that is handed no render target builds one with
  // zero samples. By night that reads as atmosphere; in daylight the skyline is
  // hundreds of high-contrast edges against a bright sky, so every kerb, window
  // mullion and wire crawls and sparkles as the car moves, and the unsharp pass
  // below sharpens the sparkles along with the detail. Multisampling fixes it at
  // the source, and it only pays for the scene pass — the bloom and grade chain
  // keeps running at their reduced sizes.
  const msaaSamples = () => {
    const q = effQuality();
    if (q === 'low') return 0;
    // Multisampling is bandwidth, the scarcest resource on an integrated GPU, so
    // an iGPU samples lightly. What it must not do is sample *once*: one sample
    // is not multisampling at all, it is a plain buffer, and the scene is full of
    // half-metre paint quads and three-pixel mullions that then crawl and
    // scramble across the frame every time the camera turns. Two samples is the
    // count this machine already ran acceptably on the high preset, so the 4K
    // preset takes it here and buys the rest of its look from textures and edges.
    if (leanGpu) return q === 'medium' ? 1 : 2;
    return q === 'high' || q === 'ultra' ? 4 : 2;
  };
  const sceneTarget = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    samples: msaaSamples(),
  });
  const composer = new EffectComposer(renderer, sceneTarget);
  composer.setPixelRatio(pixelRatio());
  composer.setSize(window.innerWidth, window.innerHeight);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight), 0.34, 0.45, 0.86,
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
      saturation: { value: 1.10 },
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
        vec2 r = 1.5 / resolution;
        vec3 c = texture2D(tDiffuse, vUv).rgb;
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
        // held back. Same five taps, so none of this is on the frame budget.
        vec3 detail = c - blur;
        float dm = max(max(abs(detail.r), abs(detail.g)), abs(detail.b));
        detail *= mix(1.0, 0.42 / (0.30 + dm), smoothstep(0.05, 0.26, dm));
        c += detail * amount;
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

  function applyRes() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const ratio = pixelRatio();
    renderer.setPixelRatio(ratio);
    renderer.setSize(w, h);
    composer.setPixelRatio(ratio);
    composer.setSize(w, h);
    // Bloom is a wide glow — rendering its blur chain below CSS resolution is
    // visually identical but much cheaper for integrated GPUs. The mip chain
    // only ever feeds soft haloes back into the frame, so even the high preset
    // never needs a full-resolution copy of it.
    const q = effQuality();
    // The glow chain is a blur by construction, so its size is a cost dial
    // rather than a quality one — except at 4K on a discrete GPU, where the
    // halo around a neon sign is the thing a supersampled frame is judged on
    // and the extra buffer is affordable. An integrated GPU stays on the medium
    // size even in the 4K preset: same soft glow, same bandwidth.
    const bloomScale = q === 'low' ? 0.34
      : q === 'ultra' && !leanGpu ? 0.6
        : q === 'medium' ? 0.42 : 0.5;
    // Device pixels, not CSS: composer.setSize had already handed the pass the
    // framebuffer size, and sizing it from innerWidth instead put the glow
    // chain a whole pixel-ratio narrower than intended, which on a 125% panel
    // stretched every halo 25% wider across the frame.
    bloom.setSize(Math.round(w * ratio * bloomScale), Math.round(h * ratio * bloomScale));
    grade.uniforms.resolution.value.set(Math.max(1, w * ratio), Math.max(1, h * ratio));
  }
  let sharpenBase = 0.85;
  function applyQualityPost() {
    // Sharpening an upscaled buffer only magnifies the upscale, so the taper
    // switches off on that one case — which since the low preset stopped
    // downscaling real GPUs now means the software fallback alone. The higher
    // base is affordable because the detail term is limited, not flatly gained.
    const dpr = window.devicePixelRatio || 1;
    const upscaled = effQuality() === 'low' && pixelRatio() < dpr - 0.01;
    // The 4K preset presses the unsharp a little harder. On a supersampled
    // buffer this is nearly free because the detail it amplifies was never
    // there to begin with — the blur comes from the browser's downsample. On an
    // integrated GPU it is the whole preset: the picture is native-resolution,
    // so the only place a 4K look can come from is the edge contrast already in
    // those pixels. It has to stay modest, though: this gain multiplies the
    // dither in the darks, so night already tapers it.
    sharpenBase = upscaled ? 0 : (effQuality() === 'ultra' ? 1.02 : 0.85);
    // Multisampling lives in the framebuffer's layout, so a preset change has to
    // throw the scene target away for it to take effect on the next frame.
    const want = msaaSamples();
    for (const rt of [composer.renderTarget1, composer.renderTarget2]) {
      if (rt.samples !== want) {
        rt.samples = want;
        rt.dispose();
      }
    }
    applyRes();
  }
  applyQualityPost();

  const game = new Game({
    scene, renderer, camera: chase, cameraObject: camera, composer, bloom,
    sky, world, effects, player, input, audio, hud, minimap, bigmap, save, nav, traffic,
    physics, weather,
    VehicleClass: Vehicle,
    menuScreen: $('menuScreen'),
    pauseScreen: $('pauseScreen'),
    mapScreen: $('mapScreen'),
    guideScreen: $('guideScreen'),
    volumeRange: $('volumeRange'),
  });

  setLoading(86, 'Unlocking the garage…');
  await nextFrame();

  window.game = game;
  game.driver = driver;
  // The owner can end this session from the dashboard while the car is moving.
  // The heartbeat hears it on the next tick; the career is written first so being
  // signed out never costs the driver the distance they just drove.
  onSessionEnd(() => game.saveNow());
  game.portalRace = (ms, raceId, position) => reportRace(ms, raceId, position);
  // The race payout reads this live object, so a reward change made on the
  // dashboard is in the next finished race of a session that started after it.
  game.portalTuning = portalTuning;
  game.garageUI = new GarageUI(game);
  game.dealerUI = new DealerUI(game);
  game.multi = new LocalMulti(game);
  game.splitLobby = new SplitLobby(game);
  game.vote = new SplitVote(game);
  if (save.nav && isFinite(save.nav.x) && isFinite(save.nav.z)) {
    nav.setDestination(
      save.nav.x,
      save.nav.z,
      typeof save.nav.label === 'string' ? save.nav.label : null,
      true,
    );
  }
  nav.setBeaconVisible(false);
  game.begin();
  if (softwareGL) {
    game.toast('SOFTWARE RENDERING', 'Hardware acceleration is off', 'Restart the browser for full speed and sharpness.', '');
  }

  const params = new URLSearchParams(window.location.search);
  if (params.has('play')) {
    $('menuScreen').classList.add('hidden');
    game.startRun();
    if (params.has('x')) {
      game.player.setPose(Number(params.get('x')), Number(params.get('z')), Number(params.get('yaw')) || 0);
      chase.snap(game.player);
    }
    if (params.has('auto')) {
      game.debugAuto = true;
      game.debugSteer = Number(params.get('steer')) || 0;
      game.player.manual = false;
    }
    if (params.has('hour')) {
      game.debugHour = Number(params.get('hour'));
      game.setHour(game.debugHour);
    }
    if (params.has('orbit')) {
      const radius = Number(params.get('r')) || 7;
      const height = Number(params.get('h')) || 1.6;
      chase.orbitAround(0, { x: game.player.pos.x, z: game.player.pos.z }, radius, height, 0);
      if (params.has('a')) chase.orbitAngle = Number(params.get('a'));
    }
    if (params.has('race')) setTimeout(() => game.startRace(params.get('race')), 60);
    if (params.has('garage')) setTimeout(() => game.openGarage(), 90);
    if (params.has('dealer')) setTimeout(() => game.openDealer(), 90);
    if (params.has('map')) setTimeout(() => game.openMap(), 90);
    if (params.has('nav')) {
      const [nx, nz] = String(params.get('nav')).split(',').map(Number);
      if (isFinite(nx) && isFinite(nz)) {
        setTimeout(() => game.setNavDestination(nx, nz, 'TEST WAYPOINT', true), 120);
      }
    }
    if (params.has('traffic') && game.traffic) {
      const p = game.player;
      const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
      const rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw);
      game.traffic.cars.slice(0, 4).forEach((car, i) => {
        const dist = 16 + i * 11;
        const side = i % 2 ? 4.4 : -4.4;
        const x = p.pos.x + fx * dist + rx * side;
        const z = p.pos.z + fz * dist + rz * side;
        car.pos.set(x, 0, z);
        car.yaw = p.yaw;
        car.route = [{ x, z }, { x: x + fx * 140, z: z + fz * 140 }];
        car.idx = 1;
        car.speed = car.maxSpeed * 0.7;
        car.root.position.set(x, 0, z);
        car.root.rotation.y = car.yaw;
      });
    }
    if (params.has('hud')) $('hud').classList.remove('hidden');
  }

  // menu info
  const saveInfo = $('menuSaveInfo');
  if (saveInfo) {
    const wins = save.wins || 0;
    saveInfo.textContent = returning
      ? `CAREER LOADED · ${def.brand} ${def.name} · $${Math.round(save.money).toLocaleString('en-US')} · ${wins} WIN${wins === 1 ? '' : 'S'}`
      : 'No career yet — a starter BAVARIS is waiting at the APEX GARAGE.';
  }
  const startLabel = $('btnStartLabel');
  if (startLabel) startLabel.textContent = returning ? 'CONTINUE CAREER' : 'START ENGINE';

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
  setLoading(90, 'Warming shaders…');
  await nextFrame();
  renderer.setRenderTarget(composer.renderTarget1);
  await renderer.compileAsync(scene, camera);
  renderer.setRenderTarget(null);
  await renderer.compileAsync(scene, camera);
  // One real frame through the post chain, behind the loading panel: the shadow
  // depth passes and the bloom mips are their own programs and nothing else
  // asks for them.
  composer.render();
  // Both showrooms are their own WebGL context, so neither shares a program with
  // the city. Building and linking them here is what keeps the click that opens
  // them from freezing the menu.
  await game.garageUI.warm(def, owned.cosmetics);
  await game.dealerUI.warm(def, owned.cosmetics);

  setLoading(100, 'Ready.');
  await new Promise((r) => setTimeout(r, 420));
  clearInterval(tipTimer);
  loading.screen.classList.add('hidden');

  window.addEventListener('resize', () => {
    const w = window.innerWidth, h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    applyRes();
  });

  // ── menu / screens ────────────────────────────────────────
  const unlockAudio = () => {
    audio.init();
    if (game.state === 'menu') audio.startMenuMusic();
  };
  window.addEventListener('pointerdown', unlockAudio, { once: true });
  window.addEventListener('keydown', unlockAudio, { once: true });

  $('btnStart').addEventListener('click', () => {
    audio.init();
    audio.ui();
    $('menuScreen').classList.add('hidden');
    game.startRun();
  });

  $('btnLocal').addEventListener('click', () => {
    audio.ui();
    game.openSplitLobby();
  });

  $('btnResetProgress').addEventListener('click', () => {
    if (window.confirm('Erase your career, cars and money? This cannot be undone.')) {
      clearSave();
      window.location.reload();
    }
  });

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.close;
      if (id === 'mapScreen') game.closeMap();
      else if (id === 'pauseScreen') game.closePause();
      else if (id === 'guideScreen') $('guideScreen').classList.add('hidden');
      else if (id === 'garageScreen' && game.garageUI) game.garageUI.close();
      else if (id === 'dealerScreen' && game.dealerUI) game.dealerUI.close();
      else if (id === 'multiScreen') game.cancelSplitLobby();
      else $(id)?.classList.add('hidden');
    });
  });

  $('btnResume').addEventListener('click', () => game.closePause());
  $('btnSaveQuit').addEventListener('click', () => {
    const split = game._pausedFrom === 'split';
    if (!split) game.saveNow();
    game.closePause();
    $('menuScreen').classList.remove('hidden');
    game.returnToMenu();
  });

  $('btnResultRetry').addEventListener('click', () => game.retryRace());
  $('btnResultContinue').addEventListener('click', () => game.continueAfterRace());
  $('btnSplitRematch').addEventListener('click', () => game.splitRematch());
  $('btnSplitVote').addEventListener('click', () => game.vote.open());
  $('btnSplitFree').addEventListener('click', () => game.splitFreeRoam());

  // Every preset change lands here: the button and the boot-time repair both
  // drive the same re-apply, so nothing can half-change.
  function applyQuality(q) {
    sky.setQuality(q);
    // Fewer or more steered cars, applied live so a preset change takes effect
    // on the frame budget without a reload.
    if (traffic && traffic.setCount) traffic.setCount(trafficTarget(q));
    // Shadow filtering is baked into every compiled program, so only the presets
    // above the cheapest get the soft 4-tap PCF — and the swap needs a material
    // refresh. An integrated GPU never gets it at any preset: see the boot note
    // on the tap count, where the soft disk costs a fifth of a second per frame.
    const soft = (q === 'high' || q === 'ultra') && !leanGpu;
    if (renderer.shadowMap.type !== (soft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap)) {
      renderer.shadowMap.type = soft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
      scene.traverse((o) => {
        if (!o.material) return;
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { m.needsUpdate = true; });
      });
    }
    applyQualityPost();
    renderer.shadowMap.needsUpdate = true;
  }

  const qualitySeg = $('qualitySeg');
  qualitySeg.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      save.settings.quality = btn.dataset.q;
      // Choosing a preset by hand ends any software-rendering park.
      parkedLow = false;
      qualitySeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      applyQuality(effQuality());
      game.autosave();
      audio.ui();
    });
  });

  $('volumeRange').addEventListener('input', (e) => {
    const v = Number(e.target.value) / 100;
    audio.setVolume(v);
    save.settings.volume = Number(e.target.value);
  });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') {
      if (!$('guideScreen').classList.contains('hidden')) {
        $('guideScreen').classList.add('hidden');
      } else if (game.state === 'map') {
        game.closeMap();
      } else if (game.state === 'paused') {
        game.closePause();
      } else if (game.state === 'garage') {
        game.garageUI?.close();
      } else if (game.state === 'dealer') {
        game.dealerUI?.close();
      } else if (game.state === 'lobby') {
        game.cancelSplitLobby();
      } else if (game.state === 'play' || game.state === 'split') {
        if (game.vote && game.vote.isOpen) game.vote.close();
        else game.openPause();
      }
    }
    if (e.code === 'KeyM' && game.state === 'map') game.closeMap();
  });

  let last = performance.now();
  let rawDt = 1 / 60;
  let shadowT = 0;
  let perfT = 0;
  let perfFrames = 0;
  let perfSq = 0;
  let perfOnStep = 0;
  let perfCooldown = 3;
  // Slowing the shadow pass down costs nothing but shadow freshness, so it can
  // react sooner than a framebuffer rebuild. Resolution only moves after that
  // lane is exhausted, in two small steps instead of a disruptive preset swap.
  const RELIEF_DWELL = 4;
  let slowWindows = 0;
  let fastWindows = 0;
  let warmT = 0;
  let capHintShown = false;
  let cellView = false;
  // Laptops throttle WebGL as soon as the charger is off, so the power state is
  // worth knowing before the scaler is blamed for the lost frames.
  let onBattery = false;
  if (navigator.getBattery) {
    navigator.getBattery().then((b) => {
      onBattery = !b.charging;
      b.addEventListener('chargingchange', () => { onBattery = !b.charging; });
    }).catch(() => {});
  }

  // Coming back from sleep or a long tab switch can leave the frame budget stale
  // even though the machine is healthy again. Reset the shadow ladder to native.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      // Saves are handed to idle time while the car is moving, so a tab that is
      // closed or frozen mid-drive would otherwise lose the last payout. Hidden
      // is the last moment the page is guaranteed to get work done.
      game._flushSave();
      return;
    }
    warmT = 0;
    perfT = 0;
    perfFrames = 0;
    perfCooldown = 2.5;
    slowWindows = 0;
    fastWindows = 0;
    shadowRelief = 0;
    renderRelief = 0;
    applyRes();
    renderer.shadowMap.needsUpdate = true;
  });

  // Simulation steps are fixed at 60 Hz and the loop catches up to wall time.
  // Passing one clamped dt per frame made the entire city run in slow motion
  // whenever the frame rate dipped under 20 fps, which read as "the game is
  // slow" rather than "the game is laggy" — and a small step is also what keeps
  // a fast car from tunnelling a 0.5 m wall.
  const SIM_STEP = 1 / 60;
  const SIM_MAX = 4;
  let simAcc = 0;

  function animate(now) {
    requestAnimationFrame(animate);
    rawDt = Math.min(0.25, (now - last) / 1000 || 0.016);
    const dt = Math.min(0.05, rawDt);
    last = now;

    input.setMenuMode(game.state !== 'play' && game.state !== 'split');
    input.pollGamepad();
    menuNav.update(input);
    simAcc = Math.min(simAcc + Math.min(rawDt, 0.12), SIM_STEP * SIM_MAX);
    let simSteps = 0;
    while (simAcc >= SIM_STEP && simSteps < SIM_MAX) {
      game.update(SIM_STEP);
      // Action edges belong to the first step of the frame; without this a
      // shift, a gear change or a menu press would fire once per substep.
      if (simSteps === 0) input.endFrame();
      simAcc -= SIM_STEP;
      simSteps++;
    }

    // Bloom is a neon tool. In daylight a 0.34-strength threshold at 0.86
    // blooms white lane paint, pale facades and the sky into a milky veil, so
    // daytime keeps only a trace of it for the sun and headlights.
    const night = sky.night;
    bloom.strength = 0.08 + 0.26 * night;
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
    const moving = game.player ? game.player.speedKmh > 4 : false;    // Daylight is where a stale map shows: the frustum rides with the car, so at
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
    const shadowStep = (moving && night < 0.7 && !aloft ? 1 / 60 : aloft ? 1 / 15 : 0.25)
      * (1 + shadowRelief);
    // The focus is snapped to the shadow map's own texel grid and traffic is not
    // a caster, so a driver parked at a lights or creeping through a jam is
    // asking for a depth pass whose output is the map already holding. Only a
    // frame that moved the frustum down a texel can change the picture. In split
    // the map is centred on the host's car while the other drivers roll through
    // it, so a still host does not mean a still picture and the pass stays on.
    const splitDriving = !!game.multi && game.multi.active;
    if (shadowT >= shadowStep && (splitDriving || sky.shadowFocusMoved !== false)) {
      renderer.shadowMap.needsUpdate = true;
      shadowT = 0;
    }

    // A two-window confirmation keeps the performance ladder from pumping up
    // and down around the 60 fps target. Shadows give up freshness first; only a
    // sustained shortfall then gives back a little supersampling.
    // A machine that just booted spends its first seconds compiling shaders and
    // reading the world off a cold disk, so those windows are ignored: counting
    // them used to slow the shadows for the whole session.
    // The big map is an almost opaque panel across the whole viewport, so every
    // pixel the 3D pass puts under it is thrown away. Not drawing the city while
    // it is open is the single biggest saving available and changes nothing the
    // player can see; those frames are also left out of the budget check, which
    // would otherwise read the free frames as headroom and restore the shadow
    // pass right before the map closes.
    const hidden3d = game.state === 'map';
    const measured = hidden3d ? 0 : rawDt;
    perfT += measured;
    perfFrames += hidden3d ? 0 : 1;
    perfSq += measured * measured;
    if (measured > 0.0295 && measured < 0.0375) perfOnStep++;
    perfCooldown -= measured;
    warmT += measured;
    if (perfT >= 1.15) {
      const avg = perfT / perfFrames;
      const spread = Math.sqrt(Math.max(0, perfSq / perfFrames - avg * avg));
      // A frame limiter (battery saver, browser power mode, a 30 Hz panel)
      // paces frames like a metronome; a GPU that cannot keep up jitters. Slower
      // shadows cannot beat a cap, so on detection the ladder stands down.
      const capped = perfFrames > 30 && avg > 0.029
        && perfOnStep / perfFrames > 0.7 && spread < 0.0035;
      // One long stall (alt-tab, a disk read, a shader compile) is not a load
      // signal either — it says nothing about the steady-state frame budget.
      const hitch = avg > 0.09;
      if (capped) {
        slowWindows = 0;
        if (!capHintShown && game.state === 'play') {
          capHintShown = true;
          game.toast('FRAME RATE LIMITED',
            onBattery ? 'Laptop is running on battery' : 'Browser power saving is active',
            onBattery ? 'Plug in the charger, and turn off Windows Battery Saver, for full speed.'
              : 'Turn off Chrome efficiency mode / battery saver to unlock the frame rate.',
            '');
        }
      } else if (hitch) {
        slowWindows = 0;
        fastWindows = 0;
      } else if (warmT > 6) {
        if (avg > 0.030) { slowWindows++; fastWindows = 0; }
        else if (avg < 0.0195) { fastWindows++; slowWindows = 0; }
        else { slowWindows = 0; fastWindows = 0; }
      }
      // One window averaging under 18 fps is not jitter, and waiting for a second
      // confirmation kept a struggling machine stuttering for three seconds more.
      const urgent = avg > 0.055 && warmT > 9;
      if (warmT > (urgent ? 9 : 6) && !capped && !hitch && perfCooldown <= 0) {
        if (slowWindows >= (urgent ? 1 : 2) && shadowRelief < 3) {
          // The only lever left: slow the shadow pass. Each step multiplies the
          // shadow cadence, trading shadow freshness for frames without ever
          // touching the resolution.
          shadowRelief++;
          perfCooldown = RELIEF_DWELL;
          slowWindows = 0;
        } else if (slowWindows >= (urgent ? 1 : 2) && renderRelief < 2) {
          // At this point the depth pass is already on its cheapest cadence.
          // Reduce only the supersampling overhead, never the user's selected
          // preset, and keep the change small enough that UI and road detail
          // remain stable while the browser catches up.
          renderRelief++;
          applyRes();
          perfCooldown = RELIEF_DWELL;
          slowWindows = 0;
        } else if (fastWindows >= 4 && (shadowRelief > 0 || renderRelief > 0)) {
          // Headroom is back and has held for a few windows. Restore image
          // detail before asking the shadow map to refresh more often.
          if (renderRelief > 0) {
            renderRelief--;
            applyRes();
          } else {
            shadowRelief = 0;
          }
          fastWindows = 0;
          perfCooldown = RELIEF_DWELL;
        }
      }
      perfT = 0;
      perfFrames = 0;
      perfSq = 0;
      perfOnStep = 0;
    }

    // Split races and the 3D lobby render one viewport per driver (the lobby
    // rail reserves the left strip), everything else uses the post chain.
    const multi = game.multi;
    const staged = !!multi && !!multi.players.length;
    const cells = staged && (game.state === 'split' || game.state === 'splitResults'
      || game.state === 'lobby');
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
        const w = window.innerWidth, h = window.innerHeight;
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
        if (multi && multi.players[0]) multi.players[0]._viewKey = '';
      }
      if (!hidden3d) composer.render();
    }
    input.endFrame();
  }
  requestAnimationFrame(animate);
}

boot().catch((err) => {
  console.error('Boot failed', err);
  setLoading(100, 'FAILED TO START — see console');
  if (loading.tip) loading.tip.textContent = String(err && err.message ? err.message : err);
});
