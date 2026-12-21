// Module responsibility: adaptive quality governor and bounded render/traffic profiles.
const LEVELS = Object.freeze([
  Object.freeze({
    renderScale: 1,
    trafficScale: 1,
    shadowRelief: 0,
    bloomScale: 1,
  }),
  Object.freeze({
    renderScale: 1,
    trafficScale: 0.82,
    shadowRelief: 1,
    bloomScale: 0.82,
  }),
  Object.freeze({
    renderScale: 0.94,
    trafficScale: 0.64,
    shadowRelief: 2,
    bloomScale: 0.64,
  }),
  Object.freeze({
    renderScale: 0.84,
    trafficScale: 0.46,
    shadowRelief: 3,
    bloomScale: 0.46,
  }),
  Object.freeze({
    renderScale: 0.72,
    trafficScale: 0.3,
    shadowRelief: 4,
    bloomScale: 0.3,
  }),
]);

const WINDOW = 1.2;
const WARMUP = 3;
const SLOW_DT = 1 / 48;
const FAST_DT = 1 / 57;

export class AdaptivePerformance {
  constructor() {
    this.reset();
  }

  reset() {
    this.level = 0;
    this.warm = 0;
    this.cooldown = 0;
    this.slowWindows = 0;
    this.fastWindows = 0;
    this.lastAvg = 0;
    this._resetWindow();
  }

  get profile() {
    return LEVELS[this.level];
  }

  _resetWindow() {
    this.total = 0;
    this.frames = 0;
  }

  observe(dt, { active = true } = {}) {
    if (!active || !Number.isFinite(dt) || dt <= 0 || dt > 0.25) {
      this._resetWindow();
      this.slowWindows = 0;
      this.fastWindows = 0;
      return false;
    }

    dt = Math.min(dt, 0.1);
    this.warm += dt;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.total += dt;
    this.frames++;
    if (this.total + 1e-9 < WINDOW) return false;

    const avg = this.total / this.frames;
    this.lastAvg = avg;
    this._resetWindow();

    if (this.warm + 1e-9 < WARMUP) {
      this.slowWindows = 0;
      this.fastWindows = 0;
      return false;
    }

    if (avg > SLOW_DT) {
      this.slowWindows++;
      this.fastWindows = 0;
    } else if (avg < FAST_DT) {
      this.fastWindows++;
      this.slowWindows = 0;
    } else {
      this.slowWindows = 0;
      this.fastWindows = 0;
    }

    if (this.cooldown > 0) return false;
    const urgent = avg > 0.045 && this.warm > 9;
    let changed = false;
    if (
      this.slowWindows >= (urgent ? 1 : 2) &&
      this.level < LEVELS.length - 1
    ) {
      this.level++;
      changed = true;
    } else if (this.fastWindows >= 5 && this.level > 0) {
      this.level--;
      changed = true;
    }
    if (changed) {
      this.cooldown = 4;
      this.slowWindows = 0;
      this.fastWindows = 0;
    }
    return changed;
  }
}

export function effectiveRenderScale(savedScale, profile) {
  const saved = Number.isFinite(savedScale)
    ? Math.max(0.7, Math.min(1.25, savedScale / 100))
    : 1;
  return Math.round(Math.max(0.7, saved * profile.renderScale) * 1000) / 1000;
}

export function effectiveTrafficCount(base, profile) {
  return Math.max(0, Math.round(base * profile.trafficScale));
}

export function msaaSamples(
  quality,
  { lean = false, antiAliasing = "auto", relief = 0 } = {},
) {
  if (antiAliasing === "off" || lean) return 0;
  // Once the governor has already reduced resolution and scene population,
  // framebuffer MSAA is the next expensive quality knob. The post chain's
  // sharpen pass keeps edges readable, so dropping samples here protects frame
  // time without making the healthy/default path softer.
  if (relief >= 2) return 0;
  if (antiAliasing === "high") return 4;
  if (quality === "low") return 0;
  return quality === "high" || quality === "ultra" ? 4 : 2;
}

export function shadowInterval({
  moving,
  night,
  aloft,
  lean,
  split,
  quality = "medium",
  relief = 0,
}) {
  // A moving daylight shadow map is a full depth render of the city. Thirty
  // updates per second remains useful on quality modes, but recurring depth
  // uploads can stall a low-end GPU while the camera is travelling. Performance
  // mode therefore refreshes at a relaxed 1 Hz; stopping the car returns to the
  // normal stationary cadence.
  const base =
    moving && night < 0.7 && !aloft
      ? quality === "low"
        ? 1
        : 1 / 30
      : aloft
        ? lean
          ? 1 / 12
          : 1 / 15
        : 0.25;
  return base * (1 + relief);
}
