// Game coordinator: owns mode transitions and per-frame orchestration while
// focused systems handle rendering, physics, races, traffic, saves, and online play.
import * as THREE from "three";
import {
  RACES,
  RACE_BY_ID,
  GARAGE,
  DEALER,
  CAR_BY_ID,
  SPEED_TRAPS,
  DRIFT_ZONES,
  purchasedCosmetics,
} from "../data.js";
import { clamp, formatMoney, formatTime } from "../util.js";
import { writeSave } from "../storage.js";
import { keyTip } from "../ui/padLabels.js";
import { RaceManager } from "./race.js";
import { OnlineRoam, onlinePauseBlocked } from "./online-roam.js";
import { OnlineParkour } from "./online-parkour.js";
import { parkourGateReached } from "./parkour.js";
import {
  createParkourInspectionState,
  updateParkourInspection,
} from "./parkour-inspection.js";
import {
  beginTowerEntry,
  cancelTowerEntry,
  lockTowerEntry,
  saveCareerPosition,
} from "./tower-entry.js";

// Petrol is bought at a pump, not given away in the garage.
const FUEL_PRICE = 3.6;
// Parkour uses the same 3-2-1 cadence as a race start.
const PARKOUR_COUNT_STEP = 0.9;

export class Game {
  constructor(deps) {
    Object.assign(this, deps);
    this.state = "menu";
    this.voteOpen = false;
    this._splitRoster = null;
    this.hour = this._realHour();
    this.debugHour = null;
    this._clockMinute = -1;
    this.cameraMode = "chase";
    this.autosaveTimer = 0;
    this.objective = "";
    this.promptKey = "";
    this.activeTrap = null;
    this.activeDrift = null;
    this.driftScore = 0;
    this.driftChainPts = 0;
    this.driftChainMult = 1;
    this.driftChainTime = 0;
    this.driftChainIdle = 0;
    this.driftChainOn = false;
    this._lastImpact = 0;
    this._pkRuns = [];
    this._parkourInspectionStates = new Map();
    this._splitParkourInspectionStates = new Map();
    this._parkourInspectionCareerStart = null;
    this._courseTips = {};
    this.raceManager = null;
    this.onlineRoam = null;
    this.onlineParkour = null;
    this._towerReturnPose = null;
    this._towerEntryRearm = false;
    this.traffic = this.traffic || null;
    this.weather = this.weather || null;
    this.multi = this.multi || null;
    this._pausedFrom = "play";
    this._splitPromptText = "";
    this._splitFlashText = "";
    this._splitFlashTime = 0;
    this.splitPromptEl = document.getElementById("splitPrompt");
    this.splitPromptText = document.getElementById("splitPromptText");
    this.garage = null;
    this.dealer = null;
    this._nearRace = null;
    this._nearGarage = false;
    this._nearDealer = false;
    this._mapTimer = 0;
    this._lastHudMoney = -1;
    this._started = false;
    this._fuelOut = false;
    this._fuelTimer = 0;
    this.time = 0;
    this.raceManager = new RaceManager(this);

    if (this.bigmap && this.bigmap.canvas) {
      this.bigmap.canvas.addEventListener("click", (e) => this._onMapClick(e));
    }
    const navClear = document.getElementById("navClear");
    if (navClear) {
      navClear.addEventListener("click", (e) => {
        e.stopPropagation();
        this.clearNav();
      });
    }
    const mapClear = document.getElementById("mapNavClear");
    if (mapClear) mapClear.addEventListener("click", () => this.clearNav());

    window.addEventListener("gamepadconnected", (e) => {
      const raw = (e.gamepad && e.gamepad.id) || "";
      const ps = /dualsense|dualshock|playstation|054c/i.test(raw);
      const name = ps
        ? "PLAYSTATION 5 DUAL SENSE"
        : /xbox|xinput|045e/i.test(raw)
          ? "XBOX WIRELESS CONTROLLER"
          : "GAMEPAD";
      this._padToast = name;
      if (this.state === "play") {
        // Spelled out for the pad that just reported in, because the body class
        // the shared legend reads is only synced on the next frame.
        const g = ps
          ? { rt: "R2", lt: "L2", a: "✕", rb: "R1", lb: "L1" }
          : { rt: "RT", lt: "LT", a: "A", rb: "RB", lb: "LB" };
        this.toast(
          "CONTROLLER CONNECTED",
          name,
          `${g.rt} throttle · ${g.lt} brake · ${g.a} handbrake · ${g.rb} / ${g.lb} gears`,
          "unlock",
        );
      }
    });
  }

  // Anything added to the world after boot brings materials the GPU has not
  // linked yet, and a program links on the first frame that draws with it —
  // blocking that frame for as long as the link takes. Linking in the background
  // instead is what keeps the race grid and the split lobby from stuttering.
  // The world is drawn two ways — into the composer's half-float buffer (linear
  // output) for single player and straight to the canvas (sRGB) for the split
  // cells — and three.js keys a separate program per material for each colour
  // space, so both are linked here or the second one stalls mid-race.
  async warmShaders(object) {
    if (!object || !this.renderer || !this.cameraObject) return;
    const prev = this.renderer.getRenderTarget();
    const target = this.composer && this.composer.renderTarget1;
    if (target) {
      this.renderer.setRenderTarget(target);
      await this.renderer.compileAsync(object, this.cameraObject, this.scene);
    }
    this.renderer.setRenderTarget(null);
    await this.renderer.compileAsync(object, this.cameraObject, this.scene);
    this.renderer.setRenderTarget(prev);
  }

  // A pad in hand swaps every on-screen key hint for the pad's own icons. The
  // two body classes drive styles.css, which owns both the glyphs and the
  // Xbox / DualSense legends, so this only has to notice the change.
  _syncPadUi() {
    const id =
      this.input && this.input.padConnected
        ? this.input.padName || "gamepad"
        : "";
    if (id === this._padUiId) return;
    this._padUiId = id;
    const b = typeof document !== "undefined" ? document.body : null;
    if (!b) return;
    b.classList.toggle("pad-ui", !!id);
    b.classList.toggle(
      "pad-ps",
      !!id && /dualsense|dualshock|playstation|054c/i.test(id),
    );
  }

  // Toast and panel text cannot carry icon markup, so it gets the pad's button
  // names while a pad is the driving device.
  _kb(keyboard, pad) {
    return this.input && this.input.padConnected ? padTip(pad) : keyboard;
  }

  _realHour() {
    const d = new Date();
    return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
  }

  setHour(hour, persist = true) {
    this.hour = ((hour % 24) + 24) % 24;
    if (persist) this.save.timeOfDay = this.hour;
    this.sky.setHour(this.hour);
    this.hud.setClock(this.hour);
  }

  applySaveToPlayer() {
    const carId = this.save.active;
    const def = CAR_BY_ID[carId];
    if (!def) return;
    const owned = this.save.owned[carId];
    // keep the car exactly where it is parked, not at the last autosave point
    const px = this.player
      ? this.player.pos.x
      : (this.save.position?.x ?? GARAGE.spawn.x);
    const pz = this.player
      ? this.player.pos.z
      : (this.save.position?.z ?? GARAGE.spawn.z);
    const pyaw = this.player
      ? this.player.yaw
      : (this.save.position?.yaw ?? GARAGE.spawn.yaw);
    if (this.player) this.player.dispose();
    this.player = new this.VehicleClass(
      this.scene,
      def,
      owned.upgrades,
      owned.cosmetics,
      {
        isPlayer: true,
        effects: this.effects,
        audio: this.audio,
        headlights: true,
        x: px,
        z: pz,
        yaw: pyaw,
        fuel: owned.fuel ?? 100,
        damage: owned.damage ?? 0,
      },
    );
    this.player.setNight(this.sky.night);
    this.camera.snap(this.player);
    this.hud.setMoney(this.save.money);
    this.save.position = { x: px, z: pz, yaw: pyaw };
    this.objective = "";
  }

  equipOnlineCar(carId) {
    const owned = this.save.owned?.[carId];
    if (!owned || !this.player || this._onlineCareer) return false;
    this._onlineCareer = {
      carId: this.save.active,
      position: {
        x: this.player.pos.x,
        z: this.player.pos.z,
        yaw: this.player.yaw,
      },
      fuel: this.player.fuel,
      damage: this.player.damage || 0,
    };
    this.player.dispose();
    this.player = new this.VehicleClass(
      this.scene,
      CAR_BY_ID[carId],
      owned.upgrades || {},
      purchasedCosmetics(this.save, carId),
      {
        isPlayer: true,
        effects: this.effects,
        audio: this.audio,
        headlights: true,
        damageLocked: true,
        x: this._onlineCareer.position.x,
        z: this._onlineCareer.position.z,
        yaw: this._onlineCareer.position.yaw,
      },
    );
    this.player.setNight(this.sky.night);
    return true;
  }

  restoreOnlinePlayer() {
    if (!this._onlineCareer) return;
    const career = this._onlineCareer;
    const owned = this.save.owned[career.carId];
    this.player.dispose();
    this.player = new this.VehicleClass(
      this.scene,
      CAR_BY_ID[career.carId],
      owned.upgrades,
      owned.cosmetics,
      {
        isPlayer: true,
        effects: this.effects,
        audio: this.audio,
        headlights: true,
        x: career.position.x,
        z: career.position.z,
        yaw: career.position.yaw,
        fuel: career.fuel ?? owned.fuel ?? 100,
        damage: career.damage ?? owned.damage ?? 0,
      },
    );
    this.player.setNight(this.sky.night);
    this.camera.snap(this.player);
    this._onlineCareer = null;
  }

  warmOnline() {
    return this.warmShaders(this.player);
  }

  begin() {
    this.setHour(this.hour);
    this.hud.setMoney(this.save.money);
    this.hud.setClock(this.hour);
    this.camera.setMode("orbit");
    this.camera.orbitAround(
      0,
      { x: this.player.pos.x, z: this.player.pos.z },
      9.5,
      2.1,
      0.16,
    );
    this.camera.snapDone = false;
    this._updateObjective();
  }

  startRun() {
    // Story mode never inherits a split session: if any lobby car is still in
    // the world, put the career car back before the single-player run starts.
    if (this.multi?.players.length) this.multi.stop();
    this.vote?.close();
    // Defensively start every career session without a stale tower attempt.
    this.clearParkourRuns();
    this.state = "play";
    this.audio.stopMenuMusic();
    this.hud.show();
    document.getElementById("objectiveCard")?.classList.remove("hidden");
    this.camera.setMode(this.cameraMode);
    this.camera.snap(this.player);
    this.player.setPose(
      this.save.position?.x ?? GARAGE.spawn.x,
      this.save.position?.z ?? GARAGE.spawn.z,
      this.save.position?.yaw ?? GARAGE.spawn.yaw,
    );
    this._recoverBuriedCar();
    this._started = true;
    if (this.nav) this.nav.setBeaconVisible(true);
    this._updateObjective();
    this.toast(
      "WELCOME TO APEX CITY",
      "Drive to a glowing marker",
      this._kb("M city map · F interact", "D-pad up map · {y} interact"),
      "",
    );
    if (!this._manualTipShown) {
      this._manualTipShown = true;
      this.toast(
        "MANUAL GEARBOX",
        this._kb("Q / E to shift down / up", "{lb} / {rb} to shift down / up"),
        this._kb(
          "SHIFT = NOS · watch the rev counter",
          "{x} = NOS · watch the rev counter",
        ),
        "",
      );
    }
    if (!this.save.visitedGarage) {
      this.toast(
        "STARTER CAR",
        "BAVARIS SP 320",
        "Reach the APEX GARAGE to upgrade it.",
        "money",
      );
    }
  }

  // A save taken from a parkour deck comes back without its height, so the car
  // lands on the ground floor inside the tower. Put it on the street beside the
  // building and drop the run: the challenge restarts from its own barrier.
  _recoverBuriedCar() {
    const pos = this.player.pos;
    const road = this.world.findNearestRoad
      ? this.world.findNearestRoad(pos.x, pos.z)
      : null;
    if (!road) return false;
    const offRoad = Math.hypot(pos.x - road.x, pos.z - road.z);
    const test = { x: pos.x, z: pos.z };
    // collideCircle answers with an impact only when it is handed a velocity to
    // correct; a probe for "am I inside something" has to read the resolution it
    // always applies instead.
    this.world.collideCircle(test, 1.5, null, 1.2);
    const buried =
      Math.abs(test.x - pos.x) > 1e-4 || Math.abs(test.z - pos.z) > 1e-4;
    if (!buried && offRoad < 15) return false;
    this.player.setPose(road.x, road.z, road.yaw);
    this.player.vLong = 0;
    this.player.vLat = 0;
    this.player.yawRate = 0;
    this.clearParkourRuns();
    this.camera.snap(this.player);
    this.toast(
      "CITY REENTRY",
      "Moved to the nearest street",
      "Parkour challenge reset",
      "",
    );
    return true;
  }

  returnToMenu() {
    if (
      this.onlineLobby?.active ||
      this.raceManager?.online ||
      this._onlineCareer
    ) {
      if (this.onlineLobby?.active || this.onlineLobby?._opened)
        this.onlineLobby.leave();
      else this.stopOnlineSession();
      this._onlineResults = null;
    }
    // Quitting from the split pause screen still reports state === 'paused', so
    // the session has to be torn down by where the pause came from — otherwise
    // the lobby cars and their HUD cells follow you into the menu.
    const fromSplit =
      this.state === "split" ||
      this.state === "splitResults" ||
      (this.state === "paused" && this._pausedFrom === "split") ||
      this.state === "lobby";
    if (fromSplit) {
      this.endLocalMulti();
      return;
    }
    if (this.raceManager) this.raceManager.abort();
    // A timed parkour attempt must never survive a trip to the menu: starting
    // the career again would resume the old timer and barrier state.
    this.clearParkourRuns();
    this.save.position = {
      x: this.player.pos.x,
      z: this.player.pos.z,
      yaw: this.player.yaw,
    };
    this.save.timeOfDay = this.hour;
    this.save.settings.volume = Math.round(this.audio.volume * 100);
    this.syncPlayerFuel();
    this.syncPlayerDamage();
    writeSave(this.save);
    this.state = "menu";
    this.hud.hide();
    this.hud.hidePrompt();
    this.hud.setNav(null);
    if (this.nav) this.nav.setBeaconVisible(false);
    this.camera.setMode("orbit");
    this.camera.orbitAround(
      0,
      { x: this.player.pos.x, z: this.player.pos.z },
      9.5,
      2.1,
      0.16,
    );
    this.menuScreen.classList.remove("hidden");
    this.audio.startMenuMusic();
  }

  toast(title, main, sub = "", kind = "") {
    this.hud.toast(title, main, sub, kind);
  }

  // Every prize purse in the city goes through here, so the owner's live reward
  // multiplier moves parkour courses, traps, drift zones and races together.
  scaledReward(amount) {
    const by = this.portalTuning?.rewardMultiplier;
    return Math.max(0, Math.round(amount * (Number.isFinite(by) ? by : 1)));
  }

  addMoney(amount, reason = "") {
    this.save.money += amount;
    this.hud.setMoney(this.save.money);
    if (amount > 0) {
      this.audio.cash();
      this.toast("CASH EARNED", `+$${formatMoney(amount)}`, reason, "money");
    }
    this.autosave();
  }

  autosave() {
    if (!this.player || this.raceManager?.online) return;
    if (!saveCareerPosition(this)) return;
    this.save.timeOfDay = this.hour;
    this._saveDirty = true;
    // A cash event pays out while the car is moving — a drift chain or a speed
    // trap can fire several in a few seconds — and the write used to serialise
    // the whole save and hand it to localStorage inside the frame that paid it.
    // Idle time does that instead; nothing in a frame reads the stored bytes.
    if (this.state !== "play") {
      this._flushSave();
      return;
    }
    if (this._saveIdle) return;
    const run = () => {
      this._saveIdle = null;
      this._flushSave();
    };
    this._saveIdle =
      typeof requestIdleCallback === "function"
        ? requestIdleCallback(run, { timeout: 2000 })
        : setTimeout(run, 500);
  }

  _flushSave() {
    if (!this._saveDirty) return;
    this._saveDirty = false;
    writeSave(this.save);
  }

  syncPlayerFuel() {
    if (!this.player || this.raceManager?.online) return;
    const owned = this.save.owned[this.player.def.id];
    if (owned) owned.fuel = Math.round(this.player.fuel * 10) / 10;
  }

  syncPlayerDamage() {
    if (!this.player || this.raceManager?.online) return;
    const owned = this.save.owned[this.player.def.id];
    if (owned) owned.damage = Math.round((this.player.damage || 0) * 10) / 10;
  }

  saveNow() {
    saveCareerPosition(this);
    if (!this.raceManager?.online) this.save.timeOfDay = this.hour;
    this.save.settings.volume = Math.round(this.audio.volume * 100);
    writeSave(this.save, { touch: !this.raceManager?.online });
  }

  // Background traffic is allowed to catch up once per rendered play frame.
  // Player physics still runs on every fixed step, but steering, routing and
  // separation for the street fleet do not repeat six or twelve times after one
  // late frame. This removes catch-up spikes without changing traffic density.
  _updateTrafficAtDrivingCadence(
    dt,
    driver,
    night,
    extra = null,
    presentation = true,
  ) {
    if (!this.traffic || !driver) return;
    this._trafficStep = (this._trafficStep || 0) + dt;
    // Traffic is background work, not player physics. Running the fleet once per
    // fixed step after the player reaches 8 km/h doubled its AI, collision, and
    // separation cost at exactly the moment acceleration began. Keep the fleet
    // at a steady 30 Hz; the accumulated step preserves real time and the player
    // car still runs on every fixed step.
    const cadence = 1 / 30;
    // Intermediate fixed steps are simulation-only. Holding traffic until the
    // presentation step collapses catch-up work into one bounded fleet update.
    if (!presentation) return;
    if (this._trafficStep + 1e-9 < cadence) return;
    const step = this._trafficStep;
    this._trafficStep = 0;
    this.traffic.update(step, driver, night, extra);
  }

  // ── main simulation ────────────────────────────────────────
  update(dt, { presentation = true, presentationDt = dt, camera = true } = {}) {
    const present = presentation || this.state !== "play";
    const visualDt = Number.isFinite(presentationDt)
      ? Math.max(0, presentationDt)
      : dt;
    this.time += dt;
    this._syncPadUi();
    if (this.world && this.world.setRaceMode) {
      // No red lights while a timed event is being driven: a signal turning
      // red mid-race would only put a wall of stopped traffic in the lane.
      const competing =
        !!(this.raceManager && this.raceManager.active) || this.parkourBusy();
      this.world.setRaceMode(competing);
    }
    if (this.traffic) {
      // Street traffic keeps off the race road: hand it the live course only
      // while a race (not a parkour) is running, so its routing closes the
      // corridor streets and clears any car already on them.
      const rm = this.raceManager;
      this.traffic.race =
        rm && rm.active && rm.wallRoute.length > 1 ? rm : null;
    }
    const focus = this.player ? this.player.pos : { x: 0, z: 0 };

    if (present && this.weather) {
      const schedule = this.state === "play" || this.state === "menu";
      this.weather.update(
        visualDt,
        this.cameraObject,
        this.sky,
        this.world,
        this.audio,
        this.hud,
        schedule,
      );
    }

    if (this.state === "menu") {
      this.camera.updateOrbit(dt);
      this.sky.update(dt, focus, this.cameraObject.position);
      this.world.update(dt, focus, this.sky);
      if (this.player) this.player.setNight(this.sky.night);
      if (this.traffic) {
        // Traffic is the single most expensive thing behind the menu — 56 cars
        // steered, collided and shoved down every lane, none of them visible
        // through the scrim. Half the ticks at double the step keeps the same
        // motion; the far cars already run this way on a 0.16 s cadence.
        this._menuTrafficT = (this._menuTrafficT || 0) + dt;
        if (this._menuTrafficT >= 1 / 30) {
          this.traffic.update(this._menuTrafficT, this.player, this.sky.night);
          this._menuTrafficT = 0;
        }
      }
      this.effects.update(dt);
      return;
    }

    if (
      this.state === "paused" ||
      this.state === "map" ||
      this.state === "garage" ||
      this.state === "dealer"
    ) {
      this.effects.update(dt);
      this.sky.update(dt, focus, this.cameraObject.position);
      this.world.update(dt, focus, this.sky);
      if (this.state === "garage" && this.updateGaragePreview)
        this.updateGaragePreview(dt);
      if (this.state === "dealer" && this.updateDealerPreview)
        this.updateDealerPreview(dt);
      if (this.state === "map") {
        this._mapTimer -= dt;
        if (this._mapTimer <= 0) {
          this._mapTimer = 0.25;
          this.bigmap.draw(
            this.player,
            this.save,
            this._raceState(),
            this.time,
            this.nav,
            this.traffic,
            this.world,
          );
        }
      }
      return;
    }

    if (this.state === "split" || this.state === "splitResults") {
      this._syncClock();
      const splitParkour = this.multi?.splitParkour;
      const parkourActive = !!splitParkour?.active;
      const trafficDriver = parkourActive
        ? splitParkour.activeVehicle
        : this.player;
      const trafficExtra = parkourActive ? null : this._trafficViews();
      this.sky.update(dt, focus, this.cameraObject.position);
      this.world.update(dt, focus, this.sky);
      if (this.traffic && trafficDriver)
        this.traffic.update(dt, trafficDriver, this.sky.night, trafficExtra);
      this._handleCameraKeys();
      this._updateSplitVote(dt);
      if (
        this.state === "split" &&
        (this.input.pressed("Escape") || this._splitOptionsPressed())
      ) {
        if (this.vote && this.vote.isOpen) this.vote.close();
        else this.openPause();
      }
      // A ballot freezes the session: the clocks stop but the world keeps living.
      const frozen = this.voteOpen;
      if (this.multi) {
        const racing = !!(
          this.raceManager &&
          this.raceManager.split &&
          this.raceManager.active
        );
        this.multi.update(dt);
        if (!frozen && !racing && splitParkour?.active) splitParkour.update(dt);
      }
      if (this.raceManager && !(frozen && this.raceManager.split))
        this.raceManager.update(dt);
      if (this.physics) {
        const physicsDriver = parkourActive
          ? splitParkour.activeVehicle
          : this.player;
        const physicsExtra = parkourActive
          ? null
          : this.multi
            ? this.multi.extraVehicles()
            : null;
        this.physics.update(dt, physicsDriver, this.traffic, physicsExtra);
      }
      const inRace =
        this.raceManager && this.raceManager.split && this.raceManager.active;
      if (this.state === "split" && !inRace) this._updateSplitCityPrompt(dt);
      else {
        // A course can grid the crew inside a secured field, so the guards keep
        // working the squares while the route is on screen. Without this the only
        // way out of an airfield race is to wait for the chequered flag.
        this._gateCheckIn(dt, this._checkInDrivers());
        this._hideSplitPrompt();
      }
      this.effects.update(dt);
      return;
    }

    if (this.state === "results") {
      // keep the world alive but the car parked
      this.sky.update(dt, focus, this.cameraObject.position);
      this.world.update(dt, focus, this.sky);
      this.camera.update(dt, this.player, null);
      if (this.raceManager?.onlineSession) {
        this.raceManager.update(dt, { presentation, presentationDt: visualDt });
      }
      // The card already shows the placing; this is the "accept" that leaves the
      // event. The car is parked here, so the pad face buttons are free: Y is the
      // interact button everywhere else and A is the pad's own accept key.
      if (
        this.input.pressed("Enter") ||
        this.input.pressed("NumpadEnter") ||
        this.input.pressed("KeyF") ||
        this.input.pressed("Space")
      ) {
        this.continueAfterRace();
      }
      return;
    }

    // The lobby is drawn over the live world: every driver who joined already
    // sits in a spawned car, so the session keeps running while they ready up.
    if (this.state === "lobby") {
      this._syncClock();
      if (this.splitLobby) this.splitLobby.update(dt);
      this.sky.update(dt, focus, this.cameraObject.position);
      this.world.update(dt, focus, this.sky);
      const staged = !!this.multi && !!this.multi.players.length;
      if (staged) {
        if (this.traffic)
          this.traffic.update(
            dt,
            this.player,
            this.sky.night,
            this._trafficViews(),
          );
        this.player.setNight(this.sky.night);
        this.multi.update(dt);
        if (this.physics) {
          this.physics.update(
            dt,
            this.player,
            this.traffic,
            this.multi.extraVehicles(),
          );
        }
      } else {
        this.camera.updateOrbit(dt);
        if (this.player) this.player.setNight(this.sky.night);
      }
      this.effects.update(dt);
      return;
    }

    // running
    this._syncClock();
    if (present) {
      this.sky.update(visualDt, focus, this.cameraObject.position);
      this.world.update(dt, focus, this.sky, visualDt);
      this.player.setNight(this.sky.night);
    } else {
      this.world.updateSimulation(dt);
    }

    const racing = this.raceManager && this.raceManager.active;
    const onlineParkour = this.onlineParkour?.active;
    let ctrl;
    if (racing) {
      ctrl = this.raceManager.controls(dt);
    } else if (onlineParkour) {
      ctrl = this.onlineParkour.controls();
    } else {
      ctrl = {
        throttle: this.input.throttle,
        brake: this.input.brake,
        steer: this.input.steer,
        handbrake: this.input.handbrake,
        boost: this.input.boost,
      };
    }
    const shiftPulse = this.input.consumeShift();
    ctrl.shiftUp = shiftPulse.up;
    ctrl.shiftDown = shiftPulse.down;
    if (this.debugAuto && !racing) {
      ctrl.throttle = 1;
      ctrl.brake = 0;
      ctrl.steer = this.debugSteer || 0;
    }
    if (!racing && !onlineParkour) this.parkourLock(0, ctrl);

    this._handleCameraKeys();
    if (this.input.pressed("KeyR") && !racing) {
      if (onlineParkour) this.onlineParkour.forfeit();
      else if (this.parkourFor(0)) {
        // Reset during a career tower run ends the attempt. Leaving the run
        // alive kept the timer counting after the car was warped to a road.
        this._clearParkour(0);
        this._syncBarriers();
        this.resetCar();
        this.toast(
          "RUN CANCELLED",
          "Attempt reset",
          "Stop in the bay to start again",
          "",
        );
      } else this.resetCar();
    }
    if (this.input.pressed("KeyM") && !racing && !onlineParkour) this.openMap();
    if (this.input.pressed("Escape")) this.openPause();

    const hit = this.player.update(dt, ctrl, this.world);
    this._lastImpact = hit && hit.impact ? hit.impact : 0;
    if (hit && hit.impact > 5.5) {
      // The view no longer shakes on impact: repeated scrapes stacked into a
      // constant vibration, and the driver asked for a steady camera. The pad
      // still rumbles on a decisive hit.
      if (this.input.padConnected)
        this.input.rumble(
          clamp(hit.impact / 12, 0.3, 1),
          clamp(hit.impact / 20, 0.2, 0.8),
          220,
        );
    }
    if (!racing) this._guardSideBridges();

    if (racing) {
      this.raceManager.update(dt, {
        presentation: present,
        presentationDt: visualDt,
      });
      if (present) {
        // The browser loop drives the chase rig itself on a play frame: it
        // blends the car between fixed ticks and passes the true frame time so
        // the view does not speed up and slow down with the tick schedule.
        if (camera) this.camera.update(visualDt, this.player, null);
        if (this.raceManager.phase === "racing") {
          this.hud.setRaceVisible(true);
          this.hud.setObjective(
            this.raceManager.online
              ? `${this.raceManager.race.name} · ONLINE · ${this.raceManager.lap}/${this.raceManager.race.laps}`
              : `${this.raceManager.race.name} · ${this.raceManager.lap}/${this.raceManager.race.laps}`,
            this.raceManager.distanceToFinish(),
          );
        } else {
          this.hud.setRaceVisible(false);
        }
      }
    } else {
      if (present && camera)
        this.camera.update(visualDt, this.player, this.input);
      if (present) this.hud.setRaceVisible(false);
      if (!onlineParkour) {
        this.handleInteractions(dt);
        if (!this.onlineRoam) {
          this.updateFreeroamChallenges(dt);
          this.updateDriftChain(dt);
          this._updateRedLightBonus(dt);
        }
      }
      if (present && !onlineParkour) this._updateObjective();
    }

    if (!this.raceManager?.online) {
      this.updateFuel(dt);
      this._watchWreck();
    }

    if (this.nav) {
      this.nav.update(dt, this.player, !racing);
      if (this.nav.consumeArrival()) {
        this.audio.unlock();
        // The saved destination is cleared with the arrival, otherwise the next
        // boot reads it as a live route and re-draws guidance to a place the
        // driver already stood in.
        if (!this.raceManager?.online) this.save.nav = null;
        this.toast(
          "DESTINATION REACHED",
          this.nav.label,
          "Route complete",
          "unlock",
        );
      }
      if (present) this.hud.setNav(racing ? null : this.nav.hudState());
    }

    if (this.traffic)
      this._updateTrafficAtDrivingCadence(
        dt,
        this.player,
        this.sky.night,
        null,
        present,
      );
    if (this.physics) {
      const extra = racing
        ? this.raceManager.rivals.map((r) => r.vehicle)
        : null;
      const propImpact = this.physics.update(
        dt,
        this.player,
        this.traffic,
        extra,
      );
      // Street props are pushed aside, not crashed into, so the view never kicks
      // for them. Only walls, buildings and other cars shake the camera.
      if (propImpact > 6 && !racing && this.driftChainOn)
        this._loseDriftChain("HIT THE STREET");
    }
    if (this.onlineParkour?.active && !racing) this.onlineParkour.update(dt);
    else if (this.onlineRoam && !racing) this.onlineRoam.update(dt);
    if (present) {
      this.effects.update(visualDt);
      this.hud.update(visualDt, this.player);
      this._miniAcc = (this._miniAcc || 0) + visualDt;
      if (this._miniAcc >= 0.05) {
        // In split the single-player minimap is hidden and every driver has their
        // own chip, so redrawing it would cost layers nobody can see.
        if (!(this.multi && this.multi.active)) {
          const onlinePeers = this.raceManager?.online
            ? this.raceManager.remotes
                .filter((remote) => remote?.vehicle?.pos)
                .map((remote) => ({
                  pos: remote.vehicle.pos,
                  color: "#ff5b5b",
                }))
            : this.onlineRoam?.active
              ? this.raceManager.remotes
                  .filter((remote) => remote?.vehicle?.pos)
                  .map((remote) => ({
                    pos: remote.vehicle.pos,
                    color: "#25e0ff",
                  }))
              : null;
          this.minimap.draw(
            this._miniAcc,
            this.player,
            this.save,
            this._raceState(),
            this.nav,
            this.traffic,
            this.world,
            onlinePeers,
          );
        }
        this._miniAcc = 0;
      }
      this.audio.update(visualDt, this.player.audioState());
    }

    this.autosaveTimer -= dt;
    if (this.autosaveTimer <= 0) {
      this.autosaveTimer = 20;
      this.autosave();
    }
  }

  _syncClock() {
    // The city lives on the device clock. Only touch the sky when the minute
    // actually changes — the old per-frame setHour rebuilt the sun, sky and
    // lamp state every single frame.
    if (this.debugHour != null) return;
    const d = new Date();
    const minute = d.getHours() * 60 + d.getMinutes();
    if (minute === this._clockMinute) return;
    this._clockMinute = minute;
    this.setHour(
      d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600,
      !this.raceManager?.online,
    );
  }

  // ── online multiplayer ───────────────────────────────────
  openTowerGate(returnPose) {
    if (!this.onlineLobby || !beginTowerEntry(this, returnPose)) return;
    this.audio.init();
    this.audio.setSuspended?.(true);
    this.audio.stopMenuMusic();
    this.menuScreen.classList.add("hidden");
    this.hud.hide();
    this.hud.hidePrompt();
    this.hud.setNav(null);
    if (this.nav) this.nav.setBeaconVisible(false);
    this.state = "menu";
    this.onlineLobby.openGate();
  }

  lockTowerEntry() {
    return lockTowerEntry(this);
  }

  openOnlineLobby() {
    if (!this.onlineLobby) return;
    this.audio.init();
    this.audio.stopMenuMusic();
    this.menuScreen.classList.add("hidden");
    this.hud.hide();
    this.hud.hidePrompt();
    this.hud.setNav(null);
    if (this.nav) this.nav.setBeaconVisible(false);
    this.state = "menu";
    this.onlineLobby.show();
  }

  cancelOnlineLobby() {
    const restored = cancelTowerEntry(this);
    if (!restored) this.stopOnlineSession();
    this.state = "play";
    this.hud.show();
    this.hud.hideResults();
    this.hud.hidePrompt();
    this.hud.setNav(null);
    this.menuScreen.classList.add("hidden");
    this.audio.stopMenuMusic();
    this.audio.setSuspended?.(false);
    this.cameraMode = this.cameraMode === "hood" ? "hood" : "chase";
    this.camera.setMode(this.cameraMode);
    this.camera.snap(this.player);
    this._updateObjective();
  }

  stopOnlineSession() {
    this.onlineParkour?.dispose();
    this.onlineParkour = null;
    if (this.raceManager?.onlineSession) this.raceManager.endOnlineRace();
    this.onlineRoam?.dispose();
    this.onlineRoam = null;
    this.raceManager?.abort();
    if (this._onlineCareer) this.restoreOnlinePlayer();
    this._onlineResults = null;
    this.hud.hideResults();
    this.hud.hideCountdown();
    this.hud.setRaceVisible(false);
    this.hud.setLetterbox(false);
  }

  startOnlineRoam({ resume = false } = {}) {
    const lobby = this.onlineLobby;
    const room = lobby?.room;
    if (
      !room ||
      room.status !== "roam" ||
      !lobby.transport ||
      !this.raceManager
    )
      return false;
    if (this.raceManager.onlineSession) this.raceManager.endOnlineRace();
    if (!this.onlineRoam) this.onlineRoam = new OnlineRoam(this.raceManager);
    const started = this.onlineRoam.start(room, lobby.transport, { resume });
    if (!started) {
      this.audio.deny();
      this.toast("ONLINE SESSION DENIED", "Select a career-owned car");
      return false;
    }
    this._onlineResults = null;
    this.hud.hideResults();
    this.state = "play";
    return true;
  }

  startOnlineParkour(
    event,
    { transport, room, resume = false, ranking = null } = {},
  ) {
    if (!event || !transport || !room || !this.raceManager) return false;
    if (this.onlineParkour?.active) {
      return resume
        ? this.onlineParkour.resync(event, transport, room, ranking)
        : this.onlineParkour.apply(event, ranking);
    }
    this.clearParkourRuns();
    this._resetDriftChain();
    const session = new OnlineParkour(this.raceManager);
    this.onlineParkour = session;
    if (!session.start(event, transport, room, { resume, ranking })) {
      session.dispose();
      this.onlineParkour = null;
      return false;
    }
    this._onlineResults = null;
    this.hud.hideResults();
    this.state = "play";
    this.toast(
      "PARKOUR BRIEFING",
      `${session.course.name}: drive through every gate in order`,
      "Drivers take turns. Only the active driver moves; lowest clean time wins.",
    );
    return true;
  }

  endOnlineParkour({ restoreRoam = false } = {}) {
    this.onlineParkour?.dispose();
    this.onlineParkour = null;
    this.hud.hideResults();
    this.hud.hideCountdown();
    if (restoreRoam) return this.startOnlineRoam({ resume: true });
    return true;
  }

  showOnlineParkourResults(rows) {
    if (!this.onlineParkour?.active || !Array.isArray(rows) || !rows.length)
      return;
    const own = rows.find((row) => row.id === this.driver?.id) || rows[0];
    const result = own.result;
    this.hud.setRaceVisible(false);
    this.hud.setLetterbox(false);
    this.hud.hideCountdown();
    this.hud.showResults({
      position: result.position,
      name: this.onlineParkour.course.name,
      time: result.dnf ? 0 : result.timeMs / 1000,
      payout: 0,
      best: result.dnf ? 0 : result.timeMs / 1000,
      fieldResults: rows,
      unlockName: null,
      isRecord: false,
      canRetry: false,
      dnf: !!result.dnf,
      reason: result.reason,
      kicker: "ONLINE PARKOUR COMPLETE · LOWEST TIME WINS",
    });
    this._onlineResults = rows;
    this.state = "results";
  }

  startOnlineRace(options = {}) {
    const lobby = this.onlineLobby;
    const room = lobby?.room;
    const player = lobby?.player;
    if (!room || room.status !== "racing" || !player || !this.raceManager)
      return false;
    if (!this.onlineRoam) {
      this.onlineRoam = new OnlineRoam(this.raceManager);
      if (!this.onlineRoam.ensureCar(player.carId)) {
        this.onlineRoam.dispose();
        this.onlineRoam = null;
        return false;
      }
    }
    this._resetDriftChain();
    this._onlineResults = [];
    const started = this.raceManager.startOnline(
      room,
      lobby.transport,
      options,
    );
    if (!started) this._onlineResults = null;
    return started;
  }

  showOnlineResults(rows) {
    const room = this.onlineLobby?.room;
    const session = this.raceManager?.onlineSession;
    const resultRows = Array.isArray(rows) ? rows : [];
    if (session) session.applyOfficialResults(resultRows);
    const ranked = session
      ? session.officialResults()
      : resultRows
          .filter((row) => row?.result)
          .map((row) => ({ id: row.id, result: row.result }))
          .sort(
            (a, b) =>
              a.result.position - b.result.position ||
              a.result.timeMs - b.result.timeMs,
          );
    if (!ranked.length) return;
    const source = new Map(
      [...(room?.players || []), ...resultRows].map((row) => [row.id, row]),
    );
    const fieldResults = ranked.map(({ id, result }) => ({
      ...source.get(id),
      id,
      result,
    }));
    const own =
      fieldResults.find((row) => row.id === this.driver?.id) || fieldResults[0];
    if (!own?.result) return;
    const race = RACE_BY_ID[room?.raceId];
    if (!race) return;
    this.hud.setRaceVisible(false);
    this.hud.setLetterbox(false);
    this.hud.hideCountdown();
    this.hud.showResults({
      position: own.result.position,
      name: race.name,
      time: own.result.timeMs / 1000,
      payout: 0,
      best: own.result.bestLapMs / 1000,
      lap: room?.laps,
      laps: room?.laps,
      fieldResults,
      unlockName: null,
      isRecord: false,
      canRetry: false,
      kicker: "ONLINE RACE COMPLETE · OFFICIAL FIELD RESULT",
    });
    this._onlineResults = fieldResults;
    this.state = "results";
  }

  // ── local split-screen ───────────────────────────────────
  openSplitLobby() {
    if (!this.splitLobby) return;
    this.audio.init();
    this.audio.stopMenuMusic();
    this.menuScreen.classList.add("hidden");
    this.hud.hide();
    this.hud.hidePrompt();
    this.hud.setNav(null);
    if (this.nav) this.nav.setBeaconVisible(false);
    this.vote?.close();
    this._hideSplitPrompt();
    this.state = "lobby";
    this.splitLobby.open(this._splitRoster || []);
  }

  cancelSplitLobby() {
    this.splitLobby?.close();
    this._splitRoster = null;
    this.vote?.close();
    this.multi?.stop();
    this.state = "menu";
    this.camera.setMode("orbit");
    this.camera.orbitAround(
      0,
      { x: this.player.pos.x, z: this.player.pos.z },
      9.5,
      2.1,
      0.16,
    );
    this.menuScreen.classList.remove("hidden");
    this.audio.startMenuMusic();
  }

  // Every driver is ready: the lobby cars stay exactly where they are and the
  // session becomes a live city free roam. Races are entered by driving to
  // their start gantry, not from a menu.
  enterSplitCity() {
    if (!this.multi || this.multi.players.length < 2) return;
    this._splitRoster = this.splitLobby
      ? this.splitLobby.roster.map((r) => ({ ...r }))
      : this._splitRoster;
    this._splitCount = this.multi.players.length;
    this.splitLobby?.close();
    this.splitGarage?.closeAll();
    this.vote?.close();
    this._hideSplitPrompt();
    this.state = "split";
    this.hud.hidePrompt();
    this.hud.setNav(null);
    if (this.nav) this.nav.setBeaconVisible(false);
    this.cameraMode = "chase";
    this.camera.setMode("chase");
    this.multi.snapCameras();
    this.audio.ui();
    this._splitFlash("ALL DRIVERS READY · DRIVE TO AN UNLOCKED RACE", 3.2);
  }

  // Sequential local parkour is open to every split driver. It never reads or
  // writes career progress; the coordinator owns the portable event contract.
  startSplitParkour(courseId) {
    const multi = this.multi;
    if (!multi?.active || multi.players.length < 2 || !multi.splitParkour)
      return false;
    this.vote?.close();
    multi.hideSplitResults();
    this.clearParkourRuns();
    this._splitParkourInspectionStates.clear();
    if (!multi.splitParkour.start(courseId)) return false;
    this.splitLobby?.close();
    this._hideSplitPrompt();
    this.hud.hideChallenge();
    this.hud.hideCountdown();
    this.state = "split";
    this.cameraMode = "chase";
    this.camera.setMode("chase");
    multi.snapCameras();
    this.audio.ui();
    const course = multi.splitParkour.course;
    this.toast(
      "PARKOUR BRIEFING",
      `${course?.name || "PARKOUR"}: drive through every gate in order`,
      "Drivers take turns. Only the active driver moves; lowest clean time wins.",
    );
    return true;
  }

  // Races the crew may enter: the starter event is open, and later events open
  // after their career prerequisite is won. Multiplayer does not award career
  // progress, so it must not require the selected event to be won already.
  splitRaceUnlocked(id) {
    const race = RACE_BY_ID[id];
    return (
      !!race &&
      (!race.requires || this.save?.completed?.includes(race.requires))
    );
  }

  startSplitCityRace(raceId) {
    const race = RACE_BY_ID[raceId];
    if (!race || !this.multi || !this.raceManager) return false;
    if (!this.splitRaceUnlocked(raceId)) {
      this.audio.deny();
      this._splitFlash(`${race.name} · LOCKED UNTIL WON IN CAREER`, 2.6);
      return false;
    }
    this.multi?.splitParkour?.stop();
    this._hideSplitPrompt();
    this.vote?.close();
    this.multi.hideSplitResults();
    this.state = "split";
    const players = this.multi.players.map((p) => ({
      name: p.name,
      vehicle: p.vehicle,
    }));
    this.cameraMode = "chase";
    this.camera.setMode("chase");
    this.audio.ui();
    return this.raceManager.startSplit(raceId, {
      players,
      laps: race.laps || 1,
    });
  }

  _showSplitPrompt(text, locked = false) {
    if (!this.splitPromptEl) return;
    if (this.splitPromptText && this.splitPromptText.textContent !== text) {
      this.splitPromptText.textContent = text;
    }
    this.splitPromptEl.classList.toggle("locked", locked);
    this.splitPromptEl.classList.remove("hidden");
  }

  _hideSplitPrompt() {
    this.splitPromptEl?.classList.add("hidden");
  }

  // The other drivers' cars, so traffic stays drawn in their cells too.
  _trafficViews() {
    const m = this.multi;
    return m && m.players.length ? m.extraVehicles() : null;
  }

  _splitFlash(text, seconds = 2.4) {
    this._splitFlashText = text;
    this._splitFlashTime = seconds;
  }

  _updateSplitParkourPrompt(dt, players) {
    if (!players?.length || this.multi?.splitParkour?.active) return null;
    const courses = this.world?.parkourCourses || [];
    let best = null;
    for (const player of players) {
      for (const course of courses) {
        const bay = course.inspection;
        if (!bay) continue;
        const key = `${course.id}:${player.slot}`;
        let state = this._splitParkourInspectionStates.get(key);
        if (!state) {
          state = createParkourInspectionState();
          this._splitParkourInspectionStates.set(key, state);
        }
        const result = updateParkourInspection(
          state,
          { ...bay, courseId: course.id },
          player.vehicle.pos,
          Math.abs(player.vehicle.speedKmh),
          dt,
        );
        const inside =
          player.vehicle.pos.x >= bay.minX &&
          player.vehicle.pos.x <= bay.maxX &&
          player.vehicle.pos.z >= bay.minZ &&
          player.vehicle.pos.z <= bay.maxZ;
        if (!inside) continue;
        if (result.completed) {
          this.startSplitParkour(course.id);
          return { started: true };
        }
        const rank = result.status === "checking" ? 0 : 1;
        if (!best || rank < best.rank) {
          best = { course, player, result, state, rank };
        }
      }
    }
    return best;
  }

  // Free-roam race entry points, one per driver: whoever rolls up to a gantry
  // and interacts puts the whole crew on that grid.
  _updateSplitCityPrompt(dt = 0) {
    this._splitFlashTime = Math.max(0, this._splitFlashTime - dt);
    const splitParkour = this.multi?.splitParkour;
    if (splitParkour?.active) {
      if (splitParkour.phase === "running") {
        this._showSplitPrompt(
          `P${splitParkour.activeSlot + 1} · PARKOUR · R / SELECT RESET · X / B FORFEIT`,
        );
      } else {
        this._hideSplitPrompt();
      }
      return;
    }
    const players = this.multi ? this.multi.players : [];
    // The city garage counter, one per driver. Reading it here rather than in
    // handleInteractions() is the whole of the split path: in this state the
    // shared prompt bar is the only UI, and each panel hangs in its own cell.
    const garageLine = this.splitGarage
      ? this.splitGarage.update(dt, players)
      : "";
    if (this.splitGarage && this.splitGarage.open.size) {
      // A driver at the counter is not reading gantry text, and the buttons
      // their panel consumes are the same ones a race start would use.
      this._hideSplitPrompt();
      return;
    }
    // Every driver works their own security check-in. The leaves are shared, the
    // hold timer is not, and the line on screen names whoever is standing there —
    // the cells have no prompt of their own, so an unnamed countdown would be
    // impossible to tell apart.
    const gate = this._gateCheckIn(
      dt,
      players.map((p) => ({
        pos: p.vehicle.pos,
        speedKmh: Math.abs(p.vehicle.speedKmh),
        slot: p.slot,
        name: p.name,
      })),
    );
    const parkour = this._updateSplitParkourPrompt(dt, players);
    if (parkour?.started) {
      this._hideSplitPrompt();
      return;
    }
    if (parkour) {
      this._splitFlashTime = 0;
      const percent = Math.round((parkour.state.held / 1.5) * 100);
      this._showSplitPrompt(
        parkour.result.status === "checking"
          ? `${parkour.player.name} · CHECKING ${parkour.course.name} · ${percent}%`
          : `${parkour.player.name} · STOP INSIDE THE ${parkour.course.name} BAY`,
      );
      return;
    }
    let found = null;
    for (const p of players) {
      const pos = p.vehicle.pos;
      for (const race of RACES) {
        const d = Math.hypot(pos.x - race.start.x, pos.z - race.start.z);
        if (d > 26) continue;
        if (!found || d < found.d) found = { p, race, d };
      }
    }
    // A live countdown or a "stop in the square" instruction outranks the gantry
    // text; anything weaker — an open gate, a bus-only sign — reads under it.
    if (found && (!gate || gate.rank > 1)) {
      this._splitFlashTime = 0;
      const unlocked = this.splitRaceUnlocked(found.race.id);
      const key = found.p.device === "keyboard" ? "F" : "Y";
      this._showSplitPrompt(
        unlocked
          ? `${found.p.name} · START ${found.race.name} · ${key}`
          : `${found.race.name} · LOCKED — WIN ITS PREREQUISITE IN CAREER`,
        !unlocked,
      );

      const slot = this.multi.padSlotFor(found.p.slot);
      const press =
        found.p.slot === 0
          ? this.input.pressed("KeyF") || !!(slot && slot.vote)
          : !!(slot && slot.vote);
      if (!press) return;
      if (unlocked) this.startSplitCityRace(found.race.id);
      else {
        this.audio.deny();
        this._splitFlash(
          `${found.race.name} · WIN ITS PREREQUISITE IN CAREER FIRST`,
          2.6,
        );
      }
      return;
    }
    if (gate) {
      this._splitFlashTime = 0;
      this._showSplitPrompt(
        gate.rank === 3 ? gate.text : `${gate.name} · ${gate.text}`,
        gate.rank === 3,
      );
      return;
    }
    if (garageLine) {
      this._showSplitPrompt(garageLine);
      return;
    }
    if (this._splitFlashTime > 0) this._showSplitPrompt(this._splitFlashText);
    else this._hideSplitPrompt();
  }

  _updateSplitVote(dt) {
    const v = this.vote;
    if (!v) return;
    // Parkour has its own results and shared free-roam exit; a race ballot must
    // never replace an unfinished or completed sequential event.
    if (this.multi?.splitParkour?.active) {
      if (v.isOpen) v.close();
      return;
    }
    // Ballots open only after a race, never while the field is driving.
    if (this.state === "splitResults" && !v.isOpen) {
      let open = this.input.pressed("KeyV");
      if (!open && this.multi) {
        for (const p of this.multi.players) {
          const s = this.multi.padSlotFor(p.slot);
          if (s && s.vote) {
            open = true;
            break;
          }
        }
      }
      // update() reads the same edge to close the panel, so stop before it runs.
      if (open) {
        v.open();
        return;
      }
    }
    v.update(dt);
  }

  // The winning ballot replaces the finished course with the next one: the
  // same cars, the same pads, the same lap count.
  startVotedRace(raceId) {
    if (!this.multi || !this.raceManager || !RACE_BY_ID[raceId]) return;
    if (!this.splitRaceUnlocked(raceId)) return;
    this.multi.splitParkour?.stop();
    this.multi.hideSplitResults();
    this.state = "split";
    const laps = RACE_BY_ID[raceId].laps || this.raceManager._splitLaps || 1;
    const players = this.multi.players.map((p) => ({
      name: p.name,
      vehicle: p.vehicle,
    }));
    this.raceManager.startSplit(raceId, { players, laps });
  }

  restartSplitRace() {
    if (!this.raceManager || !this.raceManager.split) return;
    this.multi?.splitParkour?.stop();
    this.multi?.hideSplitResults();
    this.state = "split";
    this.raceManager.restartSplit();
  }

  splitRematch() {
    this.restartSplitRace();
  }

  splitFreeRoam() {
    this.vote?.close();
    this.multi?.splitParkour?.stop();
    this.multi?.hideSplitResults();
    if (this.raceManager?.split) this.raceManager.endSplit();
    this.state = "split";
    this.hud.hideCountdown();
    this.cameraMode = "chase";
    this.camera.setMode("chase");
    this.multi?.snapCameras();
  }

  endLocalMulti() {
    this.vote?.close();
    this._hideSplitPrompt();
    if (this.raceManager?.split) this.raceManager.endSplit();
    if (this.multi) this.multi.stop();
    this.state = "menu";
    this.hud.hide();
    this.hud.hidePrompt();
    this.pauseScreen.classList.add("hidden");
    this.camera.setMode("orbit");
    this.camera.orbitAround(
      0,
      { x: this.player.pos.x, z: this.player.pos.z },
      9.5,
      2.1,
      0.16,
    );
    this.menuScreen.classList.remove("hidden");
    this.audio.startMenuMusic();
  }

  _raceState() {
    const rm = this.raceManager;
    if (!rm || !rm.active || !rm.route || rm.route.length < 2) return null;
    return {
      route: rm.route,
      closed: rm.closedLoop,
      start: rm.race ? rm.race.start : null,
      finish: rm.finish,
      rivals: rm.rivals.map((r) => ({ pos: r.vehicle.pos })),
    };
  }

  _handleCameraKeys() {
    // In split-screen the pads belong to drivers, not to P1's camera: only the
    // keyboard can change views while a local session is running.
    const padLocked = !!(this.multi && this.multi.active);
    const pressed = (code) =>
      padLocked ? this.input.edge.has(code) : this.input.pressed(code);
    const cameras = [
      ["chase", "CHASE VIEW", "Digit1"],
      ["hood", "BONNET VIEW", "Digit2"],
      ["cockpit", "COCKPIT VIEW", "Digit3"],
      ["left", "LEFT CAMERA", "Digit4"],
      ["right", "RIGHT CAMERA", "Digit5"],
      ["rear", "REAR CAMERA", "Digit6"],
    ];
    for (const [mode, label, code] of cameras) {
      if (pressed(code)) {
        if (this.cameraMode !== mode) {
          this.cameraMode = mode;
          this.camera.setMode(mode);
          this.toast("CAMERA", label);
        }
        return;
      }
    }
    if (pressed("KeyC")) {
      const i = cameras.findIndex((c) => c[0] === this.cameraMode);
      const next = cameras[(i + 1) % cameras.length];
      this.cameraMode = next[0];
      this.camera.setMode(next[0]);
      this.toast("CAMERA", next[1]);
    }
  }

  // Options / Menu on any claimed split pad opens the pause menu.
  _splitOptionsPressed() {
    if (!this.multi) return false;
    for (const p of this.multi.players) {
      const s = this.multi.padSlotFor(p.slot);
      if (s && s.start) return true;
    }
    return false;
  }

  // ── interactions ──────────────────────────────────────────
  // Airfield and terminal security gates. A driver stops in one of the painted
  // squares, holds still, and the guard clears them through — the same procedure
  // on the way out. The sign at each mouth reads HOLD 2 S, so the timer has to be
  // two seconds: a shorter hold contradicted the one instruction painted where
  // the car is standing, and the percentage readout ran out before the driver
  // believed it.
  //
  // Every driver in the session is timed separately (`g.holds` is per slot) but
  // the leaves are one physical gate: whoever completes the hold opens it for the
  // whole crew, and it stays retracted while any of them is still going through,
  // so P1 pulling away cannot slam it on P2.
  _gateCheckIn(dt, drivers) {
    const gates = this.world && this.world.airfieldGates;
    if (!gates || !gates.length) return null;
    const CHECK_IN = 2;
    let best = null;
    // Lower rank wins a shared prompt: a live percentage beats an instruction,
    // which beats a description of the gate.
    const offer = (rank, text, name) => {
      if (!best || rank < best.rank) best = { rank, text, name };
    };
    for (const g of gates) {
      if (!g.holds) g.holds = [];
      let near = 0;
      let cleared = false;
      for (const d of drivers) {
        const dGate = Math.hypot(d.pos.x - g.x, d.pos.z - g.z);
        if (dGate < 26) near++;
        if (g.busOnly) {
          // The terminal's own gate. It opens for the fleet on the timetable and
          // for nothing else, so there is no check-in to clear here — the collider
          // behind the leaves never comes off, whichever way they are standing.
          if (dGate < 22) offer(3, "BUS GATE · AUTHORISED BUSES ONLY", d.name);
          continue;
        }
        if (g.open) {
          g.holds[d.slot] = 0;
          if (dGate < 18) offer(2, `${g.name} · GATE OPEN`, d.name);
          continue;
        }
        const dOut = Math.hypot(d.pos.x - g.outside.x, d.pos.z - g.outside.z);
        const dIn = Math.hypot(d.pos.x - g.inside.x, d.pos.z - g.inside.z);
        const atStop = Math.min(dOut, dIn) < 6.5;
        if (atStop && d.speedKmh < 7) {
          const held = (g.holds[d.slot] || 0) + dt;
          g.holds[d.slot] = held;
          if (held >= CHECK_IN) {
            g.holds[d.slot] = 0;
            cleared = true;
          } else
            offer(
              0,
              `SECURITY CHECK · ${Math.round((held / CHECK_IN) * 100)}%`,
              d.name,
            );
        } else {
          g.holds[d.slot] = Math.max(0, (g.holds[d.slot] || 0) - dt * 2);
          if (atStop) offer(1, "STOP IN THE SQUARE · SECURITY CHECK", d.name);
          else if (dOut < 18) offer(2, `${g.name} · GATE CLOSED`, d.name);
        }
      }
      if (cleared) {
        g.open = true;
        this.audio.ui();
        this.toast("SECURITY CLEARED", g.name, "GATE OPENING");
      }
      // Drive further than 26 m and the check-in is spent, for everyone.
      if (g.open && near === 0) g.open = false;
    }
    return best;
  }

  // The crew as the gate logic wants to see them: where they are, how fast, and
  // which hold timer is theirs.
  _checkInDrivers() {
    if (!this.multi || !this.multi.players.length) {
      return [
        {
          pos: this.player.pos,
          speedKmh: Math.abs(this.player.speedKmh),
          slot: 0,
          name: "YOU",
        },
      ];
    }
    return this.multi.players.map((p) => ({
      pos: p.vehicle.pos,
      speedKmh: Math.abs(p.vehicle.speedKmh),
      slot: p.slot,
      name: p.name,
    }));
  }

  _parkourInspectionBayFor(course, bay, position) {
    if (course?.id !== "jump") return bay;
    const start = course.start;
    if (!start || !position) return bay;
    const approach = 22;
    if (
      Math.hypot(position.x - start.x, position.z - start.z) > approach
    )
      return bay;
    // The physical bay still funnels the car into Skyline Tower, but the start
    // line's approach is intentionally forgiving so a driver stopped just
    // outside the painted rectangle can complete the safety check and begin.
    return {
      ...bay,
      minX: Math.min(bay.minX, start.x - approach),
      maxX: Math.max(bay.maxX, start.x + approach),
      minZ: Math.min(bay.minZ, start.z - approach),
      maxZ: Math.max(bay.maxZ, start.z + approach),
    };
  }

  _updateParkourInspection(dt, course, position, speedKmh) {
    const bay = course.inspection;
    if (!bay) return "idle";
    const activeBay = this._parkourInspectionBayFor(course, bay, position);
    let state = this._parkourInspectionStates.get(course.id);
    if (!state) {
      state = createParkourInspectionState();
      this._parkourInspectionStates.set(course.id, state);
    }
    const result = updateParkourInspection(
      state,
      { ...activeBay, courseId: course.id },
      position,
      speedKmh,
      dt,
    );
    if (result.completed) {
      bay.open = true;
      this.audio.ui();
      this.toast("VEHICLE CLEARED", course.name, "STARTING CHALLENGE");
      if (this.onlineRoam && this.raceManager?.phase === "idle") {
        this.onlineLobby?.requestParkour(course.id);
      } else if (this.multi?.active && this.multi.players.length >= 2) {
        this.startSplitParkour(course.id);
      } else {
        this._parkourInspectionCareerStart = course.id;
      }
    }
    return result.status;
  }

  handleInteractions(dt = 0) {
    const p = this.player.pos;
    const onlineRoam = !!this.onlineRoam && this.raceManager?.phase === "idle";
    const denyCareerAction = () => {
      this.audio.deny();
      this.toast(
        "CAREER ACTION UNAVAILABLE",
        "Garage, dealer and fuel progress stay unchanged online",
      );
    };
    let prompt = null;
    let action = null;
    this._nearRace = null;
    this._nearGarage = false;
    this._nearDealer = false;
    this._nearFuel = null;

    const dGarage = Math.hypot(p.x - GARAGE.zone.x, p.z - GARAGE.zone.z);
    if (dGarage < GARAGE.zone.r + 5) {
      this._nearGarage = true;
      if (!onlineRoam) this.save.visitedGarage = true;
      prompt = onlineRoam
        ? "Garage services unavailable online"
        : "Enter APEX GARAGE";
      action = onlineRoam ? denyCareerAction : () => this.openGarage();
    }
    const dDealer = Math.hypot(p.x - DEALER.zone.x, p.z - DEALER.zone.z);
    if (dDealer < DEALER.zone.r + 5) {
      this._nearDealer = true;
      prompt = onlineRoam ? "Dealer unavailable online" : "Browse APEX MOTORS";
      action = onlineRoam ? denyCareerAction : () => this.openDealer();
    }

    const fuelStop = this._nearFuelStop();
    if (fuelStop) {
      this._nearFuel = fuelStop;
      prompt = onlineRoam
        ? `Fuel station unavailable online · ${fuelStop.name}`
        : `Buy fuel at ${fuelStop.name}`;
      action = onlineRoam ? denyCareerAction : () => this.fillUp();
    }

    // APEX AUTO STYLE sells wheels and lights through the garage style tab
    if (Math.hypot(p.x + 160, p.z - 496) < 24) {
      prompt = onlineRoam
        ? "Style shop unavailable online"
        : "Shop at APEX AUTO STYLE";
      action = onlineRoam ? denyCareerAction : () => this.openAccessories();
    }

    const garages = this.world && this.world.garageStops;
    if (garages) {
      for (const g of garages) {
        if (Math.hypot(p.x - g.x, p.z - g.z) < g.radius + 4) {
          prompt = onlineRoam
            ? `Garage unavailable online · ${g.name}`
            : `Enter ${g.name}`;
          action = onlineRoam ? denyCareerAction : () => this.openGarage();
          break;
        }
      }
    }

    for (const race of RACES) {
      const d = Math.hypot(p.x - race.start.x, p.z - race.start.z);
      if (d < 26) {
        const unlocked =
          !race.requires || this.save.completed.includes(race.requires);
        const won = this.save.completed.includes(race.id);
        if (prompt && d > 16) continue;
        this._nearRace = race;
        if (onlineRoam) {
          const cleared =
            !race.requires || this.save.completed.includes(race.requires);
          const host = this.onlineLobby?.player?.number === 1;
          prompt = !cleared
            ? `Clear ${RACE_BY_ID[race.requires]?.name || "the previous event"} in career first`
            : host
              ? `Request online race · ${race.name} · ${race.laps} LAP${race.laps === 1 ? "" : "S"}`
              : `Player 1 can start ${race.name}`;
          action = () => this.onlineLobby?.requestRace(race.id);
        } else if (unlocked) {
          prompt = `${won ? "Re-run" : "Start"} ${race.name}`;
          action = () => this.startRace(race.id);
        } else {
          const req = RACE_BY_ID[race.requires];
          prompt = `Locked — win ${req ? req.name : "previous event"}`;
          action = () => {
            this.audio.deny();
            this.toast(
              "LOCKED",
              req ? `Win ${req.name} first` : "Win earlier events first",
            );
          };
        }
        break;
      }
    }

    // Local eligibility remains !onlineRoam with this.multi?.active and a full
    // roster; the shared inspection path below also handles online and career.
    // The old “Start local parkour” action is now invoked automatically after
    // the vehicle inspection rather than from the approach prompt.
    if (!this.parkourBusy()) {
      for (const course of this.world?.parkourCourses || []) {
        const bay = course.inspection;
        if (!bay) continue;
        const status = this._updateParkourInspection(
          dt,
          course,
          p,
          Math.abs(this.player.speedKmh),
        );
        const activeBay = this._parkourInspectionBayFor(course, bay, p);
        const inside =
          p.x >= activeBay.minX &&
          p.x <= activeBay.maxX &&
          p.z >= activeBay.minZ &&
          p.z <= activeBay.maxZ;
        if (!inside || (prompt && status === "idle")) continue;
        if (status === "checking") {
          const state = this._parkourInspectionStates.get(course.id);
          prompt = `CHECKING VEHICLE · ${Math.round((state.held / 1.5) * 100)}%`;
        } else if (status === "waiting") {
          prompt = "STOP INSIDE THE INSPECTION BAY";
        } else if (status === "complete") {
          prompt = `${course.name} · DOOR OPENING`;
        }
        break;
      }
    }

    // Airfield security gates: stop in the painted square, hold for a moment,
    // and the guard clears the car through. Same procedure on the way out.
    const gate = this._gateCheckIn(dt, [
      { pos: p, speedKmh: Math.abs(this.player.speedKmh), slot: 0 },
    ]);
    if (!prompt && gate) prompt = gate.text;

    if (prompt) {
      this.hud.showPrompt(prompt);
      if (this.input.pressed("KeyF") && action) action();
    } else {
      this.hud.hidePrompt();
    }
  }

  _updateObjective() {
    if (this.onlineRoam && this.raceManager?.phase === "idle") {
      this.objective = "SHARED FREE ROAM · APEX TOWER";
      this.hud.setObjective(this.objective);
      return;
    }
    const p = this.player.pos;
    let best = null;
    if (!this.save.visitedGarage) {
      best = {
        name: "Reach the APEX GARAGE",
        x: GARAGE.zone.x,
        z: GARAGE.zone.z,
      };
    } else {
      for (const race of RACES) {
        const unlocked =
          !race.requires || this.save.completed.includes(race.requires);
        if (!unlocked || this.save.completed.includes(race.id)) continue;
        const d = Math.hypot(p.x - race.start.x, p.z - race.start.z);
        if (!best || d < best.d)
          best = { name: race.name, x: race.start.x, z: race.start.z, d };
      }
      if (!best)
        best = {
          name: "Free roam — visit APEX MOTORS",
          x: DEALER.zone.x,
          z: DEALER.zone.z,
        };
    }
    const d = Math.hypot(p.x - best.x, p.z - best.z);
    if (
      this.objective !== best.name ||
      Math.abs((this._objDist || 0) - d) > 1
    ) {
      this.objective = best.name;
      this._objDist = d;
      this.hud.setObjective(best.name, d);
    }
  }

  updateFreeroamChallenges(dt) {
    this._updateSpeedRecord();
    if (this._updateParkour(dt, this.player, 0)) return;

    const p = this.player.pos;
    const speed = this.player.speedKmh;

    let trap = null;
    for (const t of SPEED_TRAPS) {
      const d = Math.hypot(p.x - t.x, p.z - t.z);
      if (d < 70 && speed > 80) {
        trap = t;
        break;
      }
    }
    if (trap) {
      if (this.activeTrap !== trap) {
        this.activeTrap = trap;
        this.hud.setChallenge(
          trap.name,
          Math.round(speed),
          trap.target,
          "KM/H",
        );
        this.hud.challengeTarget.textContent = `/ ${trap.target} KM/H`;
        if (this.hud.challengeHint)
          this.hud.challengeHint.textContent = "Floor it through the trap";
      } else {
        this.hud.setChallenge(trap.name, Math.round(speed), trap.target);
        this.hud.challengeTarget.textContent = `/ ${trap.target} KM/H`;
      }
      if (
        speed >= trap.target &&
        !(this.save.trapBest[trap.id] >= trap.target)
      ) {
        this.save.trapBest[trap.id] = Math.round(speed);
        this.addMoney(
          this.scaledReward(trap.reward),
          `${trap.name} · ${Math.round(speed)} km/h`,
        );
        this.toast(
          "SPEED TRAP CLEARED",
          trap.name,
          `${Math.round(speed)} KM/H`,
          "unlock",
        );
        this.hud.hideChallenge();
        this.activeTrap = null;
        this.autosave();
      }
    } else if (this.activeTrap) {
      this.activeTrap = null;
      this.hud.hideChallenge();
    }

    let driftZone = null;
    for (const z of DRIFT_ZONES) {
      const d = Math.hypot(p.x - z.x, p.z - z.z);
      if (d < z.radius && speed > 25) {
        driftZone = z;
        break;
      }
    }
    if (driftZone) {
      if (this.activeDrift !== driftZone) {
        this.activeDrift = driftZone;
        this.driftScore = 0;
        this.toast(
          "DRIFT ZONE",
          driftZone.name,
          this._kb(
            "Hold SPACE and slide to score",
            "Hold {a} and slide to score",
          ),
          "",
        );
        if (this.hud.challengeHint)
          this.hud.challengeHint.textContent =
            "Release throttle and drift to score";
      }
      const slip = this.player.wheelSlip;
      if (slip > 0.25) {
        this.driftScore += speed * slip * dt * 9;
      }
      this.hud.setChallenge(
        driftZone.name,
        Math.round(this.driftScore),
        driftZone.target,
      );
      this.hud.challengeTarget.textContent = `/ ${formatMoney(driftZone.target)} PTS`;
      if (
        this.driftScore >= driftZone.target &&
        !(this.save.driftBest[driftZone.id] >= driftZone.target)
      ) {
        this.save.driftBest[driftZone.id] = Math.round(this.driftScore);
        this.addMoney(
          this.scaledReward(driftZone.reward),
          `${driftZone.name} · ${Math.round(this.driftScore)} pts`,
        );
        this.toast(
          "DRIFT ZONE CLEARED",
          driftZone.name,
          `${Math.round(this.driftScore)} PTS`,
          "unlock",
        );
        this.hud.hideChallenge();
        this.activeDrift = null;
        this.driftScore = 0;
        this.autosave();
      }
    } else if (this.activeDrift) {
      this.activeDrift = null;
      this.driftScore = 0;
      this.hud.hideChallenge();
    }
  }

  // ── red-light etiquette reward ────────────────────────────
  // Wait a couple of seconds at a red light, then pull away on green for a
  // small cash bonus. Paying is capped per junction so it cannot be farmed.
  _updateRedLightBonus(dt) {
    const p = this.player;
    if (!p || !this.world || !this.world.signalAt) return;
    const sig = this.world.signalAt(
      p.pos.x,
      p.pos.z,
      Math.sin(p.yaw),
      Math.cos(p.yaw),
    );
    const wait = this._lightWait || (this._lightWait = { key: "", t: 0 });
    if (!sig || sig.dist > 16) {
      wait.key = "";
      wait.t = 0;
      return;
    }
    const key = `${sig.x}:${sig.z}`;
    if (wait.key !== key) {
      wait.key = key;
      wait.t = 0;
    }
    const stopped = p.speedKmh < 4;
    if (sig.state === "red" || sig.state === "amber") {
      if (stopped) wait.t += dt;
      return;
    }
    if (sig.state !== "green" || wait.t < 1.8) return;
    wait.t = 0;
    this._lightPaid = this._lightPaid || new Map();
    const last = this._lightPaid.get(key) || -1e9;
    if (this.time - last < 60) return;
    this._lightPaid.set(key, this.time);
    this.addMoney(this.scaledReward(180), "WAITED FOR THE GREEN LIGHT");
  }

  // ── persistent top-speed record ───────────────────────────
  _updateSpeedRecord() {
    const kmh = this.player.speedKmh;
    if (kmh < 60) return;
    const rec = this.save.speedRecord || 0;
    if (kmh <= rec) return;
    const oldMilestone = Math.floor(rec / 10);
    this.save.speedRecord = Math.round(kmh * 10) / 10;
    // Only pay at each 10 km/h step so the counter cannot be farmed by a
    // single km/h shaving off the previous best.
    if (Math.floor(kmh / 10) > oldMilestone && kmh >= 100) {
      const shown = Math.round(kmh);
      this.addMoney(this.scaledReward(400), `TOP SPEED · ${shown} KM/H`);
      this.toast(
        "NEW TOP SPEED",
        `${shown} KM/H`,
        "Personal best in free roam",
        "unlock",
      );
    }
  }

  // ── parkour courses ───────────────────────────────────────
  // One attempt per driver: 'count' holds the car behind the barrier through
  // 3-2-1, 'run' is the timed climb. Leaving the course abandons the attempt so
  // the clock always restarts from zero when the driver comes back.
  parkourFor(slot) {
    const runs = this._pkRuns;
    return (runs && runs[slot]) || null;
  }

  parkourBusy() {
    if (this.onlineParkour?.active) return true;
    if (this.multi?.splitParkour?.active) return true;
    const runs = this._pkRuns || [];
    for (let i = 0; i < runs.length; i++) if (runs[i]) return true;
    return false;
  }

  // The countdown is a start gate: throttle is dead until it fires, but the
  // driver can still set the wheel angle while waiting.
  parkourLock(slot, ctrl) {
    const run = this.parkourFor(slot);
    if (!run || run.phase === "run") return ctrl;
    ctrl.throttle = 0;
    ctrl.brake = 0;
    ctrl.handbrake = false;
    ctrl.boost = false;
    ctrl.shiftUp = false;
    ctrl.shiftDown = false;
    return ctrl;
  }

  _setBarrier(course, open) {
    if (!course.barrier) return;
    if (course._open === open) return;
    course._open = open;
    if (open) this.world.removeCollider(course.barrier);
    else this.world.addCollider(course.barrier);
    if (course.barrierMesh) course.barrierMesh.visible = !open;
  }

  // The bar only drops once someone is actually on the course, so it can never
  // close behind a car still climbing the spiral.
  _syncBarriers() {
    const courses = this.world && this.world.parkourCourses;
    if (!courses) return;
    const runs = this._pkRuns || [];
    for (const c of courses) {
      let inside = false;
      for (let i = 0; i < runs.length; i++) {
        const r = runs[i];
        if (r && r.course === c && r.phase === "run") {
          inside = true;
          break;
        }
      }
      this._setBarrier(c, inside);
    }
  }

  _clearParkour(slot) {
    const run = this.parkourFor(slot);
    if (!run) return;
    this._pkRuns[slot] = null;
    // Return the inspection bay to its approach state: its exit door lifts when
    // the run starts and must be lowered again, otherwise the re-armed barrier
    // sits behind a door mesh that still looks open.
    const bay = run.course?.inspection;
    if (bay) {
      bay.exitOpen = false;
      bay.open = false;
    }
    if (slot === 0) {
      this._parkourInspectionCareerStart = null;
      this._pkReadyShown = false;
      this.hud.hideChallenge();
      this.hud.hideCountdown();
    }
  }

  clearParkourRuns() {
    const runs = this._pkRuns || (this._pkRuns = []);
    for (let i = 0; i < runs.length; i++) this._clearParkour(i);
    this._syncBarriers();
  }

  _updateParkour(dt, driver, slot) {
    const world = this.world;
    const courses = world && world.parkourCourses;
    if (!courses || !courses.length) return false;
    if (!this._pkRuns) this._pkRuns = [];
    const runs = this._pkRuns;
    const run = runs[slot] || null;
    const hud = slot === 0 ? this.hud : null;
    const pos = driver.pos;
    // Vehicle height lives on `driver.y`; `pos` is the ground-plane vector and
    // its y stays 0, so every climb check has to read the scalar.
    const alt = driver.y || 0;

    if (!run) {
      let showing = false;
      // Y / triangle / Enter arms the course: the car is placed at the line
      // facing the tower and the countdown starts, so nobody has to creep off
      // the throttle into a 16 m circle just to get going.
      const autoStart =
        slot === 0 ? this._parkourInspectionCareerStart : null;
      for (const c of courses) {
        const courseAutoStart = autoStart === c.id;
        const asked =
          slot === 0 &&
          (courseAutoStart ||
            this.input.pressed("KeyF") ||
            this.input.pressed("Enter"));
        const start = c.start;
        const dist = Math.hypot(pos.x - start.x, pos.z - start.z);
        const level = Math.abs(alt - (start.y || 0)) < 6;
        if (dist < 130 && !this._courseTips[c.id]) {
          this._courseTips[c.id] = true;
          this.toast(
            c.name,
            c.tip,
            this._kb("ENTER starts the climb", "{y} starts the climb"),
            "unlock",
          );
        }
        if (
          asked &&
          dist < 60 &&
          level &&
          !(slot === 0 && this.raceManager.active)
        ) {
          driver.setPose(start.x, start.z, c.face || 0);
          driver.vLong = 0;
          driver.vLat = 0;
          driver.yawRate = 0;
          if (slot === 0) {
            this.camera.snap(driver);
            this.hud.hidePrompt();
          }
          this._pkReadyShown = false;
          runs[slot] = {
            course: c,
            phase: "count",
            count: 3,
            step: 0,
            t: 0,
            limit: c.limit,
            gate: 0,
            go: 0,
          };
          if (courseAutoStart) this._parkourInspectionCareerStart = null;
          if (hud) hud.showCountdown(3);
          this.audio.countdown(false);
          this._syncBarriers();
          return true;
        }
        if (hud && dist < 46 && level) {
          showing = true;
          hud.challenge.classList.remove("hidden");
          hud.challengeTitle.textContent = c.name;
          hud.challengeScore.textContent = "READY";
          hud.challengeTarget.textContent = this._kb(
            "ENTER OR F TO CLIMB",
            "{y} TO CLIMB",
          );
          hud.challengeFill.style.width = "0%";
          if (hud.challengeHint) hud.challengeHint.textContent = c.hint;
        }
      }
      // The READY panel is repainted for every frame the car stands near a start
      // line, and nothing else ever takes it down: the speed-trap and drift-zone
      // branches below only hide it when they were the ones that raised it, and
      // while this panel was up they did not run at all. So the falling edge is
      // this function's job.
      if (showing) this._pkReadyShown = true;
      else if (this._pkReadyShown) {
        this._pkReadyShown = false;
        if (hud) hud.hideChallenge();
      }
      this._syncBarriers();
      return showing;
    }

    const c = run.course;
    const gates = c.gates;

    if (run.phase === "count") {
      const away =
        Math.hypot(pos.x - c.start.x, pos.z - c.start.z) > 30 ||
        Math.abs(alt - (c.start.y || 0)) > 9;
      if (away) {
        this._clearParkour(slot);
        this._syncBarriers();
        return false;
      }
      if (hud) hud.hideChallenge();
      run.step += dt;
      if (run.step < PARKOUR_COUNT_STEP) return true;
      run.step = 0;
      run.count--;
      if (run.count > 0) {
        if (hud) hud.showCountdown(run.count);
        this.audio.countdown(false);
        return true;
      }
      run.phase = "run";
      run.go = 1.1;
      // The inspection bay behaves like a garage airlock: the street-side
      // door is already open, but the exit door stays shut through 3-2-1 and
      // lifts only when the run actually starts.
      const inspectionBay = (this.world.parkourCourses || []).find(
        (course) => course.id === c.id,
      )?.inspection;
      if (inspectionBay) {
        inspectionBay.exitOpen = true;
        inspectionBay.open = true;
      }
      if (hud) {
        hud.showGo();
        hud.challenge.classList.remove("hidden");
      }
      this.audio.countdown(true);
      this.toast(
        c.name,
        "Run started",
        `Top of the tower in ${c.limit} s`,
        "unlock",
      );
      this._syncBarriers();
      return true;
    }

    if (run.go > 0) {
      run.go -= dt;
      if (run.go <= 0 && hud) hud.hideCountdown();
    }

    // No intermediate checks any more: the run is over when the car stands on
    // the top deck, which is the last point of the course.
    const goal = gates[gates.length - 1];
    let nearest = Infinity;
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i];
      const d = Math.hypot(pos.x - g.x, alt - (g.y || 0), pos.z - g.z);
      if (d < nearest) nearest = d;
    }
    // A run that wanders off the course is dropped rather than left to expire:
    // the timer disappears and the barrier re-arms for the next attempt.
    if (nearest > 150) {
      this._clearParkour(slot);
      this.toast(
        `${c.name} ABANDONED`,
        "Left the course",
        "Start again from the barrier",
        "",
      );
      this._syncBarriers();
      return false;
    }

    run.t += dt;
    const remaining = run.limit - run.t;
    if (remaining <= 0) {
      this.toast(
        `${c.name} FAILED`,
        "Out of time",
        "Reach the top before the clock empties",
        "",
      );
      this._clearParkour(slot);
      this._syncBarriers();
      return true;
    }

    const toGoal = Math.hypot(
      pos.x - goal.x,
      alt - (goal.y || 0),
      pos.z - goal.z,
    );
    if (parkourGateReached(c, gates.length - 1, pos.x, alt, pos.z, 12)) {
      const time = run.t;
      const prev = this.save[c.bestKey] || 0;
      const record = !prev || time < prev;
      if (record) this.save[c.bestKey] = Math.round(time * 100) / 100;
      if (this.portalParkour) this.portalParkour(time, c.id);
      this.addMoney(
        this.scaledReward(c.reward),
        `${c.name} · ${time.toFixed(2)} s`,
      );
      this.toast(
        c.finish,
        `${time.toFixed(2)} S`,
        record ? "NEW COURSE RECORD" : `BEST ${prev.toFixed(2)} S`,
        "unlock",
      );
      this._clearParkour(slot);
      this._syncBarriers();
      // The prize is collected, so the climb is over — and the roof it was
      // collected on is forty storeys of nothing around it. Rather than leave
      // the car parked on a helipad it can only fall off, drop it back on the
      // street the tower stands on, engine off, ready for the next run.
      const kerb = this.world.findNearestRoad(pos.x, pos.z);
      if (kerb) {
        driver.setPose(kerb.x, kerb.z, kerb.yaw);
        driver.vLong = 0;
        driver.vLat = 0;
        driver.yawRate = 0;
        if (slot === 0) this.camera.snap(driver);
      }
      this.autosave();
      return true;
    }

    if (hud) {
      hud.challenge.classList.remove("hidden");
      hud.challengeTitle.textContent = c.name;
      hud.challengeScore.textContent = `${remaining.toFixed(2)} s`;
      hud.challengeTarget.textContent = `${Math.round(toGoal)} M TO THE TOP`;
      hud.challengeFill.style.width = `${clamp(remaining / run.limit, 0, 1) * 100}%`;
      if (hud.challengeHint) hud.challengeHint.textContent = c.hint;
    }
    this._syncBarriers();
    return true;
  }

  // ── drift chain (Heat-style free-roam scoring) ────────────
  updateDriftChain(dt) {
    const p = this.player;
    const speed = p.speedKmh;
    const sliding = p.driftBlend > 0.15 && speed > 30 && p.wheelSlip > 0.22;

    if (this.driftChainOn && this._lastImpact > 3) {
      this._loseDriftChain("WRECKED THE CHAIN");
      return;
    }

    if (sliding) {
      this.driftChainIdle = 0;
      if (!this.driftChainOn) {
        this.driftChainOn = true;
        this.driftChainPts = 0;
        this.driftChainTime = 0;
        this.driftChainMult = 1;
      }
      this.driftChainTime += dt;
      this.driftChainMult = Math.min(
        5,
        1 + Math.floor(this.driftChainTime / 2.2),
      );
      this.driftChainPts +=
        speed * p.wheelSlip * 8.5 * dt * this.driftChainMult;
      this.hud.setDriftCombo({
        points: Math.round(this.driftChainPts),
        mult: this.driftChainMult,
      });
    } else if (this.driftChainOn) {
      this.driftChainIdle += dt;
      if (this.driftChainIdle > 0.65) this._bankDriftChain();
    }
  }

  _bankDriftChain() {
    const pts = Math.round(this.driftChainPts);
    this._resetDriftChain();
    if (pts < 250) return;
    const best = this.save.driftBest.chain || 0;
    if (pts > best) {
      this.save.driftBest.chain = pts;
      const bonus = Math.max(50, Math.round(pts / 40));
      this.addMoney(
        this.scaledReward(bonus),
        `DRIFT RECORD · ${formatMoney(pts)} PTS`,
      );
    } else {
      this.toast(
        "DRIFT BANKED",
        `${formatMoney(pts)} PTS`,
        `BEST ${formatMoney(best)}`,
        "",
      );
    }
  }

  _loseDriftChain(reason) {
    const pts = Math.round(this.driftChainPts);
    this._resetDriftChain();
    if (pts >= 250)
      this.toast("DRIFT LOST", `${formatMoney(pts)} PTS`, reason, "");
  }

  _resetDriftChain() {
    this.driftChainOn = false;
    this.driftChainPts = 0;
    this.driftChainTime = 0;
    this.driftChainIdle = 0;
    this.hud.setDriftCombo(null);
  }

  updateFuel(dt) {
    const p = this.player;
    if (!p) return;
    if (p.fuel <= 0.001) {
      if (!this._fuelOut) {
        this._fuelOut = true;
        this._fuelTimer = 0;
        this.audio.deny();
        this.toast(
          "OUT OF FUEL",
          "Engine stalled",
          "Roadside delivery in 6s",
          "",
        );
      } else {
        this._fuelTimer += dt;
        if (this._fuelTimer >= 6) this.refuel(true);
      }
    } else if (this._fuelOut) {
      this._fuelOut = false;
      this._fuelTimer = 0;
    }
  }

  refuel(roadside = false) {
    const p = this.player;
    if (!p) return;
    if (roadside) {
      const pay = Math.min(600, Math.max(0, this.save.money));
      this.save.money -= pay;
      this.hud.setMoney(this.save.money);
      if (pay > 0) {
        this.toast(
          "ROADSIDE REFUEL",
          "Tank filled",
          `-$${formatMoney(pay)}`,
          "money",
        );
      } else {
        this.toast("EMERGENCY FUEL", "Tank filled", "On the house", "unlock");
      }
    }
    p.fuel = p.fuelCapacity;
    this._fuelOut = false;
    this._fuelTimer = 0;
    this.syncPlayerFuel();
    writeSave(this.save);
  }

  // The nearest pump island, if the car is standing on a station apron.
  // Zero condition locks the gearbox and the slide until the car is repaired.
  // The player has to be told, because the inputs simply stop answering.
  _watchWreck() {
    const dead = (this.player.damage || 0) >= 100;
    if (this._wasWrecked === dead) return;
    const known = this._wasWrecked !== undefined;
    this._wasWrecked = dead;
    if (dead) {
      this.audio.deny();
      this.toast(
        "LIMP MODE",
        "Condition at zero",
        "No drift, no gears. Drive to APEX GARAGE.",
        "damage",
      );
    } else if (known) {
      this.toast(
        "GEARBOX UNLOCKED",
        "Full service complete",
        "Drift and manual shifts are back.",
        "unlock",
      );
    }
  }

  _nearFuelStop() {
    const stops = this.world && this.world.fuelStops;
    if (!stops || !stops.length || !this.player) return null;
    const p = this.player.pos;
    let best = null;
    let bestD = Infinity;
    for (const s of stops) {
      const d = Math.hypot(p.x - s.x, p.z - s.z);
      if (d < (s.radius || 16) && d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return best;
  }

  // Petrol is bought, never gifted: the garage repairs the car, the pumps sell fuel.
  fillUp() {
    const p = this.player;
    if (!p) return;
    const need = p.fuelCapacity - p.fuel;
    if (need < 0.5) {
      this.audio.deny();
      this.toast(
        "TANK FULL",
        `${Math.round(p.fuel)} L ON BOARD`,
        "Nothing to load.",
        "",
      );
      return;
    }
    const litres = Math.min(need, Math.floor(this.save.money / FUEL_PRICE));
    if (litres < 1) {
      this.audio.deny();
      this.toast(
        "NOT ENOUGH CASH",
        "Petrol costs money",
        `Fuel is $${FUEL_PRICE} a litre.`,
        "",
      );
      return;
    }
    const cost = Math.round(litres * FUEL_PRICE);
    this.save.money -= cost;
    p.fuel = Math.min(p.fuelCapacity, p.fuel + litres);
    this.hud.setMoney(this.save.money);
    this.syncPlayerFuel();
    writeSave(this.save);
    this.audio.buy();
    this.toast(
      "PUMPED",
      `${Math.round(litres)} L · APEX FUEL`,
      `-$${formatMoney(cost)}`,
      "money",
    );
  }

  resetCar() {
    const p = this.player.pos;
    const nearest = this.world.findNearestRoad(p.x, p.z);
    if (nearest) {
      this.player.setPose(nearest.x, nearest.z, nearest.yaw);
      this.camera.snap(this.player);
      this.toast("CAR RESET", "Back on the road");
    }
  }

  // The waterfront cable bridges north and south of the harbour are scenery:
  // a player who drives onto them is returned to the city streets.
  _guardSideBridges() {
    const pos = this.player.pos;
    if (pos.x < 1005) return;
    const bridge = this.world.bridgeAt(pos.x, pos.z);
    if (!bridge || Math.abs(bridge.z) < 100) return;
    const road = this.world.findNearestRoad(pos.x, pos.z);
    if (!road) return;
    this.player.setPose(road.x, road.z, road.yaw);
    this.camera.snap(this.player);
    this.toast("BRIDGE CLOSED", "Returned to the city road");
  }

  // ── screens ───────────────────────────────────────────────
  openMap() {
    this.state = "map";
    this._mapTimer = 0;
    this.mapScreen.classList.remove("hidden");
    this.hud.hidePrompt();
    this.hud.setNav(null);
    this.refreshMap();
    this._syncMapNav();
  }

  closeMap() {
    this.mapScreen.classList.add("hidden");
    this.state = "play";
  }

  refreshMap() {
    if (this.nav && this.nav.active) this.nav.update(0, this.player, false);
    this.bigmap.draw(
      this.player,
      this.save,
      this._raceState(),
      this.time,
      this.nav,
      this.traffic,
      this.world,
    );
  }

  _syncMapNav() {
    const hint = document.getElementById("mapNavHint");
    const btn = document.getElementById("mapNavClear");
    const active = !!(this.nav && this.nav.active);
    if (hint)
      hint.textContent = active
        ? `ROUTE ACTIVE · ${this.nav.label}`
        : "CLICK THE MAP TO SET A DESTINATION";
    if (btn) btn.classList.toggle("hidden", !active);
  }

  _onMapClick(e) {
    if (this.state !== "map" || !this.nav) return;
    const w = this.bigmap.worldFromEvent(e);
    if (!w) return;
    const hit = 70;
    for (const race of RACES) {
      if (Math.hypot(w.x - race.start.x, w.z - race.start.z) < hit) {
        this.setNavDestination(
          race.start.x,
          race.start.z,
          `RACE · ${race.name}`,
          true,
        );
        return;
      }
    }
    if (Math.hypot(w.x - GARAGE.x, w.z - GARAGE.z) < hit) {
      this.setNavDestination(GARAGE.x, GARAGE.z, "APEX GARAGE", true);
      return;
    }
    if (Math.hypot(w.x - DEALER.x, w.z - DEALER.z) < hit) {
      this.setNavDestination(DEALER.x, DEALER.z, "APEX MOTORS", true);
      return;
    }
    const wp = this.nav.waypointAt(w.x, w.z);
    this.setNavDestination(wp.x, wp.z, wp.label, true);
  }

  setNavDestination(x, z, label, exact = false) {
    if (!this.nav) return;
    if (!this.nav.setDestination(x, z, label, exact)) return;
    if (!this.raceManager?.online) {
      this.save.nav = {
        x: this.nav.dest.x,
        z: this.nav.dest.z,
        label: this.nav.label,
      };
      writeSave(this.save);
    }
    this.audio.ui();
    this.toast("ROUTE SET", this.nav.label, "Follow the cyan line", "");
    if (this.state === "map") {
      this.refreshMap();
      this._syncMapNav();
    }
  }

  clearNav(silent = false) {
    if (!this.nav) return;
    this.nav.clear();
    if (!this.raceManager?.online) {
      delete this.save.nav;
      writeSave(this.save);
    }
    this.hud.setNav(null);
    if (this.state === "map") {
      this.refreshMap();
      this._syncMapNav();
    }
    if (!silent) this.toast("ROUTE CLEARED", "Navigation off", "", "");
  }

  openPause() {
    if (this.state !== "play" && this.state !== "split") return;
    // A split-screen race runs for everybody at once: nobody pauses mid-race.
    if (
      this.state === "split" &&
      this.raceManager &&
      this.raceManager.split &&
      this.raceManager.active
    ) {
      this.audio.deny();
      this._splitFlash("NO PAUSE · SPLIT-SCREEN RACE IN PROGRESS", 2.2);
      return;
    }
    if (onlinePauseBlocked(this.raceManager) || this.onlineParkour?.active) {
      this.audio.deny();
      this.toast(
        "NO PAUSE",
        this.onlineParkour?.active
          ? "Online parkour in progress"
          : "Online race in progress",
        "Every driver is competing live",
        "",
      );
      return;
    }
    this._pausedFrom = this.state;
    this.state = "paused";
    this.pauseScreen.classList.remove("hidden");
    this.hud.hidePrompt();
    this.syncPauseSettings();
  }

  closePause() {
    this.pauseScreen.classList.add("hidden");
    this.state = this._pausedFrom === "split" ? "split" : "play";
  }

  syncPauseSettings() {
    const q = this.save.settings.quality;
    for (const b of document.querySelectorAll("#qualitySeg button")) {
      b.classList.toggle("active", b.dataset.q === q);
    }
    const vol = this.volumeRange;
    if (vol) vol.value = String(this.save.settings.volume);
  }

  openGarage(tab) {
    if (this.nav) this.nav.setBeaconVisible(false);
    this.audio.setSuspended?.(true);
    if (this.player && this.player.fuel < this.player.fuelCapacity - 0.5) {
      // The garage fixes cars, it does not pump fuel — that is a station job.
      this.toast(
        "APEX GARAGE",
        "No fuel here",
        "Petrol costs cash at a fuel station.",
        "",
      );
    }
    if (this.garageUI) {
      this.garageUI.open(tab);
    } else {
      this.toast(
        "APEX GARAGE",
        "Bay doors opening soon",
        "Garage UI is being installed.",
      );
    }
  }

  openAccessories() {
    if (this.nav) this.nav.setBeaconVisible(false);
    if (this.garageUI) {
      this.garageUI.open("style", "APEX AUTO STYLE", true);
    } else {
      this.toast(
        "APEX AUTO STYLE",
        "Shop opening soon",
        "Accessories are still being unloaded.",
      );
    }
  }

  openDealer() {
    if (this.nav) this.nav.setBeaconVisible(false);
    if (this.dealerUI) {
      this.dealerUI.open();
    } else {
      this.toast(
        "APEX MOTORS",
        "Showroom closed for restock",
        "Dealership UI is being installed.",
      );
    }
  }

  startRace(id) {
    if (!this.raceManager) return;
    this._resetDriftChain();
    for (let i = 0; i < (this._pkRuns || []).length; i++) this._clearParkour(i);
    this.raceManager.start(id);
  }

  retryRace() {
    if (this.raceManager?.online) return;
    if (this.raceManager) this.raceManager.retry();
  }

  continueAfterRace() {
    if (this._onlineResults && this.onlineLobby?.active) {
      if (!this.onlineLobby.canReturn) {
        this.audio.deny();
        this.toast(
          "WAITING FOR PLAYER 1",
          "The host returns the field to free roam",
        );
        return;
      }
      this.onlineLobby.returnToRoam();
      return;
    }
    if (this.raceManager) this.raceManager.continueToCity();
  }
}
