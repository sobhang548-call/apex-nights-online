// Module responsibility: local split-screen participant coordination.
import * as THREE from "three";
import {
  CAR_BY_ID,
  GARAGE,
  RIMS,
  FINISHES,
  ownedStyle,
  purchasedCosmetics,
} from "../data.js";
import { formatTime, POINT_SCALE, clamp } from "../util.js";
import { drawSplitMap } from "../ui/hud.js";
import { ChaseCamera } from "./camera.js";
import { obbNormal } from "./traffic.js";
import { SplitParkourCoordinator } from "./splitParkour.js";

// Grid slots behind player 1: [side, back] in metres.
const SPAWN = [
  [0, 0],
  [6.4, -4],
  [-6.4, -4],
  [0, -13],
];
// Driver colours, matching the .split-tag tints in styles.css.
const SLOT_COLORS = ["#ffb020", "#25e0ff", "#4dffa6", "#ff8a3c"];
const ZERO_CTRL = {
  throttle: 0,
  brake: 0,
  steer: 0,
  handbrake: false,
  boost: false,
  shiftUp: false,
  shiftDown: false,
};

export class LocalMulti {
  constructor(game) {
    this.game = game;
    this.players = [];
    this.cells = [];
    this.active = false;
    this.anchor = null;
    this.prevPlayer = null;
    this.savedPose = null;
    this.splitParkour = new SplitParkourCoordinator(game);
    this.overlay = document.getElementById("splitHud");
    this.resultsEl = document.getElementById("splitResults");
    this._size = "";
    this._onResize = () => {
      this._size = "";
    };
    window.addEventListener("resize", this._onResize);
  }

  /** entry = { carId, paint, device, padIndex, name } in driver order. */
  addDriver(entry) {
    const g = this.game;
    if (this.players.length >= 4) return null;
    const i = this.players.length;
    if (!this.anchor) {
      // Every lobby stages on the forecourt in front of the garage, whatever
      // corner of the city the host was standing in.
      this.anchor = {
        x: GARAGE.spawn.x,
        z: GARAGE.spawn.z,
        yaw: GARAGE.spawn.yaw,
      };
      this.savedPose = {
        x: g.player.pos.x,
        z: g.player.pos.z,
        yaw: g.player.yaw,
      };
    }
    const def = CAR_BY_ID[entry.carId] || g.player.def;
    // A session car wears the cosmetics that car has in the career save. The
    // garage in the city is a wardrobe, not a shop: what single player never
    // bought, split screen cannot put on a body.
    const cos = purchasedCosmetics(g.save, def.id, entry.paint || def.color);
    const paint = cos.paint;
    const host = i === 0;
    const pose = this.slotPose(i);

    if (host) {
      // Player 1 drives a session car so they get the body and paint they
      // picked; the career car is parked and restored when the lobby closes.
      this.prevPlayer = g.player;
      this.prevManual = g.player.manual;
      this.prevPlayer.root.removeFromParent();
    }
    const vehicle = new g.VehicleClass(g.scene, def, {}, cos, {
      // Every lobby car is player-driven so it drifts and takes prop damage
      // exactly like P1.
      isPlayer: true,
      effects: g.effects,
      audio: g.audio.forVoice(i),
      // Only the host car carries spot lights. A guest joining with two more
      // lights changes the scene's light count, which re-compiles every lit
      // material in the city and freezes the lobby for seconds. Every driver
      // still gets the beam pool and glowing lamp faces, so all headlights read
      // as working at night without adding a single light to the scene.
      headlights: host,
      beam: true,
      x: pose.x,
      z: pose.z,
      yaw: pose.yaw,
      fuel: host ? 100 : undefined,
    });
    // Manual for everyone: no driver gets a gearbox the host doesn't have.
    vehicle.manual = true;
    vehicle.setNight(g.sky.night);
    g.warmShaders(vehicle.root);
    if (!host) {
      vehicle.y = g.world.groundHeightAt
        ? g.world.groundHeightAt(pose.x, pose.z, 0)
        : 0;
      vehicle._groundY = vehicle.y;
      vehicle._syncTransform();
    }

    const camera = host
      ? g.cameraObject
      : new THREE.PerspectiveCamera(62, 1, 0.1, 4000);
    const cam = host ? g.camera : new ChaseCamera(camera, g.world);
    cam.setMode("chase");
    cam.snap(vehicle);
    this.players.push({
      slot: i,
      name: entry.name || `P${i + 1}`,
      vehicle,
      cam,
      camera,
      padIndex: entry.padIndex ?? null,
      device: entry.device || (entry.padIndex == null ? "keyboard" : "pad"),
      carId: def.id,
      paint,
      cos,
      garage: false,
    });
    if (host) g.player = vehicle;
    if (entry.padIndex != null) g.input.claimPad(entry.padIndex, i);
    g.audio.ensureVoices(this.players.length);
    this.buildOverlay();
    this.active = true;
    this._size = "";
    return this.players[i];
  }

  // Grid slot around the staging point the lobby opened at.
  slotPose(i) {
    const a = this.anchor;
    const fx = Math.sin(a.yaw);
    const fz = Math.cos(a.yaw);
    const rx = Math.cos(a.yaw);
    const rz = -Math.sin(a.yaw);
    const [side, back] = SPAWN[i] || [0, -22];
    return {
      x: a.x + rx * side + fx * back,
      z: a.z + rz * side + fz * back,
      yaw: a.yaw,
    };
  }

  removeDriver(i) {
    const g = this.game;
    const p = this.players[i];
    if (!p || i === 0) return false;
    // Slots below the one leaving all move up, and a panel is keyed by slot.
    g.splitGarage?.closeAll();
    g.scene.remove(p.vehicle.root);
    if (p.vehicle.dispose) p.vehicle.dispose();
    this.players.splice(i, 1);
    this.players.forEach((q, k) => {
      q.slot = k;
      q.name = `P${k + 1}`;
    });
    g.input.releasePads();
    for (const q of this.players) {
      if (q.padIndex != null) g.input.claimPad(q.padIndex, q.slot);
    }
    this.buildOverlay();
    g.audio.releaseVoices(this.players.length);
    if (!this.players.length) this.active = false;
    this._size = "";
    return true;
  }

  // Repainting only touches the paint material, so the car never rebuilds.
  setPaint(i, hex) {
    const p = this.players[i];
    if (!p) return;
    p.paint = hex;
    // Kept in step with the worn cosmetics, or the first rebuild in the city
    // garage would quietly put the lobby's old colour back on the car.
    if (p.cos) p.cos.paint = hex;
    const mat = p.vehicle.visual.materials.paint;
    if (mat) mat.color.set(hex);
  }

  // A different body or a different part is a different model, so rebuild it
  // exactly where it stands. Damage and fuel travel with the driver: nothing
  // in the garage is a way to heal a battered car for free, and nothing in it
  // is a way to fill an empty tank either.
  _rebuild(i, def, cos) {
    const g = this.game;
    const p = this.players[i];
    const host = i === 0;
    const old = p.vehicle;
    const vehicle = new g.VehicleClass(g.scene, def, {}, cos, {
      isPlayer: true,
      effects: g.effects,
      audio: g.audio.forVoice(i),
      headlights: host,
      beam: true,
      x: old.pos.x,
      z: old.pos.z,
      yaw: old.yaw,
      fuel: host ? old.fuel : undefined,
    });
    vehicle.manual = true;
    vehicle.setNight(g.sky.night);
    vehicle.damage = old.damage;
    g.warmShaders(vehicle.root);
    old.root.removeFromParent();
    if (old.dispose) old.dispose();
    p.vehicle = vehicle;
    p.cam.snap(vehicle);
    g.audio.ensureVoices(this.players.length);
    if (host) g.player = vehicle;
    return vehicle;
  }

  setCar(i, carId) {
    const def = CAR_BY_ID[carId];
    const p = this.players[i];
    if (!p || !def || p.carId === def.id) return;
    p.cos = purchasedCosmetics(this.game.save, def.id, p.paint);
    this._rebuild(i, def, p.cos);
    p.carId = def.id;
  }

  // What the split garage may offer this driver: the career purchase list for
  // the body they are standing on, with the part they are wearing included.
  styleChoices(i) {
    const p = this.players[i];
    if (!p) return null;
    return {
      cos: p.cos,
      carId: p.carId,
      owned: ownedStyle(this.game.save, p.carId),
    };
  }

  // patch = { paint?, rimStyle?, spoiler?, neon? } — only values the driver
  // picked out of styleChoices(), checked again here so a stray call cannot
  // fit a part the career save never bought.
  setStyle(i, patch) {
    const p = this.players[i];
    if (!p) return false;
    const owned = ownedStyle(this.game.save, p.carId);
    const next = { ...p.cos };
    let changed = false;
    const take = (key, list, value) => {
      if (value === undefined || value === next[key] || !list.includes(value))
        return;
      next[key] = value;
      changed = true;
    };
    take("paint", owned.paints, patch.paint);
    // A finish is not a purchase: single player gives all three away with the
    // body, so the split counter offers the same three and checks only that the
    // value is one of them.
    if (
      patch.finish !== undefined &&
      next.finish !== patch.finish &&
      FINISHES.some((f) => f.id === patch.finish)
    ) {
      next.finish = patch.finish;
      changed = true;
    }
    if (
      patch.rimStyle !== undefined &&
      next.rimStyle !== patch.rimStyle &&
      owned.rims.includes(patch.rimStyle)
    ) {
      const rim = RIMS.find((r) => r.id === patch.rimStyle);
      next.rimStyle = rim.id;
      next.rimColor = rim.color;
      changed = true;
    }
    take("spoiler", owned.spoilers, patch.spoiler);
    take("neon", owned.neons, patch.neon);
    if (!changed) return false;
    p.cos = next;
    p.paint = next.paint;
    this._rebuild(i, CAR_BY_ID[p.carId], next);
    return true;
  }

  // Free, exactly as in single player. Repairs the body, not the tank.
  repair(i) {
    const p = this.players[i];
    if (!p || (p.vehicle.damage || 0) <= 0.1) return false;
    p.vehicle.repair();
    return true;
  }

  // The pad bound to a driver slot, looked up by the pad's own index so
  // unplugging or re-ordering pads never swaps two drivers' controls.
  padSlotFor(i) {
    const p = this.players[i];
    if (!p || p.padIndex == null) return null;
    const slots = this.game.input.padSlots || [];
    const assigned = slots.find((s) => s.index === p.padIndex) || null;
    // Steam Input can leave an idle virtual pad in the roster while the real
    // Xbox pad appears at another index. In split screen, follow the pad that
    // is actually producing throttle, trigger, stick, or button input instead
    // of leaving the player bound to the idle virtual device.
    const active = slots.find(
      (s) =>
        s.index !== p.padIndex &&
        !this.game.input.padTaken?.(s.index) &&
        (s.rawEdge?.size > 0 ||
          s.throttle > 0.05 ||
          s.brake > 0.05 ||
          Math.abs(s.steer || 0) > 0.16),
    );
    if (active) {
      this.game.input.padClaims.delete?.(p.padIndex);
      p.padIndex = active.index;
      this.game.input.claimPad(active.index, p.slot);
      return active;
    }
    return assigned;
  }

  stop() {
    const g = this.game;
    // A panel is a child of the cell it was drawn in, and the cells are about
    // to be torn down, so the counters have to close first.
    g.splitGarage?.closeAll();
    this.splitParkour?.stop();
    g.clearParkourRuns();
    g.input.releasePads();
    g.audio.releaseVoices(1);
    for (let i = 1; i < this.players.length; i++) {
      const p = this.players[i];
      g.scene.remove(p.vehicle.root);
      if (p.vehicle.dispose) p.vehicle.dispose();
    }
    if (this.prevPlayer) {
      const session = this.players[0]?.vehicle;
      if (session && session !== this.prevPlayer) {
        session.root.removeFromParent();
        session.dispose();
      }
      const prev = this.prevPlayer;
      g.scene.add(prev.root);
      const pose = this.savedPose || {
        x: prev.pos.x,
        z: prev.pos.z,
        yaw: prev.yaw,
      };
      prev.setPose(pose.x, pose.z, pose.yaw);
      prev.y = g.world.groundHeightAt
        ? g.world.groundHeightAt(pose.x, pose.z, 0)
        : 0;
      prev._groundY = prev.y;
      prev._syncTransform();
      prev.manual = this.prevManual;
      g.player = prev;
      g.camera.snap(prev);
      this.prevPlayer = null;
      this.prevManual = null;
    }
    this.players = [];
    this.cells = [];
    this.active = false;
    this.anchor = null;
    document.body.classList.remove("in-split");
    if (this.overlay) {
      this.overlay.classList.add("hidden");
      this.overlay.innerHTML = "";
    }
    this.hideSplitResults();
  }

  // Cached so the per-frame traffic and physics hand-off allocates nothing.
  extraVehicles() {
    const out = this._guests || (this._guests = []);
    out.length = 0;
    for (let i = 1; i < this.players.length; i++)
      out.push(this.players[i].vehicle);
    return out;
  }

  // Cameras were snapped at spawn; the race grid moves the cars afterwards.
  snapCameras() {
    for (const p of this.players) {
      if (p.slot === 0) this.game.camera.snap(p.vehicle);
      else p.cam.snap(p.vehicle);
    }
  }

  controlsFor(i) {
    const g = this.game;
    if (g.voteOpen) return ZERO_CTRL;
    const parkour = this.splitParkour;
    if (parkour?.active) {
      return parkour.controlsAllowed(i) ? this.rawControls(i) : ZERO_CTRL;
    }
    // A driver inside the garage bay is standing at the counter, not driving.
    // Their pad still moves the cursor through the parts list, so the car has
    // to hold still underneath it.
    const p = this.players[i];
    if (p && p.garage) return ZERO_CTRL;
    const rm = g.raceManager;
    if (rm && rm.split && rm.active) {
      if (rm.phase !== "racing") return ZERO_CTRL;
      const sp = rm.splitPlayers[i];
      if (sp && sp.finished) return ZERO_CTRL;
    }
    return g.parkourLock(i, this.rawControls(i));
  }

  rawControls(i) {
    const g = this.game;
    if (i === 0) {
      const shiftPulse = g.input.consumeShift();
      const kb = {
        throttle: g.input.throttle,
        brake: g.input.brake,
        steer: g.input.steer,
        handbrake: g.input.handbrake,
        boost: g.input.boost,
        shiftUp: shiftPulse.up,
        shiftDown: shiftPulse.down,
      };
      const slot = this.padSlotFor(0);
      if (!slot) return kb;
      return {
        throttle: Math.max(kb.throttle, slot.throttle),
        brake: Math.max(kb.brake, slot.brake),
        steer: kb.steer !== 0 ? kb.steer : slot.steer,
        handbrake: kb.handbrake || slot.handbrake,
        boost: kb.boost || slot.boost,
        shiftUp: kb.shiftUp || slot.shiftUp,
        shiftDown: kb.shiftDown || slot.shiftDown,
      };
    }
    const slot = this.padSlotFor(i);
    if (!slot) return ZERO_CTRL;
    return {
      throttle: slot.throttle,
      brake: slot.brake,
      steer: slot.steer,
      handbrake: slot.handbrake,
      boost: slot.boost,
      shiftUp: slot.shiftUp,
      shiftDown: slot.shiftDown,
    };
  }

  update(dt) {
    const g = this.game;
    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[i];
      p.vehicle.setNight(g.sky.night);
      const parkour = this.splitParkour;
      const simulate = !parkour?.active || parkour.simulates(i);
      const hit = simulate
        ? p.vehicle.update(dt, this.controlsFor(i), g.world)
        : null;
      if (i === 0) {
        // The host view is the reference: mouse orbit and impact trauma are both
        // off, or P1 gets a shaking screen the other drivers do not.
        g.camera.update(dt, p.vehicle, null);
      } else {
        p.cam.update(dt, p.vehicle, null);
      }
      if (hit && hit.impact > 2.5) this.rumbleSlot(i, hit.impact);
      this.updateCell(i, dt);
      g.audio.update(dt, p.vehicle.audioState(), i);
    }
    this._collideCars(dt);
  }

  // Haptics belong to the pad the driver is actually holding.
  rumbleSlot(i, impact) {
    const g = this.game;
    const p = this.players[i];
    if (!p) return;
    const strong = Math.min(1, impact / 12);
    if (p.padIndex != null) g.input.rumblePad(p.padIndex, strong, 0.4, 200);
    else if (i === 0 && g.input.padConnected) g.input.rumble(strong, 0.4, 200);
  }

  // Rigid-body car-to-car contact: separate the bodies, trade a normal
  // impulse and charge both drivers damage based on closing speed.
  _collideCars(dt) {
    // Staged and finished cars are immutable during sequential parkour. With at
    // most one eligible body there is no local car-car pair to solve.
    if (this.splitParkour?.active) return;
    const ps = this.players;
    for (const p of ps)
      p.vehicle._carHitCd = Math.max(0, (p.vehicle._carHitCd || 0) - dt);
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i].vehicle;
      for (let j = i + 1; j < ps.length; j++) {
        const b = ps[j].vehicle;
        // Both bodies, not both widths: a circle built from the two half-widths
        // let a nose-to-tail shunt overlap by well over a metre before it fired,
        // and the impulse along the centre line turned a head-on into a side nudge.
        const hit = obbNormal(
          a.pos.x,
          a.pos.z,
          a.yaw,
          a.halfLength,
          a.halfWidth,
          b.pos.x,
          b.pos.z,
          b.yaw,
          b.halfLength,
          b.halfWidth,
        );
        if (!hit) continue;
        const nx = hit.nx;
        const nz = hit.nz;
        const overlap = hit.pen;
        if (overlap <= 1e-4) continue;
        const ma = a.mass;
        const mb = b.mass;
        const total = ma + mb;
        a.pos.x -= nx * overlap * (mb / total);
        a.pos.z -= nz * overlap * (mb / total);
        b.pos.x += nx * overlap * (ma / total);
        b.pos.z += nz * overlap * (ma / total);

        const af = a.forward();
        const al = a.left();
        const bf = b.forward();
        const bl = b.left();
        const avx = af.x * a.vLong + al.x * a.vLat;
        const avz = af.z * a.vLong + al.z * a.vLat;
        const bvx = bf.x * b.vLong + bl.x * b.vLat;
        const bvz = bf.z * b.vLong + bl.z * b.vLat;
        const rv = (bvx - avx) * nx + (bvz - avz) * nz;
        if (rv >= 0) continue;

        const jImp = (-(1 + 0.28) * rv) / (1 / ma + 1 / mb);
        const apply = (v, ix, iz) => {
          const f = v.forward();
          const l = v.left();
          const wx = f.x * v.vLong + l.x * v.vLat + ix / v.mass;
          const wz = f.z * v.vLong + l.z * v.vLat + iz / v.mass;
          v.vLong = wx * f.x + wz * f.z;
          v.vLat = wx * l.x + wz * l.z;
        };
        apply(a, -nx * jImp, -nz * jImp);
        apply(b, nx * jImp, nz * jImp);

        const closing = -rv;
        if (closing > 2.4) {
          const kick = Math.min(0.55, closing / 40);
          a.yawRate += (nx > 0 ? -1 : 1) * kick * 0.25;
          b.yawRate -= (nx > 0 ? -1 : 1) * kick * 0.25;
          if (a.effects)
            a.effects.sparkBurst(
              (a.pos.x + b.pos.x) / 2,
              0.8,
              (a.pos.z + b.pos.z) / 2,
              10,
              nx,
              nz,
              clamp01(closing / 18),
            );
          const dmg = Math.min(11, Math.max(0.8, closing * 1.15));
          if (a._carHitCd <= 0) {
            a.applyDamage(dmg);
            a._carHitCd = 0.45;
          }
          if (b._carHitCd <= 0) {
            b.applyDamage(dmg);
            b._carHitCd = 0.45;
          }
          if (i === 0 || j === 0) {
            // No trauma on the host camera in split: P1 owns that viewport and
            // a jolt there reads as a rendering fault, not as a hit. The pad
            // still gets the rumble, so the impact is felt where it should be.
            this.game.input.rumble(Math.min(1, 0.25 + closing / 26), 0.35, 160);
          }
          this.game.audio.crash(Math.min(1, closing / 30));
        }
      }
    }
  }

  // ── viewports ─────────────────────────────────────────────
  // The lobby rail sits on the left, so the cameras are pushed clear of it and
  // every driver keeps their car on screen.
  railInset() {
    const lobby = this.game.splitLobby;
    if (!lobby || !lobby.open_ || !lobby.screen) return 0;
    const panel = lobby.screen.querySelector(".lobby-panel");
    if (!panel) return 0;
    return Math.min(
      window.innerWidth * 0.5,
      panel.getBoundingClientRect().right + 14,
    );
  }

  layout(n = this.players.length) {
    const inset = this.railInset();
    const W = window.innerWidth - inset;
    const H = window.innerHeight;
    const at = (x, y, w, h) => ({ x: x + inset, y, w, h });
    if (n <= 1) return [at(0, 0, W, H)];
    if (n === 2) {
      // top / bottom halves, WebGL y grows upward
      return [at(0, H / 2, W, H / 2), at(0, 0, W, H / 2)];
    }
    if (n === 3) {
      // player 1 keeps a full-height column so no quadrant goes to waste
      return [
        at(0, 0, W * 0.5, H),
        at(W * 0.5, H * 0.5, W * 0.5, H * 0.5),
        at(W * 0.5, 0, W * 0.5, H * 0.5),
      ];
    }
    const hw = W / 2;
    const hh = H / 2;
    return [
      at(0, hh, hw, hh),
      at(hw, hh, hw, hh),
      at(0, 0, hw, hh),
      at(hw, 0, hw, hh),
    ].slice(0, n);
  }

  render(renderer) {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const rects = this.layout();
    renderer.setRenderTarget(null);
    renderer.autoClear = false;
    renderer.setScissorTest(true);
    renderer.setScissor(0, 0, W, H);
    renderer.setViewport(0, 0, W, H);
    renderer.clear(true, true, true);
    for (let i = 0; i < this.players.length; i++) {
      const r = rects[i];
      const p = this.players[i];
      // Rewriting the projection every frame fights the camera's own fov kicks
      // and shows up as a crawl in the host cell, so only a real resize touches it.
      const key = `${r.w}x${r.h}`;
      if (p._viewKey !== key) {
        p._viewKey = key;
        p.camera.aspect = r.w / r.h;
        p.camera.updateProjectionMatrix();
      }
      renderer.setViewport(r.x, r.y, r.w, r.h);
      renderer.setScissor(r.x, r.y, r.w, r.h);
      // Smoke and spray are sized in device pixels, so they have to shrink with
      // the cell or a puff fills a quarter view twice over.
      POINT_SCALE.value = r.h / H;
      renderer.render(this.game.scene, p.camera);
    }
    POINT_SCALE.value = 1;
    this.layoutCells(rects);
  }

  // ── overlay ───────────────────────────────────────────────
  // Cells are indexed by driver slot, so a join only appends one cell instead of
  // tearing down the whole rail and rebuilding every canvas.
  createCell(i) {
    const p = this.players[i];
    const cell = document.createElement("div");
    cell.className = "split-cell";
    const tag = document.createElement("div");
    tag.className = "split-tag";
    tag.textContent = p.name;
    // Only player one gets a map. Each chip was a separate full street-layer
    // repaint every 50 ms, so a four-car session spent three quarters of its map
    // budget drawing screens nobody in that quadrant could read while watching
    // their own road.
    const map = i === 0 ? document.createElement("canvas") : null;
    if (map) map.className = "split-map";
    const panel = document.createElement("div");
    panel.className = "split-panel";
    const car = document.createElement("div");
    car.className = "split-car";
    car.textContent = p.vehicle.def
      ? `${p.vehicle.def.brand} ${p.vehicle.def.name}`
      : "";
    const speed = document.createElement("div");
    speed.className = "split-speed";
    const b = document.createElement("b");
    b.textContent = "0";
    const unit = document.createElement("span");
    unit.textContent = "KM/H";
    speed.append(b, unit);
    const meter = document.createElement("div");
    meter.className = "split-meter";
    const fill = document.createElement("i");
    meter.append(fill);
    const gear = document.createElement("div");
    gear.className = "split-gear";
    gear.textContent = "GEAR 1";
    const race = document.createElement("div");
    race.className = "split-race hidden";
    panel.append(car, speed, meter, gear);
    cell.append(tag, panel, race);
    if (map) cell.append(map);
    this.overlay.appendChild(cell);
    return {
      cell,
      tag,
      speed: b,
      gear,
      car,
      race,
      map,
      meter: fill,
      mapCtx: map ? map.getContext("2d") : null,
      mapPx: 0,
      mapAcc: 0,
      lastSpeed: -1,
      lastGear: -1,
      lastTag: "",
      lastRace: "",
      lastPct: -1,
      lastCar: "",
    };
  }

  buildOverlay() {
    const el = this.overlay;
    if (!el) return;
    document.body.classList.toggle("in-split", this.players.length > 0);
    el.classList.remove("hidden");
    while (this.cells.length > this.players.length)
      this.cells.pop().cell.remove();
    for (const c of this.cells)
      c.cell.classList.toggle("big", c === this.cells[0]);
    while (this.cells.length < this.players.length)
      this.cells.push(this.createCell(this.cells.length));
    this._size = "";
    this.layoutCells(this.layout());
  }

  layoutCells(rects = this.layout()) {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const key = `${W}x${H}x${this.cells.length}x${Math.round(this.railInset())}`;
    if (key === this._size) return;
    this._size = key;
    rects.forEach((r, i) => {
      const c = this.cells[i];
      if (!c) return;
      c.cell.style.left = `${r.x}px`;
      c.cell.style.top = `${H - r.y - r.h}px`;
      c.cell.style.width = `${r.w}px`;
      c.cell.style.height = `${r.h}px`;
      c.cell.classList.toggle("compact", r.h < H * 0.55);
      // The map is sized as a share of the host cell large enough to read the
      // route and the challenge markers off.
      if (!c.map) return;
      const css = Math.round(
        Math.min(340, Math.max(210, Math.min(r.w, r.h) * 0.46)),
      );
      const px = Math.max(
        1,
        Math.round(css * Math.min(2, window.devicePixelRatio || 1)),
      );
      if (px !== c.mapPx) {
        c.mapPx = px;
        c.map.width = px;
        c.map.height = px;
      }
      c.map.style.width = `${css}px`;
      c.map.style.height = `${css}px`;
      c.mapAcc = 0;
    });
  }

  // Player one's map: their car centred and pointing up, the other drivers as
  // dots, the race route and the parkour towers marked, their own next gate
  // highlighted. Redrawn at 20 Hz — the street layers are the expensive part.
  // The guest cells have no canvas, so their call returns on the first line.
  drawCellMap(c, i, dt) {
    if (!c.mapCtx || !c.mapPx) return;
    c.mapAcc = (c.mapAcc || 0) + dt;
    if (c.mapAcc < 0.05) return;
    c.mapAcc = 0;
    const g = this.game;
    const peers = [];
    for (let k = 0; k < this.players.length; k++) {
      if (k === i) continue;
      peers.push({
        pos: this.players[k].vehicle.pos,
        color: SLOT_COLORS[k % SLOT_COLORS.length],
      });
    }
    const rm = g.raceManager;
    const raceState =
      rm && rm.active && rm.route && rm.route.length > 1
        ? g._raceState()
        : null;
    if (raceState && raceState.rivals) {
      for (const r of raceState.rivals)
        peers.push({ pos: r.pos, color: "#ffb020", r: 3.2 });
    }
    const splitRun = this.splitParkour?.hudFor(i) || null;
    const run = splitRun || g.parkourFor(i);
    // The chip is a pure function of where every car is and which way the host
    // points, so a stopped crew was repainting identical streets twenty times a
    // second. Anything that animates on the map — a running race route, a live
    // parkour tower, the next-gate ring — forces the repaint back on.
    const host = this.players[i].vehicle;
    let sig = `${c.mapPx}|${this.players.length}|${Math.round(host.pos.x * 4)}|${Math.round(host.pos.z * 4)}|${Math.round(host.yaw * 57)}`;
    for (const p of peers)
      sig += `|${Math.round(p.pos.x * 4)}|${Math.round(p.pos.z * 4)}`;
    const still = sig === c.mapSig && !raceState && !run;
    c.mapSig = sig;
    if (still) return;
    drawSplitMap(
      c.mapCtx,
      c.mapPx,
      host,
      g.world,
      raceState,
      peers,
      SLOT_COLORS[i % SLOT_COLORS.length],
      {
        big: true,
        t: g.time,
        target: splitRun
          ? splitRun.target
          : run
            ? run.course.gates[run.gate]
            : null,
      },
    );
  }

  updateCell(i, dt = 0) {
    const c = this.cells[i];
    if (!c) return;
    const p = this.players[i];
    const kmh = Math.round(p.vehicle.speedKmh);
    if (kmh !== c.lastSpeed) {
      c.speed.textContent = String(kmh);
      c.lastSpeed = kmh;
    }
    const pct = Math.round(
      clamp(
        (p.vehicle.speedMs / Math.max(1, p.vehicle.topSpeedMs)) * 100,
        0,
        100,
      ),
    );
    if (pct !== c.lastPct) {
      c.meter.style.width = `${pct}%`;
      c.lastPct = pct;
    }
    const gear = p.vehicle.gear;
    if (gear !== c.lastGear) {
      c.gear.textContent = `GEAR ${gear}`;
      c.lastGear = gear;
    }
    const carName = p.vehicle.def
      ? `${p.vehicle.def.brand} ${p.vehicle.def.name}`
      : "";
    if (carName !== c.lastCar) {
      c.car.textContent = carName;
      c.lastCar = carName;
    }
    const live = i === 0 || this.padSlotFor(i) !== null;
    const base = p.device === "keyboard" ? `${p.name} · KEYS` : p.name;
    const tag = live ? base : `${base} · NO PAD`;
    if (tag !== c.lastTag) {
      c.tag.textContent = tag;
      c.cell.classList.toggle("offline", i > 0 && !live);
      c.lastTag = tag;
    }
    this.drawCellMap(c, i, dt);

    const rm = this.game.raceManager;
    const info = rm && rm.splitInfo ? rm.splitInfo(i) : null;
    const splitRun = this.splitParkour?.hudFor(i) || null;
    const run = splitRun || this.game.parkourFor(i);
    let html = "";
    let finish = false;
    let starting = false;
    if (splitRun) {
      const { course, attempt } = splitRun;
      if (splitRun.phase === "countdown") {
        starting = true;
        html = `<b class="count">${splitRun.count}</b><span class="split-pos">${course.name}</span>`;
      } else if (splitRun.phase === "running") {
        if (splitRun.active && splitRun.go) {
          starting = true;
          html = `<b class="count go">GO</b><span class="split-pos">${course.name}</span>`;
        } else {
          html = splitRun.active
            ? `<b>${(splitRun.remainingMs / 1000).toFixed(1)} S</b><span class="split-pos">GATE ${splitRun.checkpoint + 1}/${splitRun.totalGates}</span>`
            : `<b>WAITING · P${splitRun.number}</b><span class="split-pos">TURN ${splitRun.number}/${this.players.length}</span>`;
        }
      } else if (attempt.status === "finished") {
        finish = true;
        html = `<b>FINISHED · ${formatTime(attempt.timeMs / 1000)}</b><span class="split-pos">P${splitRun.number}</span>`;
      } else if (attempt.status === "dnf") {
        html = `<b>DNF · ${String(attempt.reason || "FORFEIT").toUpperCase()}</b><span class="split-pos">GATE ${splitRun.checkpoint}/${splitRun.totalGates}</span>`;
      } else {
        html = `<b>WAITING · P${splitRun.number}</b><span class="split-pos">SEQUENTIAL PARKOUR</span>`;
      }
    } else if (run) {
      const name = run.course.name;
      if (run.phase === "count") {
        starting = true;
        html =
          run.count > 0
            ? `<b class="count">${run.count}</b><span class="split-pos">${name}</span>`
            : `<b class="count go">GO</b><span class="split-pos">${name}</span>`;
      } else {
        html =
          `<b>${Math.max(0, run.limit - run.t).toFixed(1)} S</b>` +
          `<span class="split-pos">GATE ${run.gate + 1}/${run.course.gates.length}</span>`;
      }
    } else if (info) {
      finish = !!info.finished;
      starting = !!(info.countdown || info.go);
      if (info.countdown) {
        html = `<b class="count">${info.countdown}</b><span class="split-pos">GET READY</span>`;
      } else if (info.go) {
        html = `<b class="count go">GO</b><span class="split-pos">LAP ${info.lap}/${info.laps}</span>`;
      } else if (info.finished) {
        html = `<b>FINISHED · P${info.position}</b>${formatTime(info.finishTime)} · LAP ${info.laps}/${info.laps}`;
      } else if (info.grace) {
        // The checkered flag has already fallen for somebody: this is the window
        // in which the rest of the field has to drive through the line.
        html = `<b>FLAG IN ${info.grace} S</b><span class="split-pos">P${info.position}</span>/${info.total} · LAP ${info.lap}/${info.laps}`;
      } else {
        html = `<b>LAP ${info.lap}/${info.laps}</b><span class="split-pos">P${info.position}</span>/${info.total} · ${formatTime(info.time)}`;
      }
    }
    if (!html) {
      if (c.lastRace !== "") {
        c.race.classList.add("hidden");
        c.cell.classList.remove("race");
        c.race.innerHTML = "";
        c.lastRace = "";
      }
      return;
    }
    c.race.classList.remove("hidden");
    c.cell.classList.add("race");
    c.race.classList.toggle("finish", finish);
    c.race.classList.toggle("starting", starting);
    if (html !== c.lastRace) {
      c.race.innerHTML = html;
      c.lastRace = html;
    }
  }

  // ── results ───────────────────────────────────────────────
  showSplitResults({ race, results, parkour }) {
    const el = this.resultsEl;
    if (!el) return;
    const kicker = document.getElementById("splitResultKicker");
    const name = document.getElementById("splitResultName");
    const rows = document.getElementById("splitResultRows");
    const rematch = document.getElementById("btnSplitRematch");
    const vote = document.getElementById("btnSplitVote");
    const free = document.getElementById("btnSplitFree");
    if (parkour) {
      const finished = results.filter((r) => r.status === "finished").length;
      const winner = parkour.winner;
      if (kicker)
        kicker.textContent = winner
          ? `P${winner.number} · ${winner.name} WINS · ${formatTime(winner.time)} · ${finished}/${results.length} FINISHED`
          : `NO FINISHER · ALL DNF · ${finished}/${results.length} FINISHED`;
      if (name) name.textContent = parkour.course.name;
      if (rows) {
        rows.innerHTML = results
          .map(
            (r) => `
          <div class="split-result-row ${r.position === 1 && r.status === "finished" ? "win" : ""} p${r.number}">
            <span class="sr-pos">${r.position}</span>
            <span class="sr-name">${r.name}</span>
            <span class="sr-lap">${
              r.status === "finished"
                ? `FINISHED · GATE ${r.checkpoint}/${r.totalGates}`
                : `DNF · ${String(r.reason || "FORFEIT").toUpperCase()} · GATE ${r.checkpoint}/${r.totalGates}`
            }</span>
            <span class="sr-time">${r.status === "finished" ? formatTime(r.time) : "DNF"}</span>
          </div>`,
          )
          .join("");
      }
      rematch?.classList.add("hidden");
      vote?.classList.add("hidden");
      if (free) free.textContent = "RETURN TO FREE ROAM";
    } else {
      if (kicker)
        kicker.textContent = `${results.filter((r) => r.finished).length}/${results.length} DRIVERS · RACE COMPLETE`;
      if (name) name.textContent = race ? race.name : "MULTIPLAYER RACE";
      if (rows) {
        rows.innerHTML = results
          .map(
            (r) => `
          <div class="split-result-row ${r.position === 1 ? "win" : ""} p${r.position}">
            <span class="sr-pos">${r.position}</span>
            <span class="sr-name">${r.name}</span>
            <span class="sr-lap">${r.finished ? `LAP ${r.laps}/${r.laps}` : `LAP ${r.lap}/${r.laps} · DID NOT FINISH`}</span>
            <span class="sr-time">${formatTime(r.time)}</span>
          </div>`,
          )
          .join("");
      }
      rematch?.classList.remove("hidden");
      vote?.classList.remove("hidden");
      if (free) free.textContent = "FREE ROAM";
    }
    el.classList.remove("hidden");
    this.resultsOpen = true;
  }

  hideSplitResults() {
    if (this.resultsEl) this.resultsEl.classList.add("hidden");
    this.resultsOpen = false;
  }
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
