// Module responsibility: split-screen garage presentation and controls.
import {
  CAR_BY_ID,
  PAINTS,
  FINISHES,
  RIMS,
  SPOILERS,
  NEONS,
  GARAGE,
  ownedStyle,
} from "../data.js";
import { clamp, formatMoney } from "../util.js";
import { renderStats } from "./specs.js";

const hexEq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// The city garage in split screen: the single player customise page itself —
// topbar with the car and the wallet, the parts column, the car in the middle,
// the spec column on the right — laid out inside each driver's own cell, so
// every driver works at their own counter at the same time.
//
// It is drawn at the page's own size (BOX_W x BOX_H) and scaled into the cell,
// which is what keeps two-player and four-player cells looking like the same
// room. The middle column is left transparent: the cell is already rendering
// that driver's car, so the counter shows the live body turning instead of a
// second WebGL preview nobody asked for.
//
// Only STYLE and FLEET are on the tab strip. A tune is bought with career money
// in the single player garage, never handed out at a lobby counter, so the
// TUNE column does not exist here. The whole catalogue is listed so the page
// reads like the one above the workshop, but only what the career save already
// bought can be fitted — anything else is drawn with its price and LOCKED.
// Nothing is charged and no write ever touches the save.
const BOX_W = 1000;
const BOX_H = 560;
// A four-player cell is a quarter of the page, and at that size the 1000x560
// sheet scales down to type nobody can read. The same page drawn on a smaller
// sheet — tighter margins, fewer pixels of chrome — keeps the counter legible
// without changing what is on it.
const MINI_W = 720;
const MINI_H = 430;
const MINI_UNDER = 660;
const TABS = ["STYLE", "FLEET"];

const STRIP = { key: "tabs" };
const ROW_PAINT = {
  key: "paint",
  title: "PAINT",
  list: "paints",
  swatch: true,
  cat: PAINTS,
  idOf: (p) => p.hex,
  nameOf: (p) => p.name,
  worn: (p) => p.cos.paint,
  eq: (id, p) => hexEq(p.cos.paint, id),
};
const ROW_FINISH = {
  key: "finish",
  title: "FINISH",
  list: "finishes",
  cat: FINISHES,
  incl: true,
  idOf: (f) => f.id,
  nameOf: (f) => f.name,
  worn: (p) => p.cos.finish,
  eq: (id, p) => p.cos.finish === id,
};
const ROW_RIMS = {
  key: "rimStyle",
  title: "WHEELS",
  list: "rims",
  cat: RIMS,
  idOf: (r) => r.id,
  nameOf: (r) => r.name,
  worn: (p) => p.cos.rimStyle,
  eq: (id, p) => p.cos.rimStyle === id,
};
const ROW_WING = {
  key: "spoiler",
  title: "REAR WING",
  list: "spoilers",
  cat: SPOILERS,
  idOf: (s) => s.id,
  nameOf: (s) => s.name,
  worn: (p) => p.cos.spoiler,
  eq: (id, p) => p.cos.spoiler === id,
};
const ROW_NEON = {
  key: "neon",
  title: "UNDERGLOW",
  list: "neons",
  cat: NEONS,
  idOf: (n) => n.id,
  nameOf: (n) => n.name,
  worn: (p) => p.cos.neon,
  eq: (id, p) => p.cos.neon === id,
};
const STYLE_ROWS = [ROW_PAINT, ROW_FINISH, ROW_RIMS, ROW_WING, ROW_NEON];
const ACT_REPAIR = { key: "repair" };
const ACT_LEAVE = { key: "leave" };
// The cursor walks one flat list per tab: the strip, that tab's choices, then
// the two actions in the right-hand column. Pre-built for STYLE so a frame
// never allocates a list; the fleet list is built once per body.
const STYLE_ITEMS = [STRIP, ...STYLE_ROWS, ACT_REPAIR, ACT_LEAVE];
const ALL_FINISHES = FINISHES.map((f) => f.id);

export class SplitGarage {
  constructor(game) {
    this.game = game;
    this.open = new Map();
  }

  isOpen(i) {
    return this.open.has(i);
  }

  // Where a driver may use the counter: the big APEX GARAGE forecourt and every
  // smaller stop the city carries. The padding matches the single-player
  // prompts, so a driver stopping just short of the doors gets in either way.
  _bay(vehicle) {
    const w = this.game.world;
    let best = null;
    const d0 = Math.hypot(
      vehicle.pos.x - GARAGE.zone.x,
      vehicle.pos.z - GARAGE.zone.z,
    );
    if (d0 < GARAGE.zone.r + 5) best = { name: "APEX GARAGE", d: d0 };
    for (const g of (w && w.garageStops) || []) {
      const d = Math.hypot(vehicle.pos.x - g.x, vehicle.pos.z - g.z);
      if (d < g.radius + 5 && (!best || d < best.d))
        best = { name: g.name || "GARAGE BAY", d };
    }
    return best;
  }

  openFor(p) {
    if (this.open.has(p.slot)) return true;
    const multi = this.game.multi;
    const cell = multi && multi.cells[p.slot];
    if (!cell || !cell.cell) return false;
    const el = document.createElement("div");
    el.className = "sg-panel";
    cell.cell.appendChild(el);
    cell.cell.classList.add("garage");
    const e = {
      p,
      el,
      cell: cell.cell,
      slot: p.slot,
      tab: 0,
      row: 1,
      notice: "",
      life: 0,
      shown: null,
      carId: p.carId,
      owned: this._wardrobe(p.carId),
      rows: this._fleetItems(),
      items: STYLE_ITEMS,
    };
    this.open.set(p.slot, e);
    p.garage = true;
    this._orbit(e);
    this.game.audio.ui();
    this._render(e);
    return true;
  }

  // A fitting note is a receipt, not a headline: it holds for a beat and then
  // leaves the page back, because the counter repaints the whole sheet and a
  // note nobody clears would freeze the look of the last thing touched.
  _say(e, text) {
    e.notice = text;
    e.life = 3.4;
  }

  close(i) {
    const e = this.open.get(i);
    if (!e) return false;
    e.el.remove();
    e.cell.classList.remove("garage");
    this.open.delete(i);
    const p = this.game.multi && this.game.multi.players[i];
    if (p && p.slot === i) {
      p.garage = false;
      this._unorbit(p);
    }
    return true;
  }

  closeAll() {
    for (const i of [...this.open.keys()]) this.close(i);
  }

  // The counter parks the car (localMulti hands that driver zero controls), so
  // the view is turned into a slow orbit around it — the same read a driver gets
  // from the single player preview, except this one is the real body in the real
  // city light.
  _orbit(e) {
    const v = e.p.vehicle;
    e.p.cam.orbitAround(0, v.pos, 9.4, 2.3, 0.2);
  }

  _unorbit(p) {
    p.cam.setMode("chase");
    p.cam.snap(p.vehicle);
    if (p.slot === 0) this.game.cameraMode = "chase";
  }

  // ── what may be offered ───────────────────────────────────
  _wardrobe(carId) {
    const owned = ownedStyle(this.game.save, carId);
    return { ...owned, finishes: ALL_FINISHES };
  }

  // The cars this account actually bought. A driver who arrived in the lobby in
  // a car the save does not own still sees their own body named on the row, but
  // picking moves them onto the career fleet and they cannot go back.
  _fleet() {
    const owned = (this.game.save && this.game.save.owned) || {};
    const ids = [];
    for (const id of Object.keys(owned)) {
      if (CAR_BY_ID[id]) ids.push(id);
    }
    return ids.length ? ids : ["sp320"];
  }

  // One cursor entry per body in the fleet, so the FLEET tab is a pick list
  // exactly like the one in single player.
  _fleetItems() {
    return this._fleet().map((id) => ({
      key: "car",
      carId: id,
      def: CAR_BY_ID[id],
    }));
  }

  _items(e) {
    return e.tab === 0
      ? STYLE_ITEMS
      : [STRIP, ...e.rows, ACT_REPAIR, ACT_LEAVE];
  }

  _list(e, row) {
    return e.owned[row.list];
  }

  _worn(p, row) {
    return row.key === "car" ? p.carId : p.cos[row.key];
  }

  // ── per frame ─────────────────────────────────────────────
  // Returns the line for the shared prompt bar, or '' when there is nothing to
  // say. Any open panel holds the bar, because a driver at the counter should
  // not be reading race gantry text over their own parts list.
  update(dt, players) {
    const g = this.game;
    const multi = g.multi;
    if (!multi) return "";
    // A ballot or a green flag ends the shopping: nobody customises while the
    // field is loading onto a grid.
    const rm = g.raceManager;
    if (g.voteOpen || (rm && rm.split && rm.active)) this.closeAll();

    if (this.open.size) {
      for (const [i, e] of this.open) {
        if (multi.players[i] !== e.p) {
          this.open.delete(i);
          e.el.remove();
          e.cell.classList.remove("garage");
          continue;
        }
        this._controls(i, e.p);
        if (e.notice && (e.life -= dt) <= 0) e.notice = "";
      }
      for (const [i, e] of this.open) this._render(e, i);
      return "";
    }

    let prompt = "";
    for (const p of players) {
      const v = p.vehicle;
      if (Math.abs(v.speedKmh) > 22) continue;
      const bay = this._bay(v);
      if (!bay) continue;
      const key = p.device === "keyboard" ? "F" : "Y";
      prompt = `${p.name} · ${bay.name} · ${key}`;
      const slot = multi.padSlotFor(p.slot);
      const press =
        p.slot === 0
          ? g.input.pressed("KeyF") ||
            g.input.pressed("Enter") ||
            !!(slot && slot.vote)
          : !!(slot && slot.vote);
      if (press) this.openFor(p);
      break;
    }
    return prompt;
  }

  _controls(i, p) {
    const g = this.game;
    const e = this.open.get(i);
    let up = 0;
    let down = 0;
    let act = false;
    if (p.device === "keyboard") {
      up =
        (g.input.pressed("KeyZ") ? -1 : 0) + (g.input.pressed("KeyX") ? 1 : 0);
      down =
        (g.input.pressed("KeyQ") ? -1 : 0) + (g.input.pressed("KeyE") ? 1 : 0);
      act = g.input.pressed("KeyF") || g.input.pressed("Enter");
    } else {
      const slot = g.multi.padSlotFor(i);
      if (slot) {
        up = (slot.up ? -1 : 0) + (slot.down ? 1 : 0);
        down = (slot.left ? -1 : 0) + (slot.right ? 1 : 0);
        act = !!(slot.submit || slot.vote);
      }
    }

    const items = this._items(e);
    if (up) e.row = clamp(e.row + up, 0, items.length - 1);
    if (down) {
      this._edit(i, e, items[e.row], down);
      return;
    }
    if (act) this._edit(i, e, items[e.row], 1);
  }

  // One entry point for both change and confirm: the tab strip flips tabs, a
  // part row cycles its own value, a fleet row moves onto that body, and the
  // two action rows do their job.
  _edit(i, e, item, dir) {
    if (item === STRIP) {
      this._setTab(e, e.tab + dir);
      return;
    }
    if (item === ACT_LEAVE) {
      this.close(i);
      return;
    }
    if (item === ACT_REPAIR) {
      this._repair(i);
      return;
    }
    if (item.key === "car") {
      this._changeCar(i, item.carId);
      return;
    }
    this._cycle(i, item, dir);
  }

  _setTab(e, next) {
    const tab = (next + TABS.length) % TABS.length;
    if (tab === e.tab) return;
    e.tab = tab;
    e.row = clamp(e.row, 1, this._items(e).length - 1);
    this.game.audio.ui();
  }

  _cycle(i, row, dir) {
    const g = this.game;
    const p = g.multi.players[i];
    const e = this.open.get(i);
    if (e.carId !== p.carId) {
      e.carId = p.carId;
      e.owned = this._wardrobe(p.carId);
    }
    // Cycling walks the bought items only; a priced chip is scenery.
    const list = this._list(e, row);
    if (list.length < 2) {
      this._say(e, `${row.title} · ONLY ONE OWNED`);
      g.audio.deny();
      return;
    }
    const at = Math.max(0, list.indexOf(this._worn(p, row)));
    const val = list[(at + dir + list.length) % list.length];
    if (g.multi.setStyle(i, { [row.key]: val })) {
      this._say(
        e,
        `${row.nameOf(row.cat.find((x) => row.idOf(x) === val)) || val} FITTED`,
      );
      g.audio.buy();
    }
  }

  // setCar() rebuilds the body where it stands, so the panel follows the new
  // car's wardrobe straight away and the orbit re-centres on the new chassis.
  _changeCar(i, id) {
    const g = this.game;
    const multi = g.multi;
    const p = multi.players[i];
    const e = this.open.get(i);
    if (!p || p.carId === id) return;
    multi.setCar(i, id);
    if (p.carId !== id) return;
    if (e) {
      e.carId = id;
      e.owned = this._wardrobe(id);
      e.row = 1;
      this._say(
        e,
        `NOW DRIVING · ${CAR_BY_ID[id].brand} ${CAR_BY_ID[id].name}`,
      );
      this._orbit(e);
    }
    g.audio.buy();
  }

  _repair(i) {
    const g = this.game;
    const p = g.multi.players[i];
    const e = this.open.get(i);
    if (g.multi.repair(i)) {
      this._say(e, "REPAIRED \u00b7 FREE");
      g.audio.buy();
    } else {
      this._say(e, "ALREADY SOUND");
      g.audio.ui();
    }
  }

  // ── panel ─────────────────────────────────────────────────
  // The markup only changes when the tab, the cursor, the notice, the worn
  // parts, the condition, the wallet or the cell size change, so those few
  // values are compared in place every frame. A repaint rebuilds the whole page,
  // which is why it is gated this hard: nothing here should touch the DOM while
  // a driver is simply looking at the counter.
  _render(e, i) {
    const g = this.game;
    const p = e.p;
    const cos = p.cos;
    const damage = Math.round(clamp(100 - (p.vehicle.damage || 0), 0, 100));
    const cw = Math.round(e.cell.clientWidth / 8);
    const ch = Math.round(e.cell.clientHeight / 8);
    const money = Math.round(g.save.money || 0);
    if (
      e.shown &&
      e.shown.tab === e.tab &&
      e.shown.row === e.row &&
      e.shown.damage === damage &&
      e.shown.notice === e.notice &&
      e.shown.car === p.carId &&
      e.shown.money === money &&
      e.shown.cw === cw &&
      e.shown.ch === ch &&
      e.shown.paint === cos.paint &&
      e.shown.rim === cos.rimStyle &&
      e.shown.wing === cos.spoiler &&
      e.shown.glow === cos.neon &&
      e.shown.finish === cos.finish
    )
      return;
    e.shown = {
      tab: e.tab,
      row: e.row,
      damage,
      notice: e.notice,
      car: p.carId,
      money,
      cw,
      ch,
      paint: cos.paint,
      rim: cos.rimStyle,
      wing: cos.spoiler,
      glow: cos.neon,
      finish: cos.finish,
    };
    if (e.carId !== p.carId) {
      e.carId = p.carId;
      e.owned = this._wardrobe(p.carId);
    }
    const items = this._items(e);
    const def = CAR_BY_ID[p.carId] || CAR_BY_ID.sp320;
    const st = (g.save.owned && g.save.owned[p.carId]) || {};
    const mini = e.cell.clientWidth < MINI_UNDER;
    const scale = Math.min(
      e.cell.clientWidth / (mini ? MINI_W : BOX_W),
      e.cell.clientHeight / (mini ? MINI_H : BOX_H),
    );
    const at = (item) => items.indexOf(item) === e.row;

    const body =
      e.tab === 0
        ? STYLE_ROWS.map((row) => this._secHTML(e, p, row, at(row))).join("")
        : this._fleetHTML(e, p, items);

    e.el.innerHTML =
      `<div class="sg-shop${mini ? " sg-mini" : ""}"` +
      ` style="transform:scale(${scale.toFixed(4)})">` +
      `<div class="shop-topbar">` +
      `<div class="shop-title"><span class="kicker">APEX GARAGE</span><h2>${def.brand} ${def.name}</h2></div>` +
      `<div class="shop-money"><span class="cur">$</span><span>${formatMoney(money)}</span></div>` +
      `<button class="close-btn${at(ACT_LEAVE) ? " sg-on" : ""}">\u00d7</button>` +
      `</div>` +
      `<div class="shop-body">` +
      `<div class="shop-left">` +
      `<div class="tabbar${at(STRIP) ? " sg-on" : ""}">` +
      TABS.map(
        (t, k) =>
          `<span class="tab${k === e.tab ? " active" : ""}">${t}</span>`,
      ).join("") +
      `</div>` +
      `<div class="shop-panel">${body}</div>` +
      `</div>` +
      `<div class="shop-preview">` +
      `<div class="preview-oem">${def.cls} · ${def.drive}</div>` +
      `<div class="preview-hint">LIVE · ${p.name}</div>` +
      `</div>` +
      `<div class="shop-right">` +
      `<div class="spec-head">PERFORMANCE</div>` +
      `<div class="stats"></div>` +
      `<div class="spec-head sg-mt">TOTAL INVESTED</div>` +
      `<div class="invested">$${formatMoney(st.invested || 0)}</div>` +
      `<div class="spec-head sg-mt">VEHICLE CONDITION</div>` +
      `<div class="garage-damage"><div class="damage-track">` +
      `<div class="sg-health${damage < 35 ? " bad" : ""}" style="width:${damage}%"></div></div>` +
      `<span>${damage}%</span></div>` +
      `<button class="btn btn-ghost btn-sm${at(ACT_REPAIR) ? " sg-on" : ""}">REPAIR \u00b7 FREE</button>` +
      `<div class="garage-actions">` +
      `<button class="btn btn-primary btn-sm${at(ACT_LEAVE) ? " sg-on" : ""}">DRIVE OUT</button>` +
      `<div class="hintline">STYLE &amp; FLEET ONLY \u00b7 FIT WHAT CAREER MODE BOUGHT</div>` +
      `</div>` +
      `</div>` +
      `</div>` +
      `<div class="sg-foot">${
        p.device === "keyboard"
          ? "<kbd>Z</kbd><kbd>X</kbd> MOVE \u00b7 <kbd>Q</kbd><kbd>E</kbd> CHANGE \u00b7 <kbd>F</kbd> FIT"
          : "<kbd>UP/DOWN</kbd> MOVE \u00b7 <kbd>L/R</kbd> CHANGE \u00b7 <kbd>X</kbd> FIT"
      }</div>` +
      (e.notice ? `<div class="sg-notice">${e.notice}</div>` : "") +
      `</div>`;
    renderStats(e.el.querySelector(".stats"), def, st.upgrades);
    const focus = e.el.querySelector(".sg-on");
    if (focus) focus.scrollIntoView({ block: "nearest" });
  }

  // One catalogue section: the title names what is worn, the chips show the
  // whole catalogue, and only bought chips light up as OWNED or EQUIPPED.
  // Anything else carries the price it would have cost, the way the single
  // player page lists it, so a driver can see what to buy next.
  _secHTML(e, p, row, focused) {
    const owned = this._list(e, row);
    const worn = this._worn(p, row);
    const title =
      row.key === "paint"
        ? `PAINT \u00b7 ${(PAINTS.find((x) => hexEq(x.hex, worn)) || {}).name || "CUSTOM"}`
        : row.title;
    const chips = row.cat
      .map((x) => {
        const id = row.idOf(x);
        const isWorn = row.eq(id, p);
        const have = row.incl || owned.indexOf(id) >= 0;
        if (row.swatch) {
          return (
            `<button class="swatch${isWorn ? " active" : ""}${have ? "" : " sg-lock"}"` +
            ` style="background:${id}" title="${x.name}">` +
            (have
              ? ""
              : `<span class="price">$${formatMoney(x.price)}</span>`) +
            `</button>`
          );
        }
        return (
          `<button class="option${isWorn ? " active" : ""}${have ? "" : " sg-lock"}">` +
          `${row.nameOf(x)}<span class="opt-price">` +
          (isWorn ? "EQUIPPED" : have ? "OWNED" : `$${formatMoney(x.price)}`) +
          `</span></button>`
        );
      })
      .join("");
    return (
      `<div class="panel-section-title${focused ? " sg-on" : ""}">${title}</div>` +
      `<div class="${row.swatch ? "swatches" : "option-grid"}${focused ? " sg-row" : ""}">${chips}</div>`
    );
  }

  _fleetHTML(e, p, items) {
    const rows = items
      .slice(1, -2)
      .map((item) => {
        const d = item.def;
        if (!d) return "";
        const worn = d.id === p.carId;
        const focused = items.indexOf(item) === e.row;
        return (
          `<div class="fleet-row${worn ? " active" : ""}${focused ? " sg-on" : ""}">` +
          `<div class="fleet-swatch" style="background:${d.color}"></div>` +
          `<div><div class="fleet-name">${d.brand} ${d.name}</div>` +
          `<div class="fleet-sub">${d.cls} \u00b7 ${d.drive}</div></div>` +
          (worn ? '<span class="fleet-badge">DRIVING</span>' : "") +
          `</div>`
        );
      })
      .join("");
    return (
      `<div class="panel-section-title">YOUR FLEET \u00b7 ${e.rows.length} CAR${e.rows.length === 1 ? "" : "S"}</div>` +
      rows +
      `<div class="lock-note">Buy more bodies at APEX MOTORS in single player.</div>`
    );
  }
}
