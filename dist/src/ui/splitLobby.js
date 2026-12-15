// Module responsibility: split-screen lobby presentation and controls.
import { CAR_BY_ID, PAINTS } from "../data.js";

const $ = (id) => document.getElementById(id);
const MAX_DRIVERS = 4;
const HEXES = PAINTS.map((p) => p.hex);

// 3D join-by-press lobby. Drivers join with A / ✕ on a pad or ENTER on the
// keyboard, their car spawns in the world so they can drive and customise it
// live, and X (pad) / ENTER (keys) toggles READY. Once every driver is ready
// the whole session drops into the city; races are picked by driving to them.
export class SplitLobby {
  constructor(game) {
    this.game = game;
    this.screen = $("multiScreen");
    this.grid = $("lobbySlots");
    this.hint = $("multiPads");
    this.startBtn = $("lobbyStart");
    this.parkourOpenBtn = $("splitParkourOpen");
    this.parkourScreen = $("splitParkour");
    this.roster = [];
    this.open_ = false;
    this.parkourOpen_ = false;
    this._sig = "";
    this._notice = "";
    this._wire();
  }

  _wire() {
    this.startBtn?.addEventListener("click", () => this.enterCity());
    this.parkourOpenBtn?.addEventListener("click", () => this.openParkour());
    this.parkourScreen?.addEventListener("click", (e) => {
      const course = e.target.closest("[data-parkour-course]");
      if (course) {
        this.startParkour(course.dataset.parkourCourse);
        return;
      }
      if (e.target.closest('[data-close="splitParkour"]')) this.closeParkour();
    });
    this.grid?.addEventListener("click", (e) => {
      const kick = e.target.closest("[data-kick]");
      if (kick) {
        this.game.audio.ui();
        this.leave(Number(kick.dataset.kick));
        return;
      }
      const paint = e.target.closest("[data-paint]");
      if (paint) {
        this.setPaint(Number(paint.dataset.paint), paint.dataset.paintHex);
        return;
      }
      const car = e.target.closest("[data-car]");
      if (car) {
        this.cycleCar(Number(car.dataset.car), 1);
        return;
      }
      const ready = e.target.closest("[data-ready]");
      if (ready) {
        this.toggleReady(Number(ready.dataset.ready));
        return;
      }
      if (e.target.closest("[data-join]")) this.join("keyboard", null);
    });
  }

  open(initial) {
    const list = (Array.isArray(initial) ? initial : []).slice(0, MAX_DRIVERS);
    this.roster = list.map((r, i) => ({
      device: r.device,
      padIndex: r.padIndex ?? null,
      name: `P${i + 1}`,
      carId: CAR_BY_ID[r.carId] ? r.carId : this._defaultCar(i),
      paint: r.paint || this._defaultPaint(i),
      ready: false,
    }));
    this.open_ = true;
    this._sig = "";
    this._notice = "";
    this.closeParkour();
    this.screen?.classList.remove("hidden");
    const multi = this.game.multi;
    // Coming back from the city the cars are still out there — rebuild
    // them from the roster so each driver keeps the body and paint they chose.
    if (multi && multi.players.length) multi.stop();
    for (const entry of this.roster) multi?.addDriver(this._driverArgs(entry));
    this.render();
  }

  close() {
    this.open_ = false;
    this.closeParkour();
    this.screen?.classList.add("hidden");
  }

  openParkour() {
    if (!this.open_) return false;
    this.parkourOpen_ = true;
    this.parkourScreen?.classList.remove("hidden");
    this.updateParkourCourses();
    this.game.audio.ui();
    return true;
  }

  closeParkour() {
    this.parkourOpen_ = false;
    this.parkourScreen?.classList.add("hidden");
  }

  handleEscape() {
    if (!this.open_ || !this.parkourOpen_) return false;
    this.closeParkour();
    return true;
  }

  updateParkourCourses() {
    const buttons =
      this.parkourScreen?.querySelectorAll("[data-parkour-course]") || [];
    for (const button of buttons) button.disabled = this.roster.length < 2;
  }

  startParkour(courseId) {
    const multi = this.game.multi;
    if (!this.open_ || this.roster.length < 2 || !multi?.players.length) {
      this._notice = "SEQUENTIAL PARKOUR NEEDS AT LEAST 2 DRIVERS";
      this.render();
      return false;
    }
    this.closeParkour();
    const started = this.game.startSplitParkour(courseId);
    if (!started) {
      this._notice = "PARKOUR COULD NOT START — CHECK THE LOCAL SESSION";
      this.render();
    }
    return !!started;
  }

  // ── drivers ───────────────────────────────────────────────
  _ownedIds() {
    const save = this.game.save;
    const ids = Object.keys(save.owned || {}).filter((id) => CAR_BY_ID[id]);
    return ids.length ? ids : ["sp320"];
  }

  _defaultCar(i) {
    const save = this.game.save;
    if (i === 0 && CAR_BY_ID[save.active]) return save.active;
    return this._ownedIds()[i % this._ownedIds().length];
  }

  _defaultPaint(i) {
    const save = this.game.save;
    const id = this._defaultCar(i);
    if (i === 0) return save.owned[id]?.cosmetics?.paint || CAR_BY_ID[id].color;
    return HEXES[(i * 3 + 4) % HEXES.length];
  }

  _driverArgs(entry) {
    return {
      carId: entry.carId,
      paint: entry.paint,
      device: entry.device,
      padIndex: entry.padIndex,
      name: entry.name,
    };
  }

  join(device, padIndex) {
    if (!this.open_ || this.roster.length >= MAX_DRIVERS) return false;
    if (
      device === "keyboard" &&
      this.roster.some((r) => r.device === "keyboard")
    )
      return false;
    if (padIndex != null && this.roster.some((r) => r.padIndex === padIndex))
      return false;
    const i = this.roster.length;
    const entry = {
      device,
      padIndex: padIndex ?? null,
      name: `P${i + 1}`,
      carId: this._defaultCar(i),
      paint: this._defaultPaint(i),
      ready: false,
    };
    this.roster.push(entry);
    // Spawn them in the game immediately — the lobby is the world.
    this.game.multi.addDriver(this._driverArgs(entry));
    this.game.audio.ui();
    this.render();
    return true;
  }

  leave(index) {
    if (!this.open_) return false;
    const i = Number(index) - 1;
    if (i < 1 || i >= this.roster.length) return false;
    this.roster.splice(i, 1);
    this.game.multi.removeDriver(i);
    this.roster.forEach((r, k) => {
      r.name = `P${k + 1}`;
    });
    this.render();
    return true;
  }

  setCar(i, carId) {
    const entry = this.roster[i];
    if (!entry || !CAR_BY_ID[carId] || entry.carId === carId) return;
    entry.carId = carId;
    this.game.multi.setCar(i, carId);
    this.game.audio.ui();
    this.render();
  }

  cycleCar(i, dir) {
    const entry = this.roster[i];
    const owned = this._ownedIds();
    if (!entry || owned.length < 2) return;
    this.setCar(
      i,
      owned[(owned.indexOf(entry.carId) + dir + owned.length) % owned.length],
    );
  }

  setPaint(i, hex) {
    const entry = this.roster[i];
    if (!entry || !HEXES.includes(hex) || entry.paint === hex) return;
    entry.paint = hex;
    this.game.multi.setPaint(i, hex);
    this.game.audio.ui();
    this.render();
  }

  cyclePaint(i, dir) {
    const entry = this.roster[i];
    if (!entry) return;
    const idx = Math.max(0, HEXES.indexOf(entry.paint));
    this.setPaint(i, HEXES[(idx + dir + HEXES.length) % HEXES.length]);
  }

  // ── ready ─────────────────────────────────────────────────
  toggleReady(i) {
    const entry = this.roster[i];
    if (!entry) return false;
    entry.ready = !entry.ready;
    this.game.audio.ui();
    this.render();
    if (this.allReady()) this.enterCity();
    return true;
  }

  allReady() {
    return this.roster.length >= 2 && this.roster.every((r) => r.ready);
  }

  // Every driver is ready: hand the same cars over to the live city session.
  enterCity() {
    if (this.roster.length < 2) {
      this._notice = "NEED 2 DRIVERS — PRESS A / ✕ ON A PAD OR ENTER";
      this.render();
      return;
    }
    if (!this.allReady()) {
      const pending = this.roster.filter((r) => !r.ready).map((r) => r.name);
      this._notice = `WAITING FOR ${pending.join(", ")} TO GET READY`;
      this.render();
      return;
    }
    this.game.enterSplitCity();
  }

  // ── panel ─────────────────────────────────────────────────
  render() {
    if (!this.grid) return;
    const rows = [];
    for (let i = 0; i < MAX_DRIVERS; i++) {
      const r = this.roster[i];
      if (!r) {
        rows.push(`
          <div class="lobby-slot empty" data-join="${i + 1}">
            <span class="ls-name">P${i + 1}</span>
            <span class="ls-wait">PRESS <b>A</b> / <b>✕</b> ON A PAD<small>or <b>ENTER</b> FOR THE KEYBOARD · CLICK THIS SLOT TOO</small></span>
          </div>`);
        continue;
      }
      const def = CAR_BY_ID[r.carId] || CAR_BY_ID.sp320;
      const swatches = HEXES.map(
        (hex) => `
        <button class="ls-swatch${hex === r.paint ? " active" : ""}" style="background:${hex}"
          data-paint="${i}" data-paint-hex="${hex}" title="Paint"></button>`,
      ).join("");
      rows.push(`
        <div class="lobby-slot filled ${r.ready ? "ready" : ""}" data-slot="${i}">
          <div class="ls-head">
            <span class="ls-dot"></span>
            <span class="ls-name">${r.name}</span>
            <span class="ls-device">${r.device === "keyboard" ? "KEYBOARD" : this._padLabel(r.padIndex)}</span>
            ${i > 0 ? `<button class="ls-kick" data-kick="${i + 1}" title="Remove driver">×</button>` : ""}
          </div>
          <div class="ls-car" data-car="${i}">${def.brand} ${def.name} · <small>CHANGE</small></div>
          <div class="ls-swatches">${swatches}</div>
          <button class="ls-ready${r.ready ? " on" : ""}" data-ready="${i}">
            ${r.ready ? "READY · WAITING FOR THE FIELD" : "READY UP"}
          </button>
          <div class="ls-keys">${this._keyHint(r)}</div>
        </div>`);
    }
    this.grid.innerHTML = rows.join("");
    if (this.startBtn) {
      const n = this.roster.length;
      const pending = this.roster.filter((r) => !r.ready).map((r) => r.name);
      this.startBtn.disabled = !this.allReady();
      this.startBtn.textContent =
        n < 2
          ? "WAITING FOR DRIVERS"
          : this.allReady()
            ? "ENTER THE CITY ›"
            : `WAITING FOR ${pending.join(", ")}`;
    }
    this.renderHint();
    this.updateParkourCourses();
  }

  _keyHint(r) {
    if (r.device === "keyboard") {
      return "<kbd>Q</kbd><kbd>E</kbd> CAR · <kbd>Z</kbd><kbd>X</kbd> PAINT · <kbd>ENTER</kbd> READY";
    }
    const label = this._padLabel(r.padIndex);
    if (label === "NO PAD") return "PAD LOST — CLICK TO CUSTOMISE";
    return `${label} · <kbd>D-PAD</kbd> CAR/PAINT · <kbd>X</kbd> READY`;
  }

  _padLabel(padIndex) {
    const pad = this.game.input.padSlots.find((s) => s.index === padIndex);
    const id = String(pad ? pad.name : "").toLowerCase();
    if (!pad) return "NO PAD";
    if (id.includes("xbox") || id.includes("045e")) return "XBOX PAD";
    if (
      id.includes("dualsense") ||
      id.includes("playstation") ||
      id.includes("wireless controller")
    )
      return "DUALSENSE";
    return "CONTROLLER";
  }

  renderHint() {
    if (!this.hint) return;
    const n = this.game.input.pads.length;
    const joined = this.roster.length;
    const ready = this.roster.filter((r) => r.ready).length;
    if (this._notice) {
      this.hint.textContent = this._notice;
      this.hint.style.color = "var(--amber)";
      return;
    }
    this.hint.textContent =
      joined < 2
        ? `${n} CONTROLLER${n === 1 ? "" : "S"} CONNECTED · ${joined} / ${MAX_DRIVERS} DRIVERS IN THE LOBBY`
        : `${joined} DRIVERS · ${ready} / ${joined} READY · EVERYONE IN, THEN THE CITY IS YOURS`;
    this.hint.style.color = this.allReady() ? "var(--green)" : "var(--cyan)";
  }

  // ── per-frame input ───────────────────────────────────────
  update() {
    if (!this.open_ || this.parkourOpen_) return;
    const input = this.game.input;
    if (input.pressed("KeyP") || input.padSlots.some((s) => s.start)) {
      this.openParkour();
      return;
    }
    const free = this.roster.length < MAX_DRIVERS;
    const kbIndex = this.roster.findIndex((r) => r.device === "keyboard");
    const enter = input.pressed("Enter") || input.pressed("NumpadEnter");

    if (enter) {
      if (free && kbIndex < 0) this.join("keyboard", null);
      else if (kbIndex >= 0) this.toggleReady(kbIndex);
    }
    if (kbIndex >= 0) {
      const car =
        (input.pressed("KeyQ") ? -1 : 0) + (input.pressed("KeyE") ? 1 : 0);
      const col =
        (input.pressed("KeyZ") ? -1 : 0) + (input.pressed("KeyX") ? 1 : 0);
      if (car) this.cycleCar(kbIndex, car);
      if (col) this.cyclePaint(kbIndex, col);
    }

    for (const s of input.padSlots) {
      const i = this.roster.findIndex((r) => r.padIndex === s.index);
      if (i < 0) {
        if (free && s.confirm) this.join("pad", s.index);
        continue;
      }
      if (s.submit) this.toggleReady(i);
      const car = (s.up ? 1 : 0) - (s.down ? 1 : 0);
      const col = (s.right ? 1 : 0) - (s.left ? 1 : 0);
      if (car) this.cycleCar(i, car);
      if (col) this.cyclePaint(i, col);
    }

    const sig =
      this.roster
        .map((r) => `${r.device}${r.padIndex}|${r.carId}|${r.paint}|${r.ready}`)
        .join(";") + `|${input.pads.length}`;
    if (sig !== this._sig) {
      this._sig = sig;
      this._notice = "";
      this.render();
    }
  }
}
