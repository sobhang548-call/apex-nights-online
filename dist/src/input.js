// Module responsibility: keyboard, gamepad, and action-edge input state.
const BLOCK_DEFAULT = new Set([
  "Space",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);
const FIXED_KEYS = new Set([
  "Enter",
  "NumpadEnter",
  "Escape",
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

// Gameplay still consumes these canonical codes. Physical bindings stop here.
export const ACTIONS = [
  { id: "throttle", label: "Throttle", code: "KeyW", key: "KeyW", pad: 7 },
  { id: "brake", label: "Brake / reverse", code: "KeyS", key: "KeyS", pad: 6 },
  { id: "left", label: "Steer left", code: "KeyA", key: "KeyA", pad: -1 },
  { id: "right", label: "Steer right", code: "KeyD", key: "KeyD", pad: -1 },
  { id: "handbrake", label: "Handbrake", code: "Space", key: "Space", pad: 0 },
  {
    id: "boost",
    label: "Nitrous",
    code: "ShiftLeft",
    key: "ShiftLeft",
    pad: 2,
  },
  { id: "shiftDown", label: "Gear down", code: "KeyQ", key: "KeyQ", pad: 4 },
  { id: "shiftUp", label: "Gear up", code: "KeyE", key: "KeyE", pad: 5 },
  {
    id: "interact",
    label: "Interact / split race",
    code: "KeyF",
    key: "KeyF",
    pad: 3,
  },
  { id: "camera", label: "Cycle camera", code: "KeyC", key: "KeyC", pad: 1 },
  { id: "reset", label: "Reset car", code: "KeyR", key: "KeyR", pad: 8 },
  { id: "map", label: "City map", code: "KeyM", key: "KeyM", pad: 12 },
  {
    id: "chase",
    label: "Chase camera",
    code: "Digit1",
    key: "Digit1",
    pad: -1,
  },
  {
    id: "hood",
    label: "Bonnet camera",
    code: "Digit2",
    key: "Digit2",
    pad: -1,
  },
  {
    id: "cockpit",
    label: "Cockpit camera",
    code: "Digit3",
    key: "Digit3",
    pad: 14,
  },
  {
    id: "cameraLeft",
    label: "Left camera",
    code: "Digit4",
    key: "Digit4",
    pad: 15,
  },
  {
    id: "cameraRight",
    label: "Right camera",
    code: "Digit5",
    key: "Digit5",
    pad: -1,
  },
  { id: "rear", label: "Rear camera", code: "Digit6", key: "Digit6", pad: -1 },
  { id: "vote", label: "Next-race vote", code: "KeyV", key: "KeyV", pad: -1 },
  {
    id: "cameraAlt",
    label: "Cycle camera (alternate)",
    code: "KeyC",
    key: null,
    pad: 13,
  },
];
export const PAD_LABELS = [
  "A / Cross",
  "B / Circle",
  "X / Square",
  "Y / Triangle",
  "LB / L1",
  "RB / R1",
  "LT / L2",
  "RT / R2",
  "View / Share",
  "Menu / Options (fixed)",
  "Left stick click",
  "Right stick click",
  "D-pad up",
  "D-pad down",
  "D-pad left",
  "D-pad right",
  "Home",
  "Touchpad",
];
const PAD_TRIGGER = 0.28;
const PAD_STICK_DEAD = 0.16;
const MENU_DPAD = [
  [12, "ArrowUp"],
  [13, "ArrowDown"],
  [14, "ArrowLeft"],
  [15, "ArrowRight"],
];
const SLOT_EDGES = [
  "confirm",
  "back",
  "submit",
  "start",
  "vote",
  "up",
  "down",
  "left",
  "right",
  "shiftUp",
  "shiftDown",
];
const CANONICAL = new Set(ACTIONS.map((a) => a.code));

export function validKey(code) {
  return (
    typeof code === "string" &&
    !FIXED_KEYS.has(code) &&
    /^(Key[A-Z]|Digit[0-9]|Numpad[0-9]|Space|ShiftLeft|ShiftRight|ControlLeft|ControlRight|AltLeft|AltRight|Backspace|CapsLock|Comma|Period|Slash|Semicolon|Quote|BracketLeft|BracketRight|Backslash|Minus|Equal|Backquote|Insert|Delete|Home|End|PageUp|PageDown)$/.test(
      code,
    )
  );
}

export function keyLabel(code) {
  return code
    ? code
        .replace(/^Key|^Digit/, "")
        .replace("Arrow", "")
        .replace(/(Left|Right)$/, " $1")
        .toUpperCase()
    : "UNBOUND";
}

export function defaultControls() {
  return {
    keyboard: Object.fromEntries(
      ACTIONS.filter((a) => a.key).map((a) => [a.id, a.key]),
    ),
    pad: Object.fromEntries(ACTIONS.map((a) => [a.id, a.pad])),
    sensitivity: 1,
  };
}

// Swapping means every valid physical input has one owner, including triggers.
export function swapBinding(bindings, id, value) {
  const other = Object.keys(bindings).find(
    (k) => k !== id && bindings[k] === value && value !== -1,
  );
  if (other) bindings[other] = bindings[id];
  bindings[id] = value;
  return other;
}

export function normalizeControls(value) {
  const out = defaultControls();
  for (const a of ACTIONS) {
    const key = value?.keyboard?.[a.id];
    if (a.key && validKey(key)) swapBinding(out.keyboard, a.id, key);
    const pad = value?.pad?.[a.id];
    if (
      Number.isInteger(pad) &&
      pad >= -1 &&
      pad < PAD_LABELS.length &&
      pad !== 9 &&
      pad !== 16
    )
      swapBinding(out.pad, a.id, pad);
  }
  const sensitivity = value?.sensitivity;
  if (typeof sensitivity === "number" && Number.isFinite(sensitivity))
    out.sensitivity = Math.max(0.5, Math.min(2, sensitivity));
  return out;
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function stickDead(v) {
  const m = Math.abs(v);
  if (m < PAD_STICK_DEAD) return 0;
  return (Math.sign(v) * (m - PAD_STICK_DEAD)) / (1 - PAD_STICK_DEAD);
}

// Some PlayStation drivers expose L2/R2 as analog axes instead of the standard
// buttons 6/7. Keep the standard Gamepad mapping first, then use the common
// raw-axis layouts only for a non-standard device.
function triggerAxisValue(g, axes) {
  for (const index of axes) {
    const raw = Number(g.axes?.[index]);
    if (!Number.isFinite(raw)) continue;
    const value = raw <= -0.9 ? 0 : raw >= 0.9 ? 1 : Math.max(0, raw);
    if (value > 0.05) return clamp(value, 0, 1);
  }
  return 0;
}

function axisPressed(value, positive = true) {
  const n = Number(value);
  if (!Number.isFinite(n)) return false;
  return positive ? n > 0.55 : n < -0.55;
}

function controllerFamily(id = "") {
  const name = String(id).toLowerCase();
  if (/xbox|xinput|microsoft/.test(name)) return "Xbox";
  if (/dualshock|dualsense|playstation|wireless controller|sony/.test(name)) return "PlayStation";
  return "Gamepad";
}

export class Input {
  constructor(canvas, controls) {
    this.controls = normalizeControls(controls);
    this.physicalDown = new Set();
    this.blockedKeys = new Set();
    this.capture = null;
    this.keyMap = new Map();
    this._rebuildKeyMap();
    this.down = new Set();
    this.edge = new Set();
    // Gear changes are action pulses, not held controls. Keep them queued until
    // the next driving simulation step so a render frame with no fixed step
    // cannot swallow the first press.
    this._shiftQueue = 0;
    this.padDown = new Set();
    this.padEdge = new Set();
    this.pad = null;
    this.padName = "";
    this.padSteer = 0;
    this.padThrottle = 0;
    this.padBrake = 0;
    this.padLookX = 0;
    this.padLookY = 0;
    this.padConnected = false;
    this.padConfirm = false;
    this.padBack = false;
    this.menuMode = false;
    this.pads = [];
    this.padSlots = [];
    this.padClaims = new Map();
    // The controller the player just connected should become the active driver
    // even when Steam exposes a virtual pad at a lower index.
    this.preferredPadIndex = null;
    this._slotCache = new Map();
    this.canvas = canvas;
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.dragging = false;
    this._lastX = 0;
    this._lastY = 0;
    this.enabled = true;
    this._bind();
  }

  _bind() {
    window.addEventListener(
      "keydown",
      (e) => {
        this.physicalDown.add(e.code);
        if (this.capture) {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (!e.repeat) this.capture(e.code, "keyboard");
          return;
        }
        if (!this.blockedKeys.has(e.code) && this.enabled) {
          const code = this.canonicalKey(e.code);
          if (code) {
            if (!this.down.has(code)) this.edge.add(code);
            if (!this.down.has(code) && code === "KeyE") this._shiftQueue |= 1;
            if (!this.down.has(code) && code === "KeyQ") this._shiftQueue |= 2;
            this.down.add(code);
          }
        }
        // Native menu controls (Tab, range/select arrows and Space) stay usable.
        if (
          !this.menuMode &&
          (BLOCK_DEFAULT.has(e.code) || this.keyMap.has(e.code))
        )
          e.preventDefault();
      },
      { passive: false, capture: true },
    );

    window.addEventListener("keyup", (e) => {
      this.physicalDown.delete(e.code);
      this.blockedKeys.delete(e.code);
      this.down.clear();
      for (const key of this.physicalDown) {
        const code = this.canonicalKey(key);
        if (code && !this.blockedKeys.has(key) && !this.capture && this.enabled)
          this.down.add(code);
      }
    });

    window.addEventListener("blur", () => {
      this.releaseAll();
      this.physicalDown.clear();
      this.blockedKeys.clear();
    });

    window.addEventListener("gamepadconnected", (e) => {
      const g = e.gamepad;
      if (g) {
        this._slotCache.delete(g.index);
        // Bluetooth reconnects commonly reuse the same browser index. A claim
        // belonging to the old device must not strand the replacement pad as a
        // non-primary controller after split-screen has ended.
        this.padClaims.delete(g.index);
        this.preferredPadIndex = g.index;
      }
      this.padName = g && g.id ? `${controllerFamily(g.id)} · ${g.id}` : "Gamepad";
      this.releaseAll();
    });

    window.addEventListener("gamepaddisconnected", (e) => {
      if (e.gamepad) {
        this._slotCache.delete(e.gamepad.index);
        this.padClaims.delete(e.gamepad.index);
        if (this.preferredPadIndex === e.gamepad.index)
          this.preferredPadIndex = null;
      }
      this.releaseAll();
    });

    const el = this.canvas;
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      this.dragging = true;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
      el.setPointerCapture?.(e.pointerId);
    });
    window.addEventListener("pointermove", (e) => {
      if (!this.dragging) return;
      this.mouseDX += e.clientX - this._lastX;
      this.mouseDY += e.clientY - this._lastY;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
    });
    const end = () => {
      this.dragging = false;
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  _rebuildKeyMap() {
    this.keyMap.clear();
    for (const a of ACTIONS)
      if (a.key) this.keyMap.set(this.controls.keyboard[a.id], a.code);
    if (
      this.controls.keyboard.boost === "ShiftLeft" &&
      !this.keyMap.has("ShiftRight")
    )
      this.keyMap.set("ShiftRight", "ShiftLeft");
  }

  canonicalKey(code) {
    if (this.menuMode || FIXED_KEYS.has(code)) return code;
    return (
      this.keyMap.get(code) ||
      (CANONICAL.has(code) || code === "ShiftRight" ? null : code)
    );
  }

  configure(controls) {
    this.controls = normalizeControls(controls);
    this._rebuildKeyMap();
    this.releaseAll();
  }

  setCapture(handler) {
    this.capture = handler;
    this.releaseAll();
  }

  // Quarantine held physical inputs until release, not just for one frame.
  releaseAll() {
    for (const key of this.physicalDown) this.blockedKeys.add(key);
    this.down.clear();
    this.edge.clear();
    this._shiftQueue = 0;
    this.padDown.clear();
    this.padEdge.clear();
    this.padConfirm = this.padBack = false;
    this.padThrottle =
      this.padBrake =
      this.padSteer =
      this.padLookX =
      this.padLookY =
        0;
    this.mouseDX = this.mouseDY = 0;
    this.dragging = false;
    for (const s of this._slotCache.values()) {
      for (const i of s.prev) s.blocked.add(i);
      s.sticksBlocked = true;
      s.keys.clear();
      s.edge.clear();
      s.rawEdge.clear();
      s.throttle = s.brake = s.steer = s.lookX = s.lookY = 0;
      s.handbrake = s.boost = false;
      for (const field of SLOT_EDGES) s[field] = false;
    }
  }

  // Read each pad once; snapshots may be new objects every frame. Identity is
  // index + id, and the same slot/sets are reused until a device disconnects.
  pollGamepad() {
    const list =
      typeof navigator !== "undefined" && navigator.getGamepads
        ? navigator.getGamepads()
        : null;
    this.pads.length = 0;
    this.padSlots.length = 0;
    let primary = null;
    let fallback = null;
    let active = null;
    let knownFamily = null;
    if (list)
      for (let i = 0; i < list.length; i++) {
        const g = list[i];
        if (!g || !g.connected) continue;
        this.pads.push(g);
        const s = this._readSlot(g);
        this.padSlots.push(s);
        if (this.padClaims.has(g.index)) continue;
        if (!fallback) fallback = s;
        if (g.index === this.preferredPadIndex) primary = s;
        const family = controllerFamily(g.id);
        if (!knownFamily && (family === "Xbox" || family === "PlayStation"))
          knownFamily = s;
        const hasInput =
          s.rawEdge.size > 0 ||
          s.throttle > 0.05 ||
          s.brake > 0.05 ||
          Math.abs(s.steer) > PAD_STICK_DEAD;
        if (!active && hasInput) active = s;
      }
    primary ||= active || knownFamily || fallback;
    for (const index of this._slotCache.keys()) {
      if (!list?.[index]?.connected) this._slotCache.delete(index);
    }
    for (const index of this.padClaims.keys()) {
      if (!list?.[index]?.connected) this.padClaims.delete(index);
    }
    this.pad = primary ? list[primary.index] : null;
    this.padConnected = this.pads.length > 0;
    if (this.pads.length) {
      const connected = this.pad || this.pads[0];
      this.padName = connected.id
        ? `${controllerFamily(connected.id)} · ${connected.id}`
        : "Gamepad";
    }
    this.padDown.clear();
    this.padConfirm = this.padBack = false;
    this.padThrottle =
      this.padBrake =
      this.padSteer =
      this.padLookX =
      this.padLookY =
        0;
    if (!this.enabled || this.capture) return;

    if (this.menuMode) {
      // All pads can operate pause/settings, including claimed split pads.
      for (const s of this.padSlots) {
        this.padConfirm ||= s.confirm;
        this.padBack ||= s.back || s.start;
        for (const [i, code] of MENU_DPAD) {
          if (s.prev.has(i) && !s.blocked.has(i)) this.padDown.add(code);
          if (s.rawEdge.has(i)) this.padEdge.add(code);
        }
      }
      return;
    }
    const connectedClaim = this.pads.some((g) => this.padClaims.has(g.index));
    if (!primary || connectedClaim) return;
    for (const code of primary.keys) this.padDown.add(code);
    for (const code of primary.edge) this.padEdge.add(code);
    if (primary.edge.has("KeyE")) this._shiftQueue |= 1;
    if (primary.edge.has("KeyQ")) this._shiftQueue |= 2;
    this.padThrottle = primary.throttle;
    this.padBrake = primary.brake;
    this.padSteer = primary.steer;
    this.padLookX = primary.lookX;
    this.padLookY = primary.lookY;
    this.mouseDX += this.padLookX * 8;
    this.mouseDY += this.padLookY * 8;
  }

  _buttonValue(g, s, i) {
    if (i < 0 || s.blocked.has(i)) return 0;
    const b = g.buttons?.[i];
    if (!b) return 0;
    const v = Number.isFinite(b.value) ? b.value : b.pressed ? 1 : 0;
    return i === 6 || i === 7
      ? clamp((v - PAD_TRIGGER) / (1 - PAD_TRIGGER), 0, 1)
      : b.pressed || v > 0.5
        ? 1
        : 0;
  }

  _triggerValue(g, s, i, fallbackAxes) {
    const standard = this._buttonValue(g, s, i);
    // Bluetooth Xbox HID drivers are inconsistent: Chrome can report
    // mapping="standard" while leaving RT/LT at zero in buttons[6]/[7] and
    // exposing the trigger values on axes instead. Prefer the standard button
    // when it is active, but always fall back when it is not.
    return standard > 0 ? standard : triggerAxisValue(g, fallbackAxes);
  }

  _readSlot(g) {
    let s = this._slotCache.get(g.index);
    if (!s || s.name !== g.id) {
      s = {
        index: g.index,
        name: g.id,
        prev: new Set(),
        rawEdge: new Set(),
        blocked: new Set(),
        keys: new Set(),
        edge: new Set(),
        next: new Set(),
        values: {},
        sticksBlocked: false,
      };
      this._slotCache.set(g.index, s);
    }
    for (let i = 0; i < g.buttons.length; i++) {
      const b = g.buttons[i];
      const on = !!(
        b.pressed || b.value > (i === 6 || i === 7 ? PAD_TRIGGER : 0.5)
      );
      if (on) {
        if (!s.prev.has(i) && !s.blocked.has(i)) s.rawEdge.add(i);
        s.prev.add(i);
      } else {
        s.prev.delete(i);
        s.blocked.delete(i);
      }
    }
    if (this.capture) {
      for (const i of s.rawEdge) {
        if (!this.capture) break;
        this.capture(i, "pad");
        break;
      }
    }
    const active = this.enabled && !this.capture;
    s.next.clear();
    for (const a of ACTIONS) {
      const v = active ? this._buttonValue(g, s, this.controls.pad[a.id]) : 0;
      s.values[a.id] = v;
      if (v > 0) s.next.add(a.code);
    }
    if (active && s.prev.has(9) && !s.blocked.has(9)) s.next.add("Escape");
    for (const code of s.next) if (!s.keys.has(code)) s.edge.add(code);
    const old = s.keys;
    s.keys = s.next;
    s.next = old;
    const axes = g.axes || [];
    // Some browser/driver combinations expose the D-pad as axes 6/7 rather
    // than buttons 12–15. Standard button mappings still take precedence.
    const dpadUp = s.rawEdge.has(12) || axisPressed(axes[7], false);
    const dpadDown = s.rawEdge.has(13) || axisPressed(axes[7], true);
    const dpadLeft = s.rawEdge.has(14) || axisPressed(axes[6], false);
    const dpadRight = s.rawEdge.has(15) || axisPressed(axes[6], true);
    if (
      Math.abs(axes[0] || 0) < PAD_STICK_DEAD &&
      Math.abs(axes[2] || 0) < PAD_STICK_DEAD &&
      Math.abs(axes[3] || 0) < PAD_STICK_DEAD
    )
      s.sticksBlocked = false;
    const gain = active && !s.sticksBlocked ? this.controls.sensitivity : 0;
    s.throttle =
      s.values.throttle ||
      this._triggerValue(g, s, this.controls.pad.throttle, [2, 4]);
    s.brake =
      s.values.brake ||
      this._triggerValue(g, s, this.controls.pad.brake, [3, 5]);
    s.steer =
      s.values.left - s.values.right ||
      -clamp(stickDead(axes[0] || 0) * gain, -1, 1);
    s.lookX = clamp(stickDead(axes[2] || 0) * gain, -1, 1);
    s.lookY = clamp(stickDead(axes[3] || 0) * gain, -1, 1);
    s.handbrake = s.keys.has("Space");
    s.boost = s.keys.has("ShiftLeft");
    s.shiftUp = s.edge.has("KeyE");
    s.shiftDown = s.edge.has("KeyQ");
    // These are deliberately physical in lobby/menus, mapped during driving.
    s.confirm = active && s.rawEdge.has(0);
    s.back = active && s.rawEdge.has(1);
    s.submit = active && s.rawEdge.has(2);
    s.start = active && s.rawEdge.has(9);
    s.vote =
      active &&
      (this.menuMode
        ? s.rawEdge.has(3)
        : s.edge.has("KeyF") || s.edge.has("KeyV"));
    s.up = active && dpadUp;
    s.down = active && dpadDown;
    s.left = active && dpadLeft;
    s.right = active && dpadRight;
    return s;
  }

  // Split-screen drivers reserve their pad so the keyboard player keeps the
  // driving codes to themselves.
  claimPad(index, slot) {
    this.padClaims.set(index, slot);
  }

  releasePads() {
    this.padClaims.clear();
  }

  padTaken(index) {
    return this.padClaims.has(index);
  }

  setMenuMode(on) {
    if (on === this.menuMode) return;
    this.menuMode = on;
    this.releaseAll();
  }

  isDown(...codes) {
    return codes.some((c) => this.down.has(c) || this.padDown.has(c));
  }

  pressed(code) {
    return this.edge.has(code) || this.padEdge.has(code);
  }

  get throttle() {
    if (this.down.has("KeyW") || this.down.has("ArrowUp")) return 1;
    return this.padThrottle;
  }
  get brake() {
    if (this.down.has("KeyS") || this.down.has("ArrowDown")) return 1;
    return this.padBrake;
  }
  get steer() {
    let s = 0;
    if (this.down.has("KeyA") || this.down.has("ArrowLeft")) s += 1;
    if (this.down.has("KeyD") || this.down.has("ArrowRight")) s -= 1;
    if (s !== 0) return s;
    return this.padSteer;
  }
  get handbrake() {
    return this.isDown("Space");
  }
  get boost() {
    return this.isDown("ShiftLeft", "ShiftRight");
  }
  get shiftUp() {
    return this.pressed("KeyE");
  }
  get shiftDown() {
    return this.pressed("KeyQ");
  }

  consumeShift() {
    const pulse =
      this._shiftQueue |
      (this.edge.has("KeyE") ? 1 : 0) |
      (this.edge.has("KeyQ") ? 2 : 0) |
      (this.padEdge.has("KeyE") ? 1 : 0) |
      (this.padEdge.has("KeyQ") ? 2 : 0);
    this._shiftQueue = 0;
    return { up: !!(pulse & 1), down: !!(pulse & 2) };
  }

  rumble(strong = 0.5, weak = 0.3, ms = 180) {
    const g = this.pad;
    const act =
      g && (g.vibrationActuator || (g.hapticActuators && g.hapticActuators[0]));
    if (!act) return;
    try {
      if (act.playEffect)
        act.playEffect("dual-rumble", {
          duration: ms,
          strongMagnitude: strong,
          weakMagnitude: weak,
        });
      else if (act.pulse) act.pulse(clamp(strong, 0, 1), ms);
    } catch (e) {
      /* haptics are best-effort */
    }
  }

  // Rumble one specific pad by its own index: in split screen each driver feels
  // their own crash, not the one happening in the next cell.
  rumblePad(index, strong = 0.5, weak = 0.3, ms = 180) {
    const g = this.pads.find((p) => p.index === index);
    const act =
      g && (g.vibrationActuator || (g.hapticActuators && g.hapticActuators[0]));
    if (!act) return;
    try {
      if (act.playEffect)
        act.playEffect("dual-rumble", {
          duration: ms,
          strongMagnitude: clamp(strong, 0, 1),
          weakMagnitude: clamp(weak, 0, 1),
        });
      else if (act.pulse) act.pulse(clamp(strong, 0, 1), ms);
    } catch (e) {
      /* haptics are best-effort */
    }
  }

  consumeMouse() {
    const dx = this.mouseDX,
      dy = this.mouseDY;
    this.mouseDX = 0;
    this.mouseDY = 0;
    return { dx, dy };
  }

  endFrame() {
    this.edge.clear();
    this.padEdge.clear();
    this.padConfirm = this.padBack = false;
    for (const s of this.padSlots) {
      s.edge.clear();
      s.rawEdge.clear();
      for (const field of SLOT_EDGES) s[field] = false;
    }
  }
}
