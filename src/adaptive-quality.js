// Module responsibility: adaptive quality governor and bounded render/traffic profiles.
// The flashiest level renders at full quality, while the lower levels trim traffic,
// shadows and bloom and shrink the render buffer. The bottom level drops the
// linear resolution to half: at a true 4K target that is a 1080p buffer, the
// smallest pixel count that still gives a clean picture on a 1080p panel. On a
// fill-bound GPU the buffer size is the main frame cost, so this deeper step is
// what keeps a 4K preset above 60 fps instead of settling at 45-55 fps.
// A slow window can now skip several levels at once when its measured frame time
// needs a much smaller buffer; the saved render scale still multiplies the
// profile, and the buffer shrinks only after sustained slow frames.
const LEVELS = Object.freeze([
  Object.freeze({
    renderScale: 1,
    trafficScale: 1,
    shadowRelief: 0,
    bloomScale: 1,
  }),
  Object.freeze({
    renderScale: 0.94,
    trafficScale: 0.82,
    shadowRelief: 2,
    bloomScale: 0.82,
  }),
  Object.freeze({
    renderScale: 0.88,
    trafficScale: 0.72,
    shadowRelief: 3,
    bloomScale: 0.72,
  }),
  Object.freeze({
    renderScale: 0.72,
    trafficScale: 0.58,
    shadowRelief: 4,
    bloomScale: 0.58,
  }),
  Object.freeze({
    renderScale: 0.5,
    trafficScale: 0.42,
    shadowRelief: 4,
    bloomScale: 0.38,
  }),
]);

const WINDOW = 1.2;
// One measurement window is enough to confirm that the preset is running
// slower than a 60 fps display. The old three-second warm-up left a freshly
// selected 4K preset stuttering for several seconds before the first relief.
// The loop still discards the first window (hidden-tab and boot transients).
const WARMUP = 0.6;
// A 60 Hz display delivers ~16.7 ms frames. Anything slower than ~59 fps is
// already missing frames, so it must count as slow: the old 1/48 cutoff left
// 48-57 fps in a dead band that reset both counters and never got relief.
// Every window that is neither slow nor dropping frames earns recovery credit,
// so a panel that sits just above the slow line can still climb back up. The
// old requirement of a perfect sub-16.95 ms average left a machine on the 60 Hz
// edge at the lowest level for the whole session.
const SLOW_DT = 1 / 59;
// Recovery takes longer than reduction: a device that just needed relief must
// prove it can hold a steady cadence for several seconds before the quality
// climbs back. Each flip resized the post buffers and the shadow map — a
// visible stutter in the middle of a drive.
const RECOVER_WINDOWS = 5;
const COOLDOWN = 2;
// A single slow frame (a texture upload, a garbage collection, a shadow map
// rebuild) says nothing about the device's steady frame budget. Average the
// middle of the window and drop the top and bottom tenth so an isolated 100 ms
// stall cannot look like sustained 25 FPS and push the quality down for no
// reason.
const TRIM = 0.1;
// A single slow frame is noise, but a window that keeps dropping frames (even
// when the trimmed average still reads 60 fps) is lag the player sees. Count
// any frame over HITCH_DT (20 ms) as a dropped frame: on a 144 Hz screen a
// frame that misses twice runs 20.8 ms, which is exactly the stutter a player
// feels. Three or more in a window, or 4% of its frames, mark the window as
// slow so the governor steps down until frames stop dropping.
const HITCH_DT = 1 / 50;
const HITCH_SHARE = 0.04;
const HITCH_MIN = 3;
// A level that was climbed back into and then failed again is not retried on
// the same short timer: each failed climb doubles the clean proof needed, up
// to eight times. At the highest render scale a level that cannot hold 60 fps
// kept being retried every few seconds, and each retry resized the post buffers
// - a hitch the driver felt but no frame-rate gain. Eight times the proof means
// a failed level is revisited about once a minute, and the ladder keeps its
// relief. A level that holds clean for a while clears its penalty.
const RETRY_CAP = 8;
const HOLD_WINDOWS = 30;

export class AdaptivePerformance {
  constructor() {
    this.samples = [];
    this.total = 0;
    this.reset();
  }

  reset() {
    this.level = 0;
    this.warm = 0;
    this.cooldown = 0;
    this.slowWindows = 0;
    this.fastWindows = 0;
    this.lastAvg = 0;
    this.retryMul = 1;
    this.pendingClimb = false;
    this.holdWindows = 0;
    this._resetWindow();
  }

  get profile() {
    return LEVELS[this.level];
  }

  _resetWindow() {
    this.total = 0;
    this.samples.length = 0;
  }

  _windowAverage() {
    const n = this.samples.length;
    if (n < 8) return this.total / Math.max(1, n);
    const sorted = this.samples.slice().sort((a, b) => a - b);
    const drop = Math.floor(n * TRIM);
    let sum = 0;
    for (let i = drop; i < n - drop; i++) sum += sorted[i];
    return sum / (n - drop * 2);
  }

  // Forget the current measurement window without throwing away the achieved
  // relief. A quick tab switch should not restart the full-cost ramp.
  resetWindow() {
    this._resetWindow();
    this.slowWindows = 0;
    this.fastWindows = 0;
    this.cooldown = 0;
  }

  observe(dt, { active = true } = {}) {
    if (!active || !Number.isFinite(dt) || dt <= 0 || dt > 0.25) {
      this._resetWindow();
      this.slowWindows = 0;
      this.fastWindows = 0;
      return false;
    }

    // Use the real frame time (already bounded to 0.25 s by the caller). The
    // old 0.1 s clamp also scaled down the window, warmup and cooldown clock,
    // so at 5 fps every phase ran at half wall-clock speed and the average
    // reported 10 fps instead of 5 fps - exactly when relief was most needed.
    this.warm += dt;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.total += dt;
    this.samples.push(dt);
    if (this.total + 1e-9 < WINDOW) return false;

    const avg = this._windowAverage();
    this.lastAvg = avg;
    const n = this.samples.length;
    let hitches = 0;
    for (let i = 0; i < n; i++) if (this.samples[i] > HITCH_DT) hitches++;
    const hitchShare = n ? hitches / n : 0;
    const hitchy =
      n >= 12 && hitches >= HITCH_MIN && hitchShare >= HITCH_SHARE;
    this._resetWindow();

    if (this.warm + 1e-9 < WARMUP) {
      this.slowWindows = 0;
      this.fastWindows = 0;
      return false;
    }

    if (avg > SLOW_DT) {
      this.slowWindows++;
      this.fastWindows = 0;
    } else if (hitchy) {
      // Fast on average but dropping frames: count it with the slow windows,
      // and do not reset the clean-window proof (a single hitchy window should
      // not restart a climb that is making progress).
      this.slowWindows++;
    } else {
      this.fastWindows++;
      this.slowWindows = 0;
    }

    // Fast windows accumulated during the cooldown would immediately undo the
    // step we just took, producing an endless quality oscillation on devices
    // that sit right on a level boundary. Slow windows are still acted on: if
    // the first reduction was not enough, the next window must not sit at a
    // lagging quality level just because a recovery timer is running.
    const cooling = this.cooldown > 0;
    if (cooling) this.fastWindows = 0;
    // A device that is far below budget needs relief now rather than after the
    // fixed warm-up; the relative threshold leaves healthy 60 Hz play alone.
    const urgent = avg > SLOW_DT * 1.5;
    let changed = false;
    if (
      this.slowWindows >= (urgent ? 1 : 2) &&
      this.level < LEVELS.length - 1
    ) {
      // Fill-bound frame time grows with pixel count, so the linear scale that
      // fits the budget is sqrt(budget / measured). Pick the first level at or
      // below it so a 4K buffer that is far too slow reaches 1080p in one step
      // instead of spending a second per intermediate level. The 1.02 margin
      // avoids skipping a level that already fits closely.
      const needed =
        Math.sqrt(SLOW_DT / avg) * this.profile.renderScale * 1.02;
      let next = this.level + 1;
      while (
        next < LEVELS.length - 1 &&
        LEVELS[next].renderScale > needed
      )
        next++;
      this.level = next;
      changed = true;
      // A level that was regained and failed again is expensive to retry:
      // every flip resizes the post buffers, which is a stutter of its own.
      if (this.pendingClimb) {
        this.pendingClimb = false;
        this.retryMul = Math.min(RETRY_CAP, this.retryMul * 2);
      }
      this.holdWindows = 0;
    } else if (
      !cooling &&
      this.fastWindows >= RECOVER_WINDOWS * this.retryMul &&
      this.level > 0
    ) {
      this.level--;
      changed = true;
      this.pendingClimb = true;
      this.holdWindows = 0;
    } else if (this.pendingClimb) {
      this.holdWindows++;
      if (this.holdWindows >= HOLD_WINDOWS) {
        this.pendingClimb = false;
        this.retryMul = 1;
      }
    }
    if (changed) {
      this.cooldown = COOLDOWN;
      this.slowWindows = 0;
      this.fastWindows = 0;
    }
    return changed;
  }
}

export function effectiveRenderScale(savedScale, profile) {
  const saved = Number.isFinite(savedScale)
    ? Math.max(0.7, Math.min(1.5, savedScale / 100))
    : 1;
  return Math.round(Math.max(0.3, saved * profile.renderScale) * 1000) / 1000;
}

export function effectiveTrafficCount(base, profile) {
  return Math.max(0, Math.round(base * profile.trafficScale));
}

// Compose the display pixel budget with the adaptive render-scale factor.
// Capping the already-scaled ratio (the old order) made every governor level a
// no-op once the cap kicked in: on 4K / high-DPI ultra screens levels 0-3 all
// returned the same clamped ratio, so the framebuffer never shrank. Cap the
// unscaled ratio first and apply the adaptive factor to the capped value. When
// the raw ratio is already under the cap it already contains the adaptive
// factor, so leave it alone.
export function budgetPixelRatio(raw, adaptive, cap) {
  if (!Number.isFinite(raw) || raw <= 0) return raw;
  if (!(raw > cap)) return raw;
  return cap * adaptive;
}

export function msaaSamples(
  quality,
  { lean = false, antiAliasing = "auto", relief = 0 } = {},
) {
  if (antiAliasing === "off" || lean) return 0;
  // Framebuffer MSAA is the most expensive single knob on a GPU that is short
  // of fill rate, so it is the first thing the governor gives up: waiting for
  // relief 2 left a whole level in which the game still paid for multisampling
  // at a reduced resolution. The post chain's sharpen pass keeps edges
  // readable, and full quality (relief 0) still restores MSAA.
  if (relief >= 1) return 0;
  if (antiAliasing === "high") return 4;
  if (quality === "low") return 0;
  return quality === "high" || quality === "ultra" ? 4 : 2;
}

export function shadowInterval({
  moving,
  night,
  aloft,
  lean,
  quality = "medium",
  relief = 0,
}) {
  // A moving daylight shadow map is a full depth render of the city. Fifteen
  // updates per second keeps the moving shadow responsive without making the
  // depth pass compete with acceleration frames. Performance mode still
  // refreshes at a relaxed 1 Hz; stopping the car returns to the normal
  // stationary cadence.
  const base =
    night >= 0.7
      ? 1
      : moving
        ? quality === "low"
          ? 1
          : aloft
            ? lean
              ? 1 / 12
              : 1 / 15
            : 1 / 15
        : 0.25;
  return base * (1 + relief);
}

// Learns what a shadow depth pass costs on this GPU. A refresh that ran on an
// otherwise on-time frame and still overran the frame budget is a pass the
// machine cannot afford at the base cadence, so the cadence stretches; a
// refresh that fits earns the rate back. A refresh forced out by the overdue
// guard does not teach the pacer anything because the frame was already late
// when it started.
export class ShadowPacer {
  constructor() {
    this.scale = 1;
  }

  observe(dt, cleanStart = true) {
    if (!cleanStart || !Number.isFinite(dt) || dt <= 0) return this.scale;
    this.scale =
      dt > 1 / 55
        ? Math.min(4, this.scale * 1.35)
        : Math.max(1, this.scale * 0.85);
    return this.scale;
  }

  reset() {
    this.scale = 1;
  }
}
