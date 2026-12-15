// Text-only pad legends. On-screen hints use the CSS icon set, but toasts and
// loading tips cannot carry markup, so they name the buttons instead — with the
// same words the icons show, so the two never disagree.
const NAMES = {
  xb: {
    a: "A",
    b: "B",
    x: "X",
    y: "Y",
    lb: "LB",
    rb: "RB",
    lt: "LT",
    rt: "RT",
    view: "VIEW",
    menu: "MENU",
  },
  ps: {
    a: "✕",
    b: "○",
    x: "□",
    y: "△",
    lb: "L1",
    rb: "R1",
    lt: "L2",
    rt: "R2",
    view: "CREATE",
    menu: "OPTIONS",
  },
};

export function padUi() {
  return !!(
    typeof document !== "undefined" &&
    document.body &&
    document.body.classList.contains("pad-ui")
  );
}

// '{rt} throttle · {a} handbrake' -> 'R2 throttle · ✕ handbrake' on a DualSense.
export function padTip(text) {
  const set =
    typeof document !== "undefined" &&
    document.body &&
    document.body.classList.contains("pad-ps")
      ? NAMES.ps
      : NAMES.xb;
  return text.replace(/\{(\w+)\}/g, (m, k) => set[k] || m);
}

// Picks the keyboard wording or the pad wording for the device in hand.
export function keyTip(keyboard, pad) {
  return padUi() ? padTip(pad) : keyboard;
}
