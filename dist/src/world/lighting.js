// Module responsibility: city lighting fixtures and pooled light updates.
const TIERS = ["low", "medium", "high", "ultra"];
const AUTO_SIZES = { low: 768, medium: 1280, high: 2048, ultra: 4096 };
const LOW_SIZES = { low: 512, medium: 768, high: 1280, ultra: 1280 };
const SPANS = { low: 46, medium: 62, high: 96, ultra: 112 };
// An integrated GPU pays for the whole city depth pass on every refresh; a
// 1280 px map already lands about nine texels per metre over the 58 m lean
// span, so the 2048 px default bought no visible penumbra and stole frame time.
const LEAN_ULTRA_SIZES = { low: 768, auto: 1280, high: 1536 };
const RELIEF_SCALE = [1, 0.875, 0.75, 0.625, 0.5];

// Size in metres of one shadow-focus anchor step, rounded to a whole number of
// shadow texels so every step lands on the same texel grid. The frustum only
// needs a new depth pass when the focus crosses an anchor: below that distance
// the new map would draw the same shadows shifted by a texel or two, which is
// the shimmer the single-texel snap was added to avoid. A few metres of lag at
// the edge of a 46-112 m shadow frustum is invisible, while the depth pass is
// the largest single cost in a moving daylight frame.
export const SHADOW_SNAP_METRES = 6.5;

export function shadowSnapCell(texel, metres = SHADOW_SNAP_METRES) {
  if (!(texel > 0)) return 0;
  return Math.max(1, Math.round(metres / texel)) * texel;
}

export function shadowMapConfig(
  quality = "medium",
  detail = "auto",
  lean = false,
  relief = 0,
) {
  const tier = TIERS.includes(quality) ? quality : "medium";
  const mode = detail === "low" || detail === "high" ? detail : "auto";
  const index = TIERS.indexOf(tier);
  const lowIndex = index < 2 ? 0 : 1;
  const targetIndex =
    mode === "low"
      ? lowIndex
      : mode === "high"
        ? Math.min(TIERS.length - 1, index + 1)
        : index;
  const targetTier = TIERS[targetIndex];
  let size = mode === "low" ? LOW_SIZES[tier] : AUTO_SIZES[targetTier];
  let span = SPANS[targetTier];
  if (lean && tier === "ultra") {
    size = LEAN_ULTRA_SIZES[mode];
    span = mode === "low" ? SPANS.low : 58;
  }
  const reliefIndex = Number.isFinite(relief)
    ? Math.max(0, Math.min(4, Math.round(relief)))
    : 0;
  size = Math.max(
    512,
    Math.floor((size * RELIEF_SCALE[reliefIndex]) / 64) * 64,
  );
  return { size, span };
}
