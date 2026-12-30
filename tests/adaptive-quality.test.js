import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  AdaptivePerformance,
  ShadowPacer,
  budgetPixelRatio,
  effectiveRenderScale,
  effectiveTrafficCount,
  shadowInterval,
} from "../src/adaptive-quality.js";
import { shadowMapConfig, shadowSnapCell } from "../src/world/lighting.js";

function normalizeCode(text) {
  return text.replace(/["']/g, "'").replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/,\s*([)\]])/g, "$1").replace(/,(\s*})/g, "$1");
}

function observeFor(perf, seconds, dt, options = {}) {
  let changed = false;
  const frames = Math.ceil(seconds / dt);
  for (let i = 0; i < frames; i++)
    changed = perf.observe(dt, options) || changed;
  return changed;
}

test("adaptive performance keeps full quality through warmup", () => {
  const perf = new AdaptivePerformance();
  assert.equal(perf.level, 0);
  assert.deepEqual(perf.profile, {
    renderScale: 1,
    trafficScale: 1,
    shadowRelief: 0,
    bloomScale: 1,
  });
  observeFor(perf, 0.5, 1 / 30);
  assert.equal(perf.level, 0);
  // One full slow window after the shorter warm-up is enough to confirm that
  // the selected preset cannot hold 60 fps.
  assert.equal(observeFor(perf, 2.5, 1 / 30), true);
  assert.ok(perf.level > 0);
});

test("sustained slow driving receives relief without waiting through the old long warmup", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 3.6, 1 / 60);
  assert.equal(observeFor(perf, 2.5, 1 / 40), true);
  // 40 fps needs about a 0.82 linear scale to fit 60 fps, so the governor
  // skips the small steps and lands on the 0.72 level.
  assert.equal(perf.level, 3);
});

test("integrated GPUs skip MSAA from the first frame while discrete GPUs keep it", async () => {
  const { msaaSamples } = await import("../src/adaptive-quality.js");
  assert.equal(typeof msaaSamples, "function");
  assert.equal(msaaSamples("medium", { lean: true, relief: 0 }), 0);
  assert.equal(msaaSamples("medium", { lean: true, relief: 1 }), 0);
  assert.equal(msaaSamples("low", { lean: true, relief: 0 }), 0);
  assert.equal(msaaSamples("high", { lean: false, relief: 0 }), 4);
  assert.equal(msaaSamples("medium", { lean: false, relief: 0 }), 2);
  // The first relief step is what gives MSAA up again.
  assert.equal(msaaSamples("high", { lean: false, relief: 1 }), 0);
  assert.equal(msaaSamples("medium", { lean: false, relief: 1 }), 0);
});

test("windows that keep dropping frames count as slow even when their average is fast", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 3.6, 0.01);
  // A 1.2 s window at ~100 fps where every twentieth frame arrives a slot
  // late. Trimming hides those from the average, so only the dropped-frame
  // count can see the lag.
  const feedWindow = (late) => {
    let i = 0;
    while (perf.total > 0 || i === 0) {
      perf.observe(i % 20 === 19 ? late : 0.01);
      i++;
      if (i > 500) break;
    }
  };
  feedWindow(0.01); // finish any partial window cleanly
  feedWindow(0.03);
  assert.equal(perf.slowWindows, 1);
  feedWindow(0.03);
  assert.equal(perf.level, 1);
});

test("one or two dropped frames in a window do not pull quality down", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 3.6, 1 / 60);
  for (let w = 0; w < 3; w++) {
    for (let i = 0; i < 68; i++) perf.observe(1 / 60);
    perf.observe(1 / 30);
    perf.observe(1 / 30);
  }
  assert.equal(perf.level, 0);
  assert.ok(perf.fastWindows > 0);
});

test("a recovered level that fails again waits longer before the next climb", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 6.2, 1 / 60);
  observeFor(perf, 2.5, 1 / 56);
  assert.equal(perf.level, 1);
  observeFor(perf, 10, 1 / 60);
  assert.equal(perf.level, 0);
  observeFor(perf, 2.5, 1 / 56);
  assert.equal(perf.level, 1);
  assert.equal(perf.retryMul, 2);
  // Ten clean seconds used to be enough to climb; now it is not.
  observeFor(perf, 10, 1 / 60);
  assert.equal(perf.level, 1);
  observeFor(perf, 14, 1 / 60);
  assert.equal(perf.level, 0);
});

test("anti-aliasing can be disabled or raised independently of the quality preset", async () => {
  const { msaaSamples } = await import("../src/adaptive-quality.js");
  assert.equal(msaaSamples("medium", { antiAliasing: "off" }), 0);
  assert.equal(msaaSamples("low", { antiAliasing: "high" }), 4);
  assert.equal(msaaSamples("medium", { antiAliasing: "high" }), 4);
});

test("sustained slow windows lower resolution, traffic, shadows and bloom together", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 6.2, 1 / 60);
  assert.equal(observeFor(perf, 2.5, 1 / 40), true);
  assert.equal(perf.level, 3);
  // Relief must cut real pixel cost: drop MSAA (relief 2+) and reach the
  // render scale that fits the measured 40 fps frame into the 60 fps budget.
  assert.deepEqual(perf.profile, {
    renderScale: 0.72,
    trafficScale: 0.58,
    shadowRelief: 4,
    bloomScale: 0.58,
  });
});

test("severe sustained slowdown reaches the 1080p-equivalent floor after one window", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 9.6, 1 / 60);
  assert.equal(observeFor(perf, 1.25, 1 / 20), true);
  assert.equal(perf.level, 4);
  assert.equal(perf.profile.renderScale, 0.5);
});

test("adaptive reductions are bounded at the 1080p-equivalent floor", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 9.6, 1 / 60);
  observeFor(perf, 40, 1 / 20);
  assert.equal(perf.level, 4);
  assert.deepEqual(perf.profile, {
    renderScale: 0.5,
    trafficScale: 0.42,
    shadowRelief: 4,
    bloomScale: 0.38,
  });
  assert.equal(observeFor(perf, 10, 1 / 20), false);
  assert.equal(perf.level, 4);
});

test("sustained fast frames recover one quality level at a time", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 9.6, 1 / 60);
  observeFor(perf, 40, 1 / 20);
  assert.equal(perf.level, 4);
  let climbed = false;
  for (let i = 0; i < 20 && !climbed; i++)
    climbed = observeFor(perf, 1.2, 1 / 60);
  assert.equal(climbed, true);
  assert.equal(perf.level, 3);
  assert.equal(perf.profile.renderScale, 0.72);
});

test("a sustained metronomic 30 FPS still receives adaptive relief", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 6.2, 1 / 60);
  assert.equal(observeFor(perf, 12, 1 / 30, { onStep: true }), true);
  assert.ok(perf.level > 0);
  const level = perf.level;
  assert.equal(perf.observe(0.2), false);
  assert.equal(perf.level, level);
  observeFor(perf, 2, 1 / 60);
  assert.equal(perf.level, level);
});

test("an isolated long hitch does not trigger quality reductions", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 6.2, 1 / 60);
  assert.equal(perf.observe(0.2), false);
  assert.equal(perf.level, 0);
});

test("an isolated long frame inside a window does not drop quality", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 3.6, 1 / 60);
  let changed = false;
  for (let i = 0; i < 68; i++) changed = perf.observe(1 / 60) || changed;
  changed = perf.observe(0.2) || changed;
  assert.equal(changed, false);
  assert.equal(perf.level, 0);
  // The same device with every frame at 25 FPS is still recognised as slow.
  assert.equal(observeFor(perf, 2.5, 1 / 40), true);
  assert.equal(perf.level, 3);
});

test("recovered quality needs a long clean run before it drops again", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 6.2, 1 / 60);
  assert.equal(observeFor(perf, 2.5, 1 / 56), true);
  assert.equal(perf.level, 1);
  // Five clean windows (after the cooldown) are needed to climb back up.
  observeFor(perf, 5, 1 / 60);
  assert.equal(perf.level, 1);
  let climbed = false;
  for (let i = 0; i < 6 && !climbed; i++)
    climbed = observeFor(perf, 1.2, 1 / 60);
  assert.equal(climbed, true);
  assert.equal(perf.level, 0);
});

test("sustained single-digit frame rates still receive emergency relief", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 9.6, 1 / 60);
  observeFor(perf, 8, 0.2);
  assert.ok(perf.level > 0);
});

test("hidden scenes pause measurement and visibility reset restores full quality", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 9.6, 1 / 60);
  observeFor(perf, 1.3, 1 / 20);
  assert.equal(perf.level, 4);
  observeFor(perf, 5, 1 / 60, { active: false });
  assert.equal(perf.level, 4);
  perf.reset();
  assert.equal(perf.level, 0);
  assert.equal(perf.profile.renderScale, 1);
});

test("saved render scale multiplies the adaptive factor instead of being overwritten", () => {
  const perf = new AdaptivePerformance();
  const full = { renderScale: 1 };
  assert.equal(effectiveRenderScale(100, full), 1);
  assert.equal(effectiveRenderScale(70, full), 0.7);
  assert.equal(effectiveRenderScale(125, full), 1.25);
  assert.equal(effectiveRenderScale(200, full), 1.5);
  assert.equal(effectiveRenderScale(70, { renderScale: 0.72 }), 0.504);
  assert.equal(effectiveRenderScale(70, { renderScale: 0.5 }), 0.35);
  assert.equal(effectiveRenderScale(100, { renderScale: 0.5 }), 0.5);
});

test("traffic count follows the same bounded adaptive profile", () => {
  assert.equal(effectiveTrafficCount(30, { trafficScale: 0.82 }), 25);
  assert.equal(effectiveTrafficCount(18, { trafficScale: 0.3 }), 5);
  assert.equal(effectiveTrafficCount(0, { trafficScale: 0.3 }), 0);
});

test("moving daylight shadows use a stable 15 Hz cadence before adaptive relief", () => {
  const base = {
    moving: true,
    night: 0,
    aloft: false,
    lean: true,
    split: false,
  };
  assert.equal(shadowInterval(base), 1 / 15);
  assert.equal(shadowInterval({ ...base, lean: false }), 1 / 15);
  assert.equal(shadowInterval({ ...base, split: true }), 1 / 15);
  assert.equal(shadowInterval({ ...base, relief: 2 }), 1 / 5);
  assert.equal(shadowInterval({ ...base, night: 1 }), 1);
});

test("performance mode slows moving daylight shadow refreshes to protect high-speed driving", () => {
  const base = {
    moving: true,
    night: 0,
    aloft: false,
    lean: true,
    split: false,
  };
  assert.equal(shadowInterval({ ...base, quality: "low" }), 1);
  assert.equal(shadowInterval({ ...base, quality: "medium" }), 1 / 15);
  assert.equal(shadowInterval({ ...base, quality: "ultra" }), 1 / 15);
});

test("renderer combines saved scale and traffic choices with the adaptive profile", async () => {
  const main = normalizeCode(await readFile(
    new URL("../src/main.js", import.meta.url),
    "utf8",
  ));
  assert.match(
    main,
    /import \{ AdaptivePerformance, ShadowPacer, effectiveRenderScale, effectiveTrafficCount, shadowInterval \} from '\.\/adaptive-quality\.js'/,
  );
  assert.match(main, /const adaptiveQuality = new AdaptivePerformance\(\)/);
  assert.match(
    main,
    /effectiveRenderScale\(save\.settings\.renderScale \?\? 100, adaptiveQuality\.profile\)/,
  );
  assert.match(
    main,
    /const trafficTarget = \(q\) => effectiveTrafficCount\(trafficBase\(q\)/,
  );
  assert.match(
    main,
    /trafficDensity \?\? 100\) \/ 100\), adaptiveQuality\.profile\)/,
  );
  assert.match(
    main,
    /shadowInterval\(\{[^\n]*lean: leanGpu,[^\n]*split: splitDriving,[^\n]*quality: effQuality\(\),[^\n]*relief: adaptiveQuality\.profile\.shadowRelief/,
  );
  assert.match(main, /powerPreference: 'high-performance'/);
  assert.match(main, /desynchronized: true/);
  assert.match(main, /const drivingTrafficTarget = \(q, speedKmh = 0\) =>/);
  assert.match(main, /speedKmh > 170 \? 0\.62 : speedKmh > 90 \? 0\.8 : 1/);
});

test("visible frame measurements reapply render and traffic cost when the governor changes level", async () => {
  const main = normalizeCode(await readFile(
    new URL("../src/main.js", import.meta.url),
    "utf8",
  ));
  assert.match(
    main,
    /const levelChanged = adaptiveQuality\.observe\(measured, \{ active: !hidden3d \}\); if \(levelChanged\) reliefApplyPending = true;/,
  );
  // Cheap relief lands at once at any speed; the buffer resize waits for a stop.
  assert.match(
    main,
    /if \(reliefApplyPending\) \{ reliefApplyPending = false; sky\.setShadowRelief\(adaptiveQuality\.profile\.shadowRelief\); world\.performanceRelief = adaptiveQuality\.profile\.shadowRelief; traffic\.setCount\(drivingTrafficTarget\(effQuality\(\), speedKmh\)\); renderer\.shadowMap\.needsUpdate = true; \}/,
  );
  assert.match(
    main,
    /const driving = \(game\.state === 'play' \|\| game\.state === 'split'\) && !hidden3d && speedKmh >= 8;/,
  );
  // The post buffer follows the governor at any speed; the canvas follows at a stop.
  assert.match(
    main,
    /const bufferTarget = pixelRatio\(\); if \(bufferTarget !== bufferPixelRatio \|\| adaptiveQuality\.level !== postLevel\) \{ if \(!driving && bufferTarget !== canvasPixelRatio\) \{ applyRes\(\); \} else \{ applyBuffer\(bufferTarget\); postLevel = adaptiveQuality\.level; \} \}/,
  );
  assert.match(main, /adaptiveQuality\.reset\(\)/);
});

test("a shadow refresh that overruns the frame budget stretches the cadence and earns it back", () => {
  const pacer = new ShadowPacer();
  assert.equal(pacer.scale, 1);
  assert.equal(pacer.observe(1 / 60), 1);
  for (let i = 0; i < 20; i++) pacer.observe(1 / 20);
  assert.equal(pacer.scale, 4);
  // A frame that was already late before the pass teaches nothing.
  assert.equal(pacer.observe(0.2, false), 4);
  assert.equal(pacer.observe(1 / 60, false), 4);
  for (let i = 0; i < 40; i++) pacer.observe(1 / 60);
  assert.equal(pacer.scale, 1);
});

test("the shadow focus snaps in whole-texel anchor steps a few metres wide at every relief", () => {
  for (const relief of [0, 2, 4]) {
    const cfg = shadowMapConfig("medium", "auto", false, relief);
    const texel = (2 * cfg.span) / cfg.size;
    const cell = shadowSnapCell(texel);
    const steps = cell / texel;
    assert.ok(Math.abs(steps - Math.round(steps)) < 1e-9);
    assert.ok(cell >= 5 && cell <= 8, `cell ${cell}`);
  }
  assert.equal(shadowSnapCell(0), 0);
});

test("main loop snapshots shadows on an anchor step and never stacks a pass on a late frame", async () => {
  const [main, sky] = await Promise.all([
    readFile(new URL("../src/main.js", import.meta.url), "utf8"),
    readFile(new URL("../src/world/sky.js", import.meta.url), "utf8"),
  ]);
  assert.match(sky, /const cell = shadowSnapCell\(texel\);/);
  assert.match(main, /const shadowOverdue = shadowT >= shadowPaced \* 2;/);
  assert.match(main, /shadowOverdue \|\| onTimeFrame/);
  assert.match(main, /shadowPace\.observe\(rawDt, shadowPendingClean\)/);
});

test("a steady 50 FPS drive still receives adaptive relief", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 3.6, 1 / 60);
  assert.equal(observeFor(perf, 3, 0.02), true);
  assert.ok(perf.level > 0);
});

test("single-digit frame times are measured in real elapsed time, not a 0.1 s clamp", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 3.6, 1 / 60);
  observeFor(perf, 6, 0.2); // thirty 5 FPS frames = six seconds of wall time
  assert.ok(perf.level >= 2);
});

test("pixel budget is capped before the adaptive render-scale factor", () => {
  const cap = Math.sqrt((3840 * 2160) / (3840 * 2160));
  assert.equal(cap, 1);
  assert.equal(budgetPixelRatio(1.5, 0.5, cap), cap * 0.5);
  assert.equal(budgetPixelRatio(0.7, 0.5, cap), 0.7);
  assert.equal(budgetPixelRatio(0, 0.5, cap), 0);
});

test("aloft shadow cadence no longer overrides night, standstill or low quality", () => {
  const base = {
    moving: true,
    night: 0,
    aloft: true,
    lean: true,
    split: false,
  };
  assert.equal(shadowInterval(base), 1 / 12);
  assert.equal(shadowInterval({ ...base, lean: false }), 1 / 15);
  assert.equal(shadowInterval({ ...base, night: 1 }), 1);
  assert.equal(shadowInterval({ ...base, moving: false }), 0.25);
  assert.equal(shadowInterval({ ...base, quality: "low" }), 1);
});

test("a short tab switch keeps achieved relief instead of restarting the ramp", () => {
  const perf = new AdaptivePerformance();
  observeFor(perf, 9.6, 1 / 60);
  observeFor(perf, 1.3, 1 / 20);
  assert.equal(perf.level, 4);
  perf.resetWindow();
  assert.equal(perf.level, 4);
  assert.equal(perf.profile.renderScale, 0.5);
});

test("GPU name marks are stripped before the hardware is classified", async () => {
  const main = normalizeCode(await readFile(
    new URL("../src/main.js", import.meta.url),
    "utf8",
  ));
  assert.ok(
    main.includes(".replace(/\\((tm|r)\\)|[\\u00ae\\u2122]/gi, '')"),
    "trademark marks must be removed before the GPU regexes run",
  );
});

test("quality settings show the live adaptive factor without replacing the saved render scale", async () => {
  const index = await readFile(
    new URL("../index.html", import.meta.url),
    "utf8",
  );
  const settings = await readFile(
    new URL("../src/ui/settings.js", import.meta.url),
    "utf8",
  );
  assert.match(index, /id="adaptiveQualityValue"/);
  assert.match(settings, /this\.refreshAdaptiveQuality\(\)/);
  assert.match(settings, /this\.game\.adaptiveQuality\?\.profile/);
  assert.match(settings, /profile\.renderScale/);
});
