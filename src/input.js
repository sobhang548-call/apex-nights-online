const BLOCK_DEFAULT = new Set([
  'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab',
]);

// Standard-layout gamepad (Xbox Series X|S, PS5 DualSense, most XInput pads).
// Button indices follow the W3C "standard" mapping Chrome exposes.
const PAD_BUTTONS = [
  [0, 'Space'],        // A / ✕  handbrake
  [1, 'KeyC'],         // B / ○  camera
  [2, 'ShiftLeft'],    // X / □  nitrous
  [3, 'KeyF'],         // Y / △  interact
  [4, 'KeyQ'],         // LB     gear down
  [5, 'KeyE'],         // RB     gear up
  [8, 'KeyR'],         // View   reset car
  [9, 'Escape'],       // Menu   pause
  [12, 'KeyM'],        // D-up   map
  [13, 'KeyC'],        // D-down camera cycle
  [14, 'Digit3'],      // D-left camera left
  [15, 'Digit4'],      // D-right camera right
];
const PAD_TRIGGER = 0.28;
const PAD_STICK_DEAD = 0.16;
const PAD_DIGITAL_STEER = 0.55;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function stickDead(v) {
  const m = Math.abs(v);
  if (m < PAD_STICK_DEAD) return 0;
  return Math.sign(v) * (m - PAD_STICK_DEAD) / (1 - PAD_STICK_DEAD);
}

export class Input {
  constructor(canvas) {
    this.down = new Set();
    this.edge = new Set();
    this.padDown = new Set();
    this.padEdge = new Set();
    this.pad = null;
    this.padName = '';
    this.padSteer = 0;
    this.padThrottle = 0;
    this.padBrake = 0;
    this.padLookX = 0;
    this.padLookY = 0;
    this.padConnected = false;
    this.padConfirm = false;
    this.padBack = false;
    this.menuMode = false;
    this._padRaw = new Set();
    this.pads = [];
    this.padSlots = [];
    this.padClaims = new Map();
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
    window.addEventListener('keydown', (e) => {
      if (!this.down.has(e.code)) this.edge.add(e.code);
      this.down.add(e.code);
      if (BLOCK_DEFAULT.has(e.code)) e.preventDefault();
    }, { passive: false });

    window.addEventListener('keyup', (e) => {
      this.down.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.down.clear();
      this.padDown.clear();
      this.dragging = false;
    });

    window.addEventListener('gamepadconnected', (e) => {
      this.padName = e.gamepad && e.gamepad.id ? e.gamepad.id : 'gamepad';
    });

    const el = this.canvas;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.dragging = true;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
      el.setPointerCapture?.(e.pointerId);
    });
    window.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.mouseDX += e.clientX - this._lastX;
      this.mouseDY += e.clientY - this._lastY;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
    });
    const end = () => { this.dragging = false; };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  // Called once per frame before anything reads input.
  pollGamepad() {
    const list = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : null;
    const pads = [];
    if (list) {
      for (let i = 0; i < list.length; i++) {
        if (list[i] && list[i].connected) pads.push(list[i]);
      }
    }
    this.pads = pads;
    this.padSlots = pads.map((p) => this._readSlot(p));
    // Pads claimed by a split-screen driver are hidden from the keyboard
    // player, so a keyboard and a controller can be used at the same time.
    const g = pads.find((p) => !this.padClaims.has(p.index)) || null;
    if (g !== this.pad) {
      this.padDown.clear();
      this._padRaw.clear();
      if (g) this.padName = g.id || 'gamepad';
    }
    this.pad = g;
    this.padConnected = !!g;
    this.padConfirm = false;
    this.padBack = false;
    if (!g || !this.enabled) {
      this.padSteer = 0;
      this.padThrottle = 0;
      this.padBrake = 0;
      this.padLookX = 0;
      this.padLookY = 0;
      this.padDown.clear();
      this._padRaw.clear();
      return;
    }

    const btns = g.buttons || [];
    const axes = g.axes || [];
    const btn = (i) => btns[i] || { pressed: false, value: 0 };
    const edgeOf = (i) => {
      const b = btn(i);
      const on = !!(b.pressed || (b.value || 0) > 0.5);
      const was = this._padRaw.has(i);
      if (on) this._padRaw.add(i); else this._padRaw.delete(i);
      return on && !was;
    };

    this.padConfirm = edgeOf(0);
    this.padBack = edgeOf(1) || edgeOf(9);

    if (this.menuMode) {
      // Menus are driven by MenuNav; keep the driving codes out of the way.
      this.padSteer = 0;
      this.padThrottle = 0;
      this.padBrake = 0;
      this.padLookX = 0;
      this.padLookY = 0;
      this.padDown.clear();
      const dpad = [[12, 'ArrowUp'], [13, 'ArrowDown'], [14, 'ArrowLeft'], [15, 'ArrowRight']];
      for (const [i, code] of dpad) {
        const b = btn(i);
        if (b.pressed || (b.value || 0) > 0.5) {
          if (!this.padDown.has(code)) { this.padDown.add(code); this.padEdge.add(code); }
        } else {
          this.padDown.delete(code);
        }
      }
      return;
    }

    for (const [i, code] of PAD_BUTTONS) {
      const b = btn(i);
      const on = !!(b.pressed || (b.value || 0) > 0.5);
      if (on) {
        if (!this.padDown.has(code)) { this.padDown.add(code); this.padEdge.add(code); }
      } else {
        this.padDown.delete(code);
      }
    }

    const rt = btn(7).value || 0;
    const lt = btn(6).value || 0;
    this.padThrottle = rt > PAD_TRIGGER ? clamp((rt - PAD_TRIGGER) / (1 - PAD_TRIGGER), 0, 1) : 0;
    this.padBrake = lt > PAD_TRIGGER ? clamp((lt - PAD_TRIGGER) / (1 - PAD_TRIGGER), 0, 1) : 0;

    let steer = stickDead(axes[0] || 0);
    if (Math.abs(steer) < 0.08) steer = 0;
    this.padSteer = -steer;
    if (steer < -PAD_DIGITAL_STEER) this.padDown.add('KeyA');
    else this.padDown.delete('KeyA');
    if (steer > PAD_DIGITAL_STEER) this.padDown.add('KeyD');
    else this.padDown.delete('KeyD');

    this.padLookX = stickDead(axes[2] || 0);
    this.padLookY = stickDead(axes[3] || 0);
    if (this.padLookX || this.padLookY) {
      this.mouseDX += this.padLookX * 8;
      this.mouseDY += this.padLookY * 8;
    }
  }

  // Per-pad state used by split-screen players (index 0 is also player 1).
  _readSlot(g) {
    let s = this._slotCache.get(g.index);
    if (!s) {
      s = { index: g.index, name: g.id || 'gamepad', prev: new Set() };
      this._slotCache.set(g.index, s);
    }
    const btn = (i) => g.buttons[i] || { pressed: false, value: 0 };
    const on = (i) => {
      const b = btn(i);
      return !!(b.pressed || (b.value || 0) > 0.5);
    };
    const rt = btn(7).value || 0;
    const lt = btn(6).value || 0;
    const axes = g.axes || [];
    s.name = g.id || 'gamepad';
    s.throttle = rt > PAD_TRIGGER ? clamp((rt - PAD_TRIGGER) / (1 - PAD_TRIGGER), 0, 1) : 0;
    s.brake = lt > PAD_TRIGGER ? clamp((lt - PAD_TRIGGER) / (1 - PAD_TRIGGER), 0, 1) : 0;
    s.steer = -stickDead(axes[0] || 0);
    s.handbrake = on(0);
    s.boost = on(2);
    const up = on(5);
    const dn = on(4);
    s.shiftUp = up && !s.prev.has(5);
    s.shiftDown = dn && !s.prev.has(4);
    // Lobby navigation: D-pad, face buttons and Start as edges.
    const held = [0, 1, 2, 3, 4, 5, 9, 10, 12, 13, 14, 15].filter((i) => on(i));
    s.confirm = held.includes(0) && !s.prev.has(0);
    s.back = held.includes(1) && !s.prev.has(1);
    // Xbox X / DualSense square: toggle READY in the lobby.
    s.submit = held.includes(2) && !s.prev.has(2);
    s.start = held.includes(9) && !s.prev.has(9);
    // Xbox Y / DualSense triangle: vote for the next race after a race.
    s.vote = held.includes(3) && !s.prev.has(3);
    s.up = held.includes(12) && !s.prev.has(12);
    s.down = held.includes(13) && !s.prev.has(13);
    s.left = held.includes(14) && !s.prev.has(14);
    s.right = held.includes(15) && !s.prev.has(15);
    s.prev.clear();
    for (const i of held) s.prev.add(i);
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
    this.padDown.clear();
    this.padEdge.clear();
  }

  isDown(...codes) {
    return codes.some((c) => this.down.has(c) || this.padDown.has(c));
  }

  pressed(code) {
    return this.edge.has(code) || this.padEdge.has(code);
  }

  get throttle() {
    if (this.isDown('KeyW', 'ArrowUp')) return Math.max(1, this.padThrottle);
    return this.padThrottle;
  }
  get brake() {
    if (this.isDown('KeyS', 'ArrowDown')) return Math.max(1, this.padBrake);
    return this.padBrake;
  }
  get steer() {
    let s = 0;
    if (this.isDown('KeyA', 'ArrowLeft')) s += 1;
    if (this.isDown('KeyD', 'ArrowRight')) s -= 1;
    if (s !== 0) return s;
    return this.padSteer;
  }
  get handbrake() {
    return this.isDown('Space');
  }
  get boost() {
    return this.isDown('ShiftLeft', 'ShiftRight');
  }
  get shiftUp() {
    return this.pressed('KeyE');
  }
  get shiftDown() {
    return this.pressed('KeyQ');
  }

  rumble(strong = 0.5, weak = 0.3, ms = 180) {
    const g = this.pad;
    const act = g && (g.vibrationActuator || (g.hapticActuators && g.hapticActuators[0]));
    if (!act) return;
    try {
      if (act.playEffect) act.playEffect('dual-rumble', { duration: ms, strongMagnitude: strong, weakMagnitude: weak });
      else if (act.pulse) act.pulse(clamp(strong, 0, 1), ms);
    } catch (e) { /* haptics are best-effort */ }
  }

  // Rumble one specific pad by its own index: in split screen each driver feels
  // their own crash, not the one happening in the next cell.
  rumblePad(index, strong = 0.5, weak = 0.3, ms = 180) {
    const g = this.pads.find((p) => p.index === index);
    const act = g && (g.vibrationActuator || (g.hapticActuators && g.hapticActuators[0]));
    if (!act) return;
    try {
      if (act.playEffect) act.playEffect('dual-rumble', { duration: ms, strongMagnitude: clamp(strong, 0, 1), weakMagnitude: clamp(weak, 0, 1) });
      else if (act.pulse) act.pulse(clamp(strong, 0, 1), ms);
    } catch (e) { /* haptics are best-effort */ }
  }

  consumeMouse() {
    const dx = this.mouseDX, dy = this.mouseDY;
    this.mouseDX = 0; this.mouseDY = 0;
    return { dx, dy };
  }

  endFrame() {
    this.edge.clear();
    this.padEdge.clear();
  }
}
