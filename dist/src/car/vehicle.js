// Module responsibility: player and traffic vehicle simulation and presentation.
import * as THREE from "three";
import { buildCarModel, disposeCarModel } from "./model.js";
import { computeStats } from "../data.js";
import { clamp, damp, smoothstep, createCanvas } from "../util.js";

// Six-speed manual. GEAR_MULT turns the selected ratio into a real force
// multiplier, so the right gear pulls and the wrong one bogs down.
const GEARS = [4.15, 2.55, 1.78, 1.32, 1.03, 0.84];
const FINAL_DRIVE = 3.15;
const GEAR_MULT = GEARS.map((g) => Math.pow(g / GEARS[0], 0.55));
const IDLE_RPM = 850;
const LIMITER_RPM = 7500;
const G = 9.81;

function torqueCurve(rpm) {
  const x = clamp(rpm / 4400, 0, 1);
  const build = 1 - Math.pow(1 - x, 2.2);
  const fall =
    rpm > 4400
      ? clamp(1 - Math.pow((rpm - 4400) / 4200, 1.7) * 0.45, 0.6, 1)
      : 1;
  return clamp(0.42 + 0.63 * build, 0.42, 1.05) * fall;
}

let BEAM_GEO = null;
let BEAM_TEX = null;

// A low beam is a pool on the road, not a bar of light in the air, so the fan is
// drawn flat on the tarmac and shaped the way a reflector shapes it: nothing at
// all under the bumper, a hot band a few metres out, then away. Top of the canvas
// is the end attached to the car. The near quarter is erased and both side walls
// are feathered, because a quad with a hard edge at the lamp and a bright core at
// 0.95 reads as a searchlight — and the bloom pass throws that straight back at
// the chase camera, which is the flash the reports describe.
function beamTexture() {
  const { canvas, ctx } = createCanvas(256, 512);
  ctx.scale(2, 2);
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, "rgba(255,246,224,0.30)");
  grad.addColorStop(0.3, "rgba(255,244,218,0.60)");
  grad.addColorStop(0.55, "rgba(255,242,214,0.30)");
  grad.addColorStop(1, "rgba(255,238,204,0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(48, 0);
  ctx.lineTo(80, 0);
  ctx.lineTo(120, 256);
  ctx.lineTo(8, 256);
  ctx.closePath();
  ctx.fill();
  ctx.globalCompositeOperation = "destination-out";
  const near = ctx.createLinearGradient(0, 46, 0, 118);
  near.addColorStop(0, "rgba(0,0,0,0.92)");
  near.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = near;
  ctx.fillRect(0, 0, 128, 118);
  for (const [gx0, gx1] of [
    [0, 30],
    [98, 128],
  ]) {
    const edge = ctx.createLinearGradient(gx0, 0, gx1, 0);
    edge.addColorStop(gx0 === 0 ? 0 : 1, "rgba(0,0,0,1)");
    edge.addColorStop(gx0 === 0 ? 1 : 0, "rgba(0,0,0,0)");
    ctx.fillStyle = edge;
    ctx.fillRect(gx0, 0, gx1 - gx0, 256);
  }
  ctx.globalCompositeOperation = "source-over";
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class Vehicle {
  constructor(scene, def, upgrades = {}, cosmetic = {}, opts = {}) {
    this.scene = scene;
    this.def = def;
    this.stats = computeStats(def, upgrades);
    this.upgrades = upgrades;
    this.isPlayer = !!opts.isPlayer;
    // Premium cars can ship with a factory automatic transmission. Manual cars
    // keep the original player controls, while automatic cars use the same
    // speed-aware shift logic as traffic vehicles.
    this.manual =
      opts.manual !== undefined ? !!opts.manual : !(def.automatic === true);
    this.effects = opts.effects || null;
    this.audio = opts.audio || null;

    this.visual = buildCarModel(def, cosmetic, {
      simple: opts.simple && !opts.headlights,
    });
    this.root = new THREE.Group();
    this.root.rotation.order = "YXZ";
    this.root.add(this.visual.root);
    scene.add(this.root);
    this._driverLabel = null;
    if (opts.driverName) this.setDriverLabel(opts.driverName);

    this.dims = this.visual.dims;
    this.mass = this.stats.mass;
    this.powerW = this.stats.powerW * 0.9;
    this.topSpeedMs = this.stats.topSpeed / 3.6;
    this.drive = def.drive;

    // Longitudinal capability from published acceleration, power-limited at speed.
    this.fMax = this.mass * (27.78 / Math.max(2.0, this.stats.accel)) * 1.24;
    const rollForce = 0.015 * this.mass * G;
    this.dragK = Math.max(
      0.26,
      (this.powerW / this.topSpeedMs - rollForce) /
        (this.topSpeedMs * this.topSpeedMs),
    );
    this.rollForce = rollForce;

    this.wheelbase = def.shape.wheelbase;
    this.a = this.wheelbase * 0.47;
    this.b = this.wheelbase * 0.53;
    this.radius = this.dims.wheelR;
    this.halfWidth = def.shape.width / 2;
    this.halfLength = def.shape.length / 2;
    this.izz =
      (this.mass * (def.shape.length ** 2 + def.shape.width ** 2)) / 12;
    this.cla =
      def.shape.type === "super" || def.shape.type === "hyper"
        ? 1.5
        : def.shape.type === "coupe"
          ? 1.0
          : 0.55;

    this.pos = new THREE.Vector3(opts.x || 0, 0, opts.z || 0);
    this.yaw = opts.yaw || 0;
    this.vLong = 0;
    this.vLat = 0;
    this.yawRate = 0;
    this.steerAngle = 0;
    this.wheelSpin = 0;
    this.gear = 1;
    this.rpm = 900;
    this.shiftTimer = 0;
    this.shiftPhase = 0;
    this.shiftFlash = 0;
    // A press that lands while the clutch is open is buffered and fired when the
    // box is ready, instead of being swallowed by the one-frame input edge.
    this._shiftBuf = 0;
    this._shiftBufT = 0;
    this.clutch = 1;
    this.limiterT = 0;
    this.bogging = false;
    this.gearboxLevel = upgrades.gearbox || 0;
    this.redline = LIMITER_RPM;
    this.gearCount = GEARS.length;
    this.gearMult = GEAR_MULT[0];
    this.boostTank = this.maxBoost();
    this.fuelCapacity = 100;
    this.fuel = clamp(opts.fuel ?? 100, 0, 100);
    // Expensive performance cars consume fuel faster; the free starter keeps
    // the original economy and premium cars scale smoothly up to 2.75x.
    this.fuelBurnScale = 1 + clamp((Number(def.price) || 0) / 180000, 0, 1.75);
    this.damageLocked = !!opts.damageLocked;
    this.damage = this.damageLocked ? 0 : clamp(opts.damage ?? 0, 0, 100);
    this.boosting = false;
    this.boostInput = false;
    this.throttle = 0;
    this.brakepedal = 0;
    this.steerInput = 0;
    this.handbrake = false;
    this.surface = { type: "road", grip: 1 };
    this.gripNow = this.stats.grip;
    this.wheelSlip = 0;
    this.slipAngle = 0;
    this.rearGrip = 1;
    this.driftBlend = 0;
    this.driftTime = 0;
    this.driftHold = 0;
    this.latAccel = 0;
    this.longAccel = 0;
    this.bodyRoll = 0;
    this.bodyPitch = 0;
    this.heave = 0;
    this.hoodOpen = 0;
    this.y = 0;
    this.vy = 0;
    this.airborne = false;
    this.rampPitch = 0;
    this.landImpact = 0;
    this._groundY = null;
    this._climbRate = 0;
    this._flameT = 0;
    this.impact = 0;
    this.collisionCooldown = 0;
    // A heavy hit rattles the driver: for a beat afterwards the tyres hold less
    // and the wheel answers slower, so recovering from a punt takes real input.
    this.controlLoss = 0;
    this.headlightsOn = false;
    this.night = 0;
    this._skidPrev = [null, null];
    this._smokeTimer = 0;
    this._nitroTimer = 0;
    // Lateral offsets of this car's tailpipes, exactly as model.js lays them out.
    // An EV publishes exhaust: 0, has no pipes on the body, and must not throw
    // fire from a hole that is not there.
    const pipes = def.shape.exhaust ?? (def.drive === "FWD" ? 1 : 2);
    this._pipes =
      pipes <= 0
        ? []
        : pipes === 1
          ? [0]
          : pipes >= 4
            ? [-0.28, -0.16, 0.16, 0.28]
            : [-0.28, 0.28];
    this._exhaustTimer = 0;
    this._skidAccum = 0;
    this._lastF = { x: 0, z: 1 };
    this._lastL = { x: 1, z: 0 };
    // Collision probes are reused every fixed step. Creating a velocity object
    // and two probe objects for every wheel-width query made low-speed driving
    // generate avoidable garbage exactly when the car was moving through dense
    // landmark colliders.
    this._collisionVel = { x: 0, z: 0 };
    this._collisionProbe = { x: 0, z: 0 };
    this._collisionOffsets = [
      this.dims.length * 0.3,
      -this.dims.length * 0.3,
    ];

    this._wheels = this.visual.wheels;
    this._brakeLights = 0;
    this._headlights = [];
    this._beam = null;
    this._beamLit = 0;
    this._beamAir = 1;
    this._lampTarget = 0;

    // Full headlights (a spot pair that lights the road plus the beam pool) for
    // the single-player car and the split host. Every other split driver gets the
    // beam pool and its glowing lamp faces alone: a spot pair per guest would
    // change the scene's light count on every join and re-compile the whole city.
    if (opts.headlights) {
      this._makeHeadlights();
      this._makeBeam();
    } else if (opts.beam) {
      this._makeBeam();
    }

    // The meshes the sun shadow-maps the car into, collected once so they can be
    // switched by speed without a traverse.
    this._casters = [];
    this.visual.root.traverse((o) => {
      if (o.isMesh && o.castShadow) this._casters.push(o);
    });
    this._castsShadow = true;
    this._blobLift = 0;

    this.setPose(this.pos.x, this.pos.z, this.yaw);
    this._syncTransform();
  }

  maxBoost() {
    return 100 + 22 * (this.stats.nitroLevel || 0);
  }

  /** Returns the condition points actually removed (0 at full wreck). */
  applyDamage(amount) {
    if (this.damageLocked) {
      this.damage = 0;
      return 0;
    }
    if (!(amount > 0) || this.damage >= 100) return 0;
    const before = this.damage;
    this.damage = clamp(this.damage + amount, 0, 100);
    return this.damage - before;
  }

  repair() {
    this.damage = 0;
  }

  _makeHeadlights() {
    const L = this.dims.length;
    for (const side of [-1, 1]) {
      // One low beam pair, not two searchlights. The old lamps splayed outward
      // (each aimed further off its own side than it started) and their hot spot
      // sat only 13 m out, so on wet tarmac the chase camera caught the mirror
      // image of the lamp as a glare streak straight back at itself. Now both
      // converge onto the same stretch of road a little right of centre — which
      // is where a low beam belongs, since it must not blind oncoming traffic —
      // and they reach further with less peak, so a wall two metres out lights up
      // instead of exploding past the bloom threshold.
      // The apex also has to sit IN FRONT of the nose panel (half-length minus a
      // skin). At 0.48 L it was inside the bodywork, so every low beam lit the
      // grille and plate from two centimetres — the flare the reports called a
      // flash-back, since bloom then doubled it and the chase camera caught it.
      const light = new THREE.SpotLight(0xfff0d8, 0, 110, 0.58, 0.95, 1.2);
      light.position.set(side * this.halfWidth * 0.62, 0.66, L * 0.545);
      light.target.position.set(this.halfWidth * 0.35, -2.35, L * 0.545 + 28);
      this.root.add(light);
      this.root.add(light.target);
      this._headlights.push(light);
    }
  }

  // The pool of one shared quad: a headlight beam drawn on the road instead of
  // a punctual light. A real SpotLight per driver would add two lights per guest
  // to the city's per-fragment bill AND change the light count on every join,
  // which re-compiles every lit material in the world.
  _makeBeam() {
    if (!BEAM_GEO) {
      BEAM_GEO = new THREE.PlaneGeometry(1, 1);
      BEAM_GEO.rotateX(-Math.PI / 2);
      BEAM_GEO.translate(0, 0, 0.5);
      BEAM_TEX = beamTexture();
    }
    const mesh = new THREE.Mesh(
      BEAM_GEO,
      new THREE.MeshBasicMaterial({
        map: BEAM_TEX,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
        color: 0xffe6bd,
        opacity: 0,
      }),
    );
    mesh.scale.set(this.halfWidth * 6.0, 1, 26);
    // Laid a little right of the car's own line so the pool reads as the light
    // the converged lamps throw, not a symmetric fan centred on the bumper. It
    // starts just ahead of the nose and runs forward, so no part of the additive
    // quad lies under the body. Height and pitch are corrected every frame: as a
    // child of the root it would otherwise tip with the car over a crest and bury
    // its far end in the tarmac, which depth-testing then clips and releases —
    // the bright slab popping on and off the road.
    mesh.position.set(this.halfWidth * 0.18, 0.09, this.dims.length * 0.53);
    mesh.renderOrder = 2;
    this.root.add(mesh);
    this._beam = mesh;
  }

  setNight(night) {
    this.night = night;
    const v = this.visual.materials;
    // Modern fronts are lit whatever the hour: a dim running lamp by day, a
    // warm projector by night. The rear lamps are driven every frame in update.
    // Kept under the bloom threshold (0.86 at night) so the lamp faces read as
    // glass and reflector rather than two starbursts when a front camera looks
    // back at them.
    if (v.head) v.head.emissiveIntensity = 0.6 + night * 0.45;
    // Ramped to a modest intensity and damped in update, so dawn and dusk
    // cross the lamp's on/off point over seconds rather than in one frame.
    this._lampTarget = night * 38;
    // The lamps are never hidden, only run at zero intensity between damped
    // updates: turning a light off changes the scene's spot count, which
    // re-compiles every material in the city and stalls the frame for seconds.
    this.headlightsOn = night > 0.3;
  }

  setPose(x, z, yaw) {
    this.pos.set(x, 0, z);
    this.yaw = yaw;
    this.vLong = 0;
    this.vLat = 0;
    this.yawRate = 0;
    this.steerAngle = 0;
    this.gear = 1;
    this.rpm = 900;
    this.shiftTimer = 0;
    this.shiftPhase = 0;
    this.shiftFlash = 0;
    this._shiftBuf = 0;
    this._shiftBufT = 0;
    this.clutch = 1;
    this.limiterT = 0;
    this.boosting = false;
    this.boostTank = this.maxBoost();
    this.rearGrip = 1;
    this.driftBlend = 0;
    this.driftTime = 0;
    this.driftHold = 0;
    this._skidPrev = [null, null];
    this.y = 0;
    this.vy = 0;
    this.airborne = false;
    this.rampPitch = 0;
    this.landImpact = 0;
    this._groundY = null;
    this._climbRate = 0;
    this._flameT = 0;
    this._syncTransform();
  }

  get speedKmh() {
    return Math.hypot(this.vLong, this.vLat) * 3.6;
  }

  get speedMs() {
    return Math.hypot(this.vLong, this.vLat);
  }

  get displayGear() {
    if (this.vLong < -0.5) return "R";
    if (!this.manual && Math.abs(this.vLong) < 0.4 && this.throttle < 0.1)
      return "N";
    return String(this.gear);
  }

  get shifting() {
    return this.shiftTimer > 0;
  }

  get boostRatio() {
    return clamp(this.boostTank / this.maxBoost(), 0, 1);
  }

  forward() {
    return { x: Math.sin(this.yaw), z: Math.cos(this.yaw) };
  }

  left() {
    return { x: Math.cos(this.yaw), z: -Math.sin(this.yaw) };
  }

  /** Update driving simulation. ctrl = {throttle, brake, steer, handbrake, boost} */
  update(dt, ctrl, world) {
    dt = Math.min(dt, 1 / 30);
    const throttle = clamp(ctrl?.throttle || 0, 0, 1);
    const brake = clamp(ctrl?.brake || 0, 0, 1);
    const steerIn = clamp(ctrl?.steer || 0, -1, 1);
    const handbrake = !!ctrl?.handbrake;
    const boostIn = !!ctrl?.boost;

    this.throttle = throttle;
    this.brakepedal = brake;
    this.steerInput = steerIn;
    this.handbrake = handbrake;
    this.boostInput = boostIn;
    this.collisionCooldown = Math.max(0, this.collisionCooldown - dt);
    this.controlLoss = Math.max(0, this.controlLoss - dt * 0.62);
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    this.shiftFlash = Math.max(0, this.shiftFlash - dt);

    this.surface =
      world && world.surfaceAt
        ? world.surfaceAt(this.pos.x, this.pos.z)
        : { type: "road", grip: 1 };
    const surfaceGrip =
      this.surface.type === "grass"
        ? 0.78
        : this.surface.type === "sidewalk"
          ? 0.9
          : this.surface.grip;
    // Body damage costs power and grip, so a wrecked car still drives but
    // leans on the tyres and cannot pull full boost.
    const dmg = this.damage / 100;
    this.damagePower = 1 - dmg * 0.42;
    this.damageGrip = 1 - dmg * 0.3;
    this.gripNow =
      this.stats.grip *
      surfaceGrip *
      this.damageGrip *
      (1 - 0.3 * this.controlLoss);

    const speed = Math.hypot(this.vLong, this.vLat);
    const absLong = Math.abs(this.vLong);

    // ── drift intent ────────────────────────────────────────
    // A slide is opened by braking — trail-brake into the apex or yank the
    // handbrake — never by throttle alone. Once the rear has let go it stays
    // unlocked while the car is still sliding, so the driver can hold the turn
    // on the power and walk away without lifting.
    const wrecked = this.damage >= 100;
    this.wrecked = wrecked;
    // A slide needs a committed brake + steering input into a real corner, and
    // it only stays unlocked for a short window. Left to latch on slip alone,
    // the car kept sliding long after the corner was over.
    this.driftHold = Math.max(0, (this.driftHold || 0) - dt);
    // The handbrake leash outlives the lever. A yank starts the rotation, but
    // the rear used to stay loose for a second and a half afterwards with full
    // yaw authority, so a short tap carried the car through 70° of heading and
    // kept sliding wide. Trailing-braking into a corner is untouched.
    this.hbLeash = Math.max(0, (this.hbLeash || 0) - dt);
    // A slide is a cornering move, not a switch. The wheel has to be wound into
    // a bend, or the car already angled, before the rear lets go — a handbrake
    // yank with the wheel straight is now just a brake, which is what "don't
    // drift when going straight" asks for.
    const turning = Math.abs(steerIn) > 0.45;
    const brakeAsked =
      (handbrake && (turning || Math.abs(this.slipAngle) > 0.12)) ||
      (brake > 0.62 && turning && speed > 13);
    if (brakeAsked) {
      this.driftHold = handbrake ? 0.9 : 1.2;
      if (handbrake) this.hbLeash = 1.15;
    }
    const leashed = this.hbLeash > 0;
    const stillSliding = speed > 13 && Math.abs(this.slipAngle) > 0.19;
    const driftIntent =
      this.isPlayer &&
      !wrecked &&
      (brakeAsked || (this.driftHold > 0 && stillSliding));
    // Slide grip stays high: a drift is meant to rotate the car, not scrub its
    // speed. Killing momentum turned every slide into a brake test.
    const gripTarget = handbrake
      ? 0.85
      : driftIntent
        ? leashed
          ? 0.96
          : 0.955
        : 1;
    this.rearGrip = damp(
      this.rearGrip,
      gripTarget,
      gripTarget < this.rearGrip ? 6.5 : 5.2,
      dt,
    );
    this.driftBlend = damp(
      this.driftBlend,
      driftIntent ? 1 : 0,
      driftIntent ? 7 : 4.6,
      dt,
    );
    this.driftTime = driftIntent ? this.driftTime + dt : 0;

    // ── steering ────────────────────────────────────────────
    const speedSteer = 0.58 / (1 + Math.pow(speed / 12, 1.35));
    const maxSteer =
      speedSteer *
      this.stats.handling *
      (1 + 0.28 * this.driftBlend) *
      (1 - 0.42 * this.controlLoss);
    const steerTarget = steerIn * maxSteer;
    const steerRate = Math.abs(steerIn) > 0.05 ? 7.5 : 11;
    this.steerAngle = damp(this.steerAngle, steerTarget, steerRate, dt);
    // Deadband only when the wheel is being asked to sit at centre. Snapping a
    // live target was a trap at speed: the whole wheel range there is a few
    // thousandths of a radian, so one damp step never cleared the threshold
    // and the wheel was re-zeroed every frame — the car drove straight on
    // with the pursuit loop asking for lock.
    if (Math.abs(steerTarget) < 0.0005 && Math.abs(this.steerAngle) < 0.0005)
      this.steerAngle = 0;

    // ── gearbox ─────────────────────────────────────────────
    const wheelCirc = Math.PI * 2 * this.radius;
    const gearRpm = (gear) =>
      clamp(
        (absLong / wheelCirc) * GEARS[gear - 1] * FINAL_DRIVE * 60,
        IDLE_RPM,
        LIMITER_RPM + 900,
      );
    const shifting = this.shiftTimer > 0;
    // Each car has its own box: a classic muscle car slurs through a gate while
    // a dual-clutch hypercar cracks the next gear off in a fraction of the time.
    const shiftMul = 1 / (this.stats.shift || 1);

    // Buffer a shift press for a beat so one that lands mid-clutch isn't lost:
    // the input edge only lives for a single frame, but the box may still be open.
    if (this.manual) {
      if (ctrl?.shiftUp) {
        this._shiftBuf = 1;
        this._shiftBufT = 0.35;
      } else if (ctrl?.shiftDown) {
        this._shiftBuf = -1;
        this._shiftBufT = 0.35;
      } else {
        this._shiftBufT = Math.max(0, this._shiftBufT - dt);
        if (this._shiftBufT === 0) this._shiftBuf = 0;
      }
    }

    if (!shifting) {
      if (this.manual) {
        if (wrecked) {
          // Limp mode: the box is locked out of the player's hands and pinned
          // to second, so a wrecked car can crawl back to the garage.
          if (this.gear !== 2) {
            const up = this.gear < 2;
            this.gear = 2;
            this.shiftPhase = up ? 1 : -1;
            this.shiftTimer = (0.13 - 0.015 * this.gearboxLevel) * shiftMul;
            this.shiftFlash = 0.45;
            if (this.isPlayer && this.audio) this.audio.shift();
          } else if (ctrl?.shiftUp || ctrl?.shiftDown || this._shiftBuf) {
            this._shiftBuf = 0;
            this._shiftBufT = 0;
            if (this.isPlayer && this.audio) this.audio.deny();
          }
        } else if (
          (ctrl?.shiftUp || this._shiftBuf === 1) &&
          this.gear < GEARS.length
        ) {
          this.gear++;
          this.shiftPhase = 1;
          this.shiftTimer = (0.17 - 0.02 * this.gearboxLevel) * shiftMul;
          this.shiftFlash = 0.45;
          this._shiftBuf = 0;
          this._shiftBufT = 0;
          if (this.isPlayer && this.audio) this.audio.shift();
        } else if (
          (ctrl?.shiftDown || this._shiftBuf === -1) &&
          this.gear > 1
        ) {
          // The gear is always given now. It used to be refused outright when the
          // engine would land over the limiter, and because first ratio is the
          // biggest jump in the box that cut the key out above roughly 74 km/h in
          // second — which felt exactly like a broken control. Instead the clutch
          // is held open in proportion to how far over-rev the shift would land,
          // so the engine is dragged up to the limiter and bounces there while the
          // braking torque comes in as a ramp instead of a jolt.
          const lowRpm =
            (absLong / wheelCirc) * GEARS[this.gear - 2] * FINAL_DRIVE * 60;
          const revOver = clamp((lowRpm - LIMITER_RPM) / 2400, 0, 1);
          this.gear--;
          this.shiftPhase = -1;
          this.shiftTimer =
            (0.13 - 0.015 * this.gearboxLevel) * shiftMul * (1 + 1.2 * revOver);
          this.shiftFlash = 0.45;
          this._shiftBuf = 0;
          this._shiftBufT = 0;
          // A shift that lands on the limiter needs the fuelling cut the same
          // frame, otherwise the engine screams up through it with throttle still
          // open and the gear feels like it never took.
          if (revOver > 0) this.limiterT = 0.16;
          if (this.isPlayer && this.audio) this.audio.shift();
        }
      } else {
        const autoRpm = gearRpm(this.gear);
        if (
          autoRpm > LIMITER_RPM - 250 &&
          this.gear < GEARS.length &&
          throttle > 0.1
        ) {
          this.gear++;
          this.shiftPhase = 1;
          this.shiftTimer = 0.13 * shiftMul;
          if (this.isPlayer && this.audio) this.audio.shift();
        } else if (autoRpm < 2250 && this.gear > 1) {
          this.gear--;
          this.shiftPhase = -1;
          this.shiftTimer = 0.11 * shiftMul;
        }
      }
    }
    // Re-read after the shift block so a fresh shift opens the clutch on the
    // same frame instead of letting one full-power frame slip through.
    const shiftNow = this.shiftTimer > 0;
    // Unburnt fuel on the overrun: the clutch opens, the engine flares and the
    // exhaust spits a ball of fire out of the tailpipes on every change of gear.
    if (shiftNow && !shifting) this._flameT = Math.max(this._flameT, 0.2);

    // The clutch opens quickly on a shift and closes progressively after,
    // so torque returns in one smooth wave instead of snapping back on. It closes
    // about half again as fast as it used to: the gate itself still reads as a
    // change of gear, but the hole it used to punch in the drive line — eight
    // frames at 60 fps with no torque at all — is what felt like the car stopping
    // for a beat on every upshift, which is not what a lag-free car feels like.
    this.clutch = damp(this.clutch, shiftNow ? 0 : 1, shiftNow ? 26 : 14, dt);

    let rpmTarget = gearRpm(this.gear);
    if (absLong < 5) {
      const revUp = IDLE_RPM + throttle * 2500 * (1 - absLong / 5);
      rpmTarget = Math.max(rpmTarget, revUp);
    }
    if (this.rpm >= LIMITER_RPM - 60 && throttle > 0.2) this.limiterT = 0.16;
    else this.limiterT = Math.max(0, this.limiterT - dt);
    const overRev = this.limiterT > 0;
    if (overRev) rpmTarget = Math.min(rpmTarget, LIMITER_RPM - 110);
    this.rpm = damp(
      this.rpm,
      clamp(rpmTarget, IDLE_RPM, LIMITER_RPM + 30),
      shiftNow ? 16 : 8.5,
      dt,
    );

    // ── boost ───────────────────────────────────────────────
    const hasFuel = this.fuel > 0.001;
    if (boostIn && hasFuel && this.boostTank > 0.5 && throttle > 0.05) {
      if (!this.boosting && this.isPlayer && this.audio)
        this.audio.boostStart();
      this.boosting = true;
      this.boostTank = Math.max(
        0,
        this.boostTank - (24 + 3 * this.stats.nitroLevel) * dt,
      );
      if (this.boostTank <= 0) this.boosting = false;
    } else {
      this.boosting = false;
      // Heat-style NOS: risky driving (slides, wheelspin) recharges faster.
      const driftCharge = this.isPlayer
        ? clamp(this.wheelSlip, 0, 1) * (handbrake ? 26 : 15)
        : 0;
      const baseCharge = this.isPlayer ? 4.5 : 6.5;
      this.boostTank = Math.min(
        this.maxBoost(),
        this.boostTank + (baseCharge + driftCharge) * dt,
      );
    }

    // ── longitudinal forces ─────────────────────────────────
    const gearMult = GEAR_MULT[this.gear - 1];
    this.gearMult = gearMult;
    // A shift never fully closes the drive line. The old floor of 0.12 meant the
    // car lost 88% of its push for the length of the gate, which at 60 fps is the
    // short hitch people describe as "it moves and then stops for a moment" while
    // accelerating through the gears. Keeping a third of it hands over makes the
    // gear change read as a dip in pull instead of a gap in motion.
    const clutchForce = 0.34 + 0.66 * this.clutch;
    const powerForce = this.powerW / Math.max(7, absLong);
    let driveForce =
      Math.min(
        this.fMax * gearMult * torqueCurve(this.rpm) * clutchForce,
        powerForce,
      ) * throttle;
    if (this.boosting)
      driveForce +=
        this.mass * (2.6 + 0.45 * this.stats.nitroLevel) * clutchForce;
    if (overRev) driveForce *= 0.05;
    const bogging =
      this.manual &&
      absLong > 1.5 &&
      this.rpm < IDLE_RPM + 500 &&
      throttle > 0.15;
    this.bogging = bogging;
    if (bogging)
      driveForce *=
        (0.45 + 0.55 * clamp((this.rpm - IDLE_RPM) / 500, 0, 1)) * 0.85;
    if (!hasFuel) driveForce = 0;
    driveForce *= this.damagePower;

    // Off-throttle the car is meant to roll, not brake. Engine drag is kept
    // low so lifting off lets speed bleed away over most of a minute instead
    // of dumping the car into the following field. The figure is a deceleration
    // in m/s²: a low gear bogs the engine down harder than an overdrive ratio.
    let engineBrake = 0;
    if (throttle < 0.08 && absLong > 1.6 && !shiftNow) {
      engineBrake =
        Math.sign(this.vLong) *
        this.mass *
        (0.17 + 0.24 / gearMult) *
        clamp(this.rpm / 5000, 0.5, 1.25) *
        (1 - 0.6 * this.driftBlend);
    }

    this.fuel = Math.max(
      0,
      this.fuel -
        (0.035 +
          throttle * 0.085 +
          absLong * 0.0017 +
          (this.boosting ? 0.3 : 0) +
          (this.rpm / 7500) * 0.02) *
          this.fuelBurnScale *
          dt,
    );

    let brakeForce = 0;
    if (brake > 0.02) {
      if (this.vLong > 0.5) {
        brakeForce =
          this.mass * G * 1.45 * this.stats.brake * brake * (1 - dmg * 0.25);
      } else if (this.vLong > -8.5) {
        driveForce = -this.fMax * 0.42 * brake;
      }
    }

    let drag = this.dragK * this.vLong * absLong;
    let roll = Math.sign(this.vLong) * this.rollForce;
    if (this.surface.type === "grass") {
      drag += 0.55 * absLong;
      roll *= 2.2;
    }
    if (
      Math.abs(this.vLong) < 0.12 &&
      driveForce < this.rollForce &&
      brakeForce === 0 &&
      brake < 0.02
    ) {
      // Coasting with no drive and no brakes: settle to a stop instead of
      // creeping forever at a trickle. Holding brake is excluded — that is the
      // reverse input and must be allowed to build the car backwards.
      drag = 0;
      roll = 0;
      this.vLong = 0;
    }

    const longTotal =
      driveForce -
      Math.sign(this.vLong) * brakeForce -
      drag -
      roll -
      engineBrake;
    this.longAccel = longTotal / this.mass;
    this.vLong += (this.longAccel + this.yawRate * this.vLat) * dt;
    if (this.boosting && this.vLong > this.topSpeedMs * 1.06)
      this.vLong = this.topSpeedMs * 1.06;

    // ── lateral tyre model ──────────────────────────────────
    const downforce = 0.5 * 1.2 * this.cla * this.vLong * this.vLong;
    const transfer = clamp(
      (this.mass * this.longAccel * 0.52) / this.wheelbase,
      -0.42 * this.mass * G,
      0.42 * this.mass * G,
    );
    const staticF = (this.mass * G * this.b) / this.wheelbase;
    const staticR = (this.mass * G * this.a) / this.wheelbase;
    const dF = downforce * 0.46,
      dR = downforce * 0.54;
    const loadF = Math.max(400, staticF - transfer + dF);
    const loadR = Math.max(400, staticR + transfer + dR);

    const muF = this.gripNow * 1.04;
    // The chassis is deliberately loose for the player — the front axle
    // carries more weight and more grip, so the tail steps out on demand.
    // Rivals are not driving it that way: they need the rear to hold, or a
    // light brake at 200 km/h starts a yaw divergence no controller can catch.
    const muR =
      this.gripNow *
      this.rearGrip *
      this.damageGrip *
      (this.aiAssist ? 1.3 : 1);

    const vAbs = Math.max(2.2, absLong);
    const vLatF = this.vLat + this.yawRate * this.a;
    const vLatR = this.vLat - this.yawRate * this.b;
    let alphaF = Math.atan2(vLatF, vAbs) - this.steerAngle;
    let alphaR = Math.atan2(vLatR, vAbs);

    // Tyres build lateral force quickly and saturate around 0.2 rad of slip.
    // A softer ramp made every steering input skate like wet ice.
    const gripScale = 9.0;
    let fyF = -muF * loadF * Math.tanh(gripScale * alphaF);
    let fyR = -muR * loadR * Math.tanh(gripScale * alphaR);

    // Handbrake unlocks the rear axle; it is not a brake pedal. Pulling it
    // should rotate the car through a corner while keeping the speed the
    // driver carried in, so the longitudinal bite is deliberately light.
    let hbBrake = 0;
    if (handbrake) {
      hbBrake = this.mass * G * (absLong > 12 ? 0.1 : 0.34);
      this.vLong -=
        Math.sign(this.vLong) *
        Math.min(Math.abs(this.vLong) / dt, hbBrake / this.mass) *
        dt;
    }

    const yawAcc = (fyF * this.a - fyR * this.b) / this.izz;
    this.yawRate += yawAcc * dt;

    // Assisted rotation keeps the brake-initiated kick progressive so
    // countersteer and recovery stay in the driver's hands.
    if (this.isPlayer) {
      if (brake > 0.4 && Math.abs(steerIn) > 0.45 && speed > 11 && !handbrake) {
        this.yawRate += steerIn * clamp((speed - 11) / 20, 0, 1) * 0.8 * dt;
      }
    }

    // A drift is a controlled angle, not a pirouette. Past the target the nose
    // is pulled back into the direction of travel and yaw authority fades, so
    // the car keeps the momentum the driver carried in instead of scrubbing it
    // sideways through both axles.
    const slipNow = Math.atan2(this.vLat, Math.max(4, absLong));
    const sliding = this.driftBlend > 0.05;
    if (sliding && !this.airborne) {
      const slipTarget = (0.12 + 0.11 * this.driftBlend) * (leashed ? 0.78 : 1);
      const over = Math.abs(slipNow) - slipTarget;
      if (over > 0)
        this.yawRate += Math.sign(slipNow) * over * (leashed ? 21 : 17) * dt;
    }

    const maxYaw =
      (absLong / this.wheelbase) *
      Math.tan(Math.max(0.1, maxSteer)) *
      (1.3 + 0.1 * this.driftBlend);
    // Rivals ride the non-sliding limit, so only a player's slide gets the
    // shorter allowance. Trimming both was a quiet nerf to race AI turn-in.
    const yawSlack = Math.min(sliding ? 0.34 : 0.42, absLong * 0.035);
    // A drift needs enough rotation authority to point the car through a
    // 90° junction at speed. Capped at 0.8 rad/s the nose could barely turn
    // faster than the tyres could push the car, so every corner ended on the
    // barrier. The slide now gets a yaw budget of its own — but a handbrake
    // slide spends less of it, so the lever cannot spin the car on its own.
    const yawLimit = sliding
      ? Math.min(
          maxYaw + yawSlack,
          (0.7 + 0.55 * this.driftBlend) * (leashed ? 0.74 : 1),
        )
      : maxYaw + yawSlack;
    this.yawRate = clamp(this.yawRate, -yawLimit, yawLimit);

    // In the air the tyres carry no load, so they cannot push the car sideways.
    // Dropping the tyre force (and only that) keeps the flight honest: the
    // velocity vector flies on, the body rotates under it, and the `-yawRate *
    // vLong` term right below is what holds the world direction steady while the
    // nose moves. Everything else in this block is ground-only.
    const fy = (fyF + fyR) * (this.airborne ? 0.04 : 1);
    this.vLat += (fy / this.mass - this.yawRate * this.vLong) * dt;

    // Committed drift carve. A sliding car's tyres cannot pull the velocity
    // vector round at the rate the nose turns, so without this the body rotates
    // into the corner while the car keeps ploughing straight into the outside
    // wall. While the slide is held the excess lateral speed is rotated back
    // into forward speed instead: the car follows its nose, keeps its speed,
    // and still carries a real slip angle on the way out.
    if (this.isPlayer && this.driftBlend > 0.2 && !this.airborne) {
      const spd = Math.hypot(this.vLong, this.vLat);
      if (spd > 7 && absLong > 2) {
        const targetSlip =
          (0.14 + 0.08 * clamp(throttle, 0, 1)) * this.driftBlend;
        const latWant = targetSlip * absLong;
        const excess = Math.abs(this.vLat) - latWant;
        if (excess > 0) {
          const cut = Math.min(
            Math.abs(this.vLat),
            excess * (1 - Math.exp(-4.6 * dt)),
          );
          this.vLat -= Math.sign(this.vLat) * cut;
          const v2 = spd * spd - this.vLat * this.vLat;
          if (v2 > 0) this.vLong = Math.sign(this.vLong || 1) * Math.sqrt(v2);
        }
        // Rotating the slide back into the nose keeps a drift alive, but it also
        // hands the driver every knot they came in with. Giving a little of it
        // back — about 6% a second at full slide — is what lets the car turn in
        // on the way out instead of running wide through the corner.
        this.vLong *= 1 - 0.06 * this.driftBlend * dt;
      }
    }

    if (this.boosting) {
      const boostedSpeed = Math.hypot(this.vLong, this.vLat);
      const boostedLimit = this.topSpeedMs * 1.06;
      if (boostedSpeed > boostedLimit) {
        const scale = boostedLimit / boostedSpeed;
        this.vLong *= scale;
        this.vLat *= scale;
      }
    }

    // Rival stability control. The pursuit controller cannot catch a rear-axle
    // slide once the tyres saturate — a fraction of a degree of lock under
    // braking starts a divergence that ends in a spin and a respawn. Rivals
    // therefore hold lateral slip at the edge of the grip peak; anything past
    // it is scrubbed off and the yaw is damped. The player has no assist.
    if (this.aiAssist) {
      const slipCam = 0.17;
      const latCap = Math.tan(slipCam) * Math.max(4, absLong);
      if (Math.abs(this.vLat) > latCap) {
        this.vLat = Math.sign(this.vLat) * latCap;
        this.yawRate *= Math.exp(-4.0 * dt);
      }
      // On the pedal well above corner speed the rear axle is light, and the
      // yaw can run away faster than a pursuit loop can answer. Hold it to
      // what the tyres can still use — but only where cornering yaw is not
      // needed, or the corner itself becomes unturnable.
      if (brake > 0.05 && absLong > 36) {
        const cap = 9.5 / absLong + 0.04;
        this.yawRate = clamp(this.yawRate, -cap, cap);
      }
      // Straight-line stability. At autobahn speed a light pedal unloads the
      // rear a little, and the few degrees of crab that follows walks the car
      // sideways off a straight long before the pursuit loop sees a heading
      // error. Bleed that drift when the car is not cornering at all.
      if (
        absLong > 30 &&
        !sliding &&
        Math.abs(this.vLat) < Math.tan(0.08) * absLong
      ) {
        this.vLat *= Math.exp(-0.35 * dt);
      }
    }

    // Low-speed stabilisers so the car cannot pivot on the spot.
    if (absLong < 2.5 && !this.airborne) {
      this.vLat *= Math.exp(-6.5 * dt);
      this.yawRate *= Math.exp(-(2.4 + (2.5 - absLong) * 6) * dt);
    }
    if (absLong < 0.4 && throttle < 0.05 && !this.airborne) {
      this.vLat = 0;
      this.yawRate = 0;
    }
    this.yawRate *= Math.exp(-(0.3 - 0.16 * this.driftBlend) * dt);
    if (this.airborne) {
      // Weight transfer does not work in midair, but a jump with no say at all
      // is unforgiving: the wheel still trims the nose gently, so the driver can
      // line the car up for the landing instead of arriving sideways.
      this.yawRate = damp(this.yawRate, steerIn * 0.62, 2.1, dt);
    }
    this.slipAngle = Math.atan2(this.vLat, Math.max(3, absLong));
    this.latAccel = this.vLong * this.yawRate;

    // ── integrate pose ──────────────────────────────────────
    this.yaw += this.yawRate * dt;
    const f = this.forward();
    const l = this.left();
    this._lastF = f;
    this._lastL = l;
    // The move is walked in short steps rather than committed whole. A race wall
    // is half a metre thick and a car at 250 km/h advances two metres a frame, so
    // in one step the front probe lands on the far side of the barrier — and the
    // resolver ejects a straddling body through the nearest face, which is then
    // the exit. The car sails through the wall and never knows it hit anything.
    const bridge =
      world && world.bridgeAt ? world.bridgeAt(this.pos.x, this.pos.z) : null;
    const minX = -1264;
    const maxX = bridge ? bridge.maxX - 3 : 1104;
    const canCollide = !!(world && world.collideCircle);
    const surface =
      world && world.groundHeightAt
        ? world.groundHeightAt(this.pos.x, this.pos.z, this.y)
        : 0;
    // Elevation-aware gate: barriers still apply on raised decks, but a car
    // clearing the local surface by more than a metre passes over them.
    const slideGate = canCollide && this.y < surface + 1.1;
    const travel = Math.hypot(this.vLong, this.vLat) * dt;
    const sub = slideGate
      ? Math.min(4, Math.max(1, Math.ceil(travel / 0.85)))
      : 1;
    const subDt = dt / sub;
    for (let s = 0; s < sub; s++) {
      this.pos.x += (f.x * this.vLong + l.x * this.vLat) * subDt;
      this.pos.z += (f.z * this.vLong + l.z * this.vLat) * subDt;
      this.pos.x = clamp(this.pos.x, minX, maxX);
      this.pos.z = clamp(this.pos.z, -1264, 1264);
      if (slideGate) this._collide(subDt, world, f, l, this.y + 0.6);
    }
    if (world && world.groundHeightAt) this._updateVertical(dt, world, f);

    // ── drifting / slip bookkeeping ─────────────────────────
    const drifting = Math.abs(this.vLat) > 2.6 && absLong > 5;
    const wheelspin =
      throttle > 0.65 &&
      absLong < 11 &&
      (this.drive === "RWD" || this.boosting);
    const slip = clamp(
      Math.max(
        Math.abs(this.vLat) / 14,
        drifting ? Math.abs(this.vLat) / 9 : 0,
        wheelspin ? 0.45 + throttle * 0.3 : 0,
      ),
      0,
      1,
    );
    this.wheelSlip = damp(this.wheelSlip, slip, 9, dt);

    this._animate(dt, drifting || handbrake, wheelspin);

    // ── lights ──────────────────────────────────────────────
    const braking = brake > 0.08 || handbrake;
    this._brakeLights = damp(this._brakeLights, braking ? 1 : 0, 12, dt);
    const v = this.visual.materials;
    this._tailBase = 0.55 + this.night * 1.0;
    // A race start is a wall of red rear lamps, and the traffic signals plus the
    // world beacons were already put out by setRaceMode. This is the last red
    // population on screen while the players are racing.
    const dim = world && world.raceMode ? 0.1 : 1;
    if (v.tail)
      v.tail.emissiveIntensity =
        (this._tailBase + this._brakeLights * 3.4) * dim;
    if (this._headlights.length) {
      const lamp = damp(
        this._headlights[0].intensity,
        this._lampTarget,
        3.2,
        dt,
      );
      for (const l of this._headlights) l.intensity = lamp;
    }
    if (this._beam) {
      // The night ramp and the jump dim are damped apart, not multiplied into one
      // target: `airborne` flutters true/false over a kerb or a ramp lip, and the
      // raw switch made the pool stutter — the flash the reports describe.
      // Reaching further with speed is what a long beam does, and keeps the pool
      // out of the car's own reflection.
      this._beamAir = damp(this._beamAir, this.airborne ? 0.62 : 1, 5, dt);
      const want = clamp((this.night - 0.08) / 0.42, 0, 1) * this._beamAir;
      this._beamLit = damp(this._beamLit, want, 4.5, dt);
      const b = this._beam;
      b.visible = this._beamLit > 0.012;
      b.material.opacity = this._beamLit * 0.26;
      b.scale.z = 24 + clamp(this.speedMs / 62, 0, 1) * 10;
      // The pool lies flat on the road; the body does not. Left coupled to the
      // root's pitch the far end dug into the tarmac over a crest and depth
      // testing cut the quad out, then let it back through.
      b.rotation.x = -this.rampPitch;
    }

    this._updateShadowBlob(world);
    this._syncTransform();

    if (this.impact > 0) {
      const imp = this.impact;
      this.impact = 0;
      return { impact: imp };
    }
    return null;
  }

  // The sun's depth map is refreshed on a cadence to keep the shadow pass off the
  // frame budget, so a car inside it casts a shadow where it *was*: six metres
  // adrift at 200 km/h. A walking pace is where that offset stops being readable
  // against the body, so the car leaves the map there and its footprint — welded to
  // the body, so it cannot lag — carries the shadow from then on.
  _updateShadowBlob(world) {
    const blob = this.visual.shadowBlob;
    if (!blob) return;
    const mapped = this.speedKmh < 16;
    if (mapped !== this._castsShadow) {
      this._castsShadow = mapped;
      for (const o of this._casters) o.castShadow = mapped;
    }
    const dir = world && world.sky ? world.sky.lightDir : null;
    const up = dir ? Math.max(dir.y, 0.02) : 0.6;
    const air = clamp(this.y - (this._groundY ?? 0), 0, 3.2);
    // A low sun throws the shape sideways and the higher the body the further it
    // travels; that offset is in world metres, so it has to be turned back into
    // the car's own frame before it can move a child of the body.
    const reach = clamp((this.dims.height * 0.85) / up, 0, 5.2);
    const wx = dir ? -dir.x * reach : 0;
    const wz = dir ? -dir.z * reach : 0;
    const c = Math.cos(this.yaw),
      s = Math.sin(this.yaw);
    const lift = air / 3.2;
    blob.position.set(wx * c - wz * s, 0.045 - air, wx * s + wz * c);
    const spread = 1 + lift * 0.55;
    blob.scale.set(spread, 1, spread);
    // Fainter under a high sun, and it dissolves as the car leaves the ground —
    // a shadow that stays glued to a jumping car is the other half of the lag.
    const sunlit = clamp(up * 2.1, 0.18, 1);
    blob.material.opacity = (mapped ? 0.26 : 0.6) * sunlit * (1 - lift * 0.78);
  }

  _updateVertical(dt, world, f) {
    const half = this.dims.wheelbase * 0.5;
    const hMid = world.groundHeightAt(this.pos.x, this.pos.z, this.y);
    const hF = world.groundHeightAt(
      this.pos.x + f.x * half,
      this.pos.z + f.z * half,
      this.y,
    );
    const hR = world.groundHeightAt(
      this.pos.x - f.x * half,
      this.pos.z - f.z * half,
      this.y,
    );
    // rotation.x positive tips the nose down (local +Z), so invert the slope.
    // A wheel that has passed the lip samples the void far below the car. That is
    // not slope, and reading it as one pitched the car nose-down on the take-off
    // frame — the opposite of a jump. An unsupported wheel carries no pitch.
    const hf = hF > hMid - 1.4 ? hF : hMid;
    const hr = hR > hMid - 1.4 ? hR : hMid;
    const groundPitch = -Math.atan2(hf - hr, this.dims.wheelbase);

    if (this.airborne) {
      this.vy -= 16 * dt;
      // Wheels unloaded and the engine running out on nothing: the tailpipes keep
      // throwing flame for the whole jump. The old gate on `throttle > 0.2` left a
      // car that sailed off a lip off-throttle with a single pop at take-off and a
      // clean pipe for the rest of the flight.
      this._flameT = Math.max(this._flameT, this.throttle > 0.2 ? 0.12 : 0.06);
      this.y += this.vy * dt;
      // rotation.x negative is nose-up: climbing lifts the nose, falling drops it.
      this.rampPitch = damp(
        this.rampPitch,
        clamp(-this.vy * 0.026, -0.3, 0.32),
        3.4,
        dt,
      );
      if (this.y <= hMid) {
        const fall = Math.max(0, -this.vy);
        this.y = hMid;
        this._groundY = hMid;
        // A hard landing is taken by the suspension: the wheels compress, the
        // car hops a little and the nose settles onto the new slope over the
        // next frames rather than snapping upright in one.
        this.vy = fall > 6.5 ? fall * 0.13 : 0;
        this.airborne = this.vy > 0.2;
        // Any sideways speed built up while flying is scrubbed on contact, or the
        // tyres would catch the rear the instant the car comes back down.
        this.vLat *= fall > 5 ? 0.42 : 0.68;
        if (fall > 3.5) {
          this.landImpact = fall;
          this.vLong *= 0.965;
          this.impact = Math.max(this.impact, clamp(fall * 0.6, 1.5, 9));
          this.applyDamage(clamp(fall * 1.1, 1.5, 16));
          if (this.isPlayer && this.audio)
            this.audio.crash(clamp(fall / 16, 0.25, 1));
          if (this.effects)
            this.effects.sparkBurst(
              this.pos.x,
              hMid + 0.35,
              this.pos.z,
              14,
              0,
              0,
              1.1,
            );
        }
      }
      return;
    }

    const prev = this._groundY ?? hMid;
    this._groundY = hMid;
    const climb = hMid - prev;

    // Ground fell away faster than the suspension can follow — the ramp lip.
    // The launch comes from the slope the car is actually standing on: driving
    // speed times the sine of the face angle. Reading only the lag-filtered climb
    // rate cost most of the vertical speed, so a big lip threw the car short.
    if (hMid < this.y - 0.18 && this.speedMs > 4) {
      this.airborne = true;
      this._flameT = Math.max(this._flameT, 0.3);
      const noseUp = Math.max(0, -this.rampPitch);
      this.vy = clamp(
        Math.max(this.speedMs * Math.sin(noseUp), this._climbRate),
        0,
        26,
      );
      this._climbRate = 0;
      return;
    }

    // Follow the surface, but clamp the rise so ramp faces cannot teleport the car.
    if (hMid >= this.y) this.y = Math.min(hMid, this.y + 30 * dt);
    else this.y = Math.max(hMid, this.y - 30 * dt);
    this._climbRate = damp(this._climbRate, climb / Math.max(dt, 1e-4), 12, dt);
    this.rampPitch = damp(this.rampPitch, groundPitch, 14, dt);
  }

  _collide(dt, world, f, l, atY) {
    const vel = this._collisionVel;
    vel.x = f.x * this.vLong + l.x * this.vLat;
    vel.z = f.z * this.vLong + l.z * this.vLat;
    const r = this.halfWidth * 0.94;
    let hit = null;
    let hardest = 0;
    const c = this._collisionProbe;
    for (const off of this._collisionOffsets) {
      const cx = this.pos.x + f.x * off;
      const cz = this.pos.z + f.z * off;
      c.x = cx;
      c.z = cz;
      const res = world.collideCircle(c, r, vel, atY);
      this.pos.x += c.x - cx;
      this.pos.z += c.z - cz;
      if (res) {
        hardest = Math.max(hardest, res.impact);
        hit = res;
        if (this.effects)
          this.effects.sparkBurst(
            c.x,
            0.7,
            c.z,
            10 + Math.min(14, res.impact * 1.4),
            res.nx,
            res.nz,
            Math.min(1.8, 0.6 + res.impact * 0.08),
          );
      }
    }
    if (hardest > 0) {
      // The world has already taken the velocity into the wall out of `vel`, so
      // writing the body-frame components back is what stops the car ploughing
      // through the facade — that part runs on every contact. The PENALTY must
      // not, because `impact` is an approach speed and a car scrubbing along a
      // barrier re-creates a small one every single frame: the tyres push it in,
      // the resolver pushes it out, forever. Measured on a slide down a building
      // face, 150 of 150 frames reported a contact and the peak was 0.07 m/s —
      // a fortieth of the 2.5 the camera shake and the damage already refuse to
      // fire below — yet each one cut yaw rate by 28%. Rotation was gone in 0.3 s
      // and the car pinned itself to the wall. That pulse, landing exactly where
      // a drift ends up, is the shudder the driver calls shaking.
      //
      // The bite therefore ramps in over the same range the rest of the game
      // treats as a real hit, so a graze keeps the slide alive and anything at
      // 2.5 or above behaves exactly as it did before.
      const bite = clamp((hardest - 0.4) / 2.1, 0, 1);
      const scrub = 1 - (1 - clamp(1 - hardest * 0.024, 0.58, 0.97)) * bite;
      this.vLong = (vel.x * f.x + vel.z * f.z) * scrub;
      this.vLat = (vel.x * l.x + vel.z * l.z) * scrub;
      this.yawRate *= 1 - 0.28 * bite;
    }
    if (hit && this.collisionCooldown <= 0) {
      this.collisionCooldown = 0.4;
      // Kerb brushes report a near-zero impact; only a real hit shakes the view.
      if (hardest > 2.5) this.impact = Math.max(this.impact, hardest);
      // Scrapes and kerb taps cost nothing; only a real hit into a solid wall
      // or building takes condition off the car.
      const dmg = clamp((hardest - 2.6) * 1.6, 0, 18);
      if (dmg > 0.05) {
        this.fuel = Math.max(0, this.fuel - clamp(hardest * 0.22, 0.6, 5));
        this.applyDamage(dmg);
      }
      if (this.isPlayer && this.audio)
        this.audio.crash(clamp(hardest / 14, 0.3, 1.4));
    }
  }

  _animate(dt, sliding, wheelspin) {
    const spinDelta = (this.vLong / this.radius) * dt;
    this.wheelSpin += spinDelta;
    for (const w of this._wheels) {
      w.spin.rotation.z = -this.wheelSpin;
      if (w.front) w.steer.rotation.y = this.steerAngle * 1.12;
    }

    // On the ground the body leans with the load in the tyres. In the air that
    // load is gone, so the springs extend and the shell settles back to neutral
    // — the visual cue that tells the driver the car is flying.
    const relax = this.airborne ? 2.6 : 5.5;
    const rollTarget = this.airborne
      ? 0
      : clamp(this.latAccel * 0.014, -0.1, 0.1);
    const pitchTarget = this.airborne
      ? 0
      : clamp(this.longAccel * 0.012 + (wheelspin ? -0.012 : 0), -0.055, 0.055);
    this.bodyRoll = damp(this.bodyRoll, rollTarget, relax, dt);
    this.bodyPitch = damp(
      this.bodyPitch,
      pitchTarget,
      this.airborne ? 2.6 : 6.5,
      dt,
    );
    const body = this.visual.body;
    if (body) {
      body.rotation.x = this.bodyRoll;
      body.rotation.z = this.bodyPitch;
      const settle =
        Math.abs(Math.sin(this.wheelSpin * 0.7)) *
        clamp(this.speedKmh / 260, 0, 1) *
        0.004;
      this.heave = damp(this.heave, -settle, 8, dt);
      body.position.y = 0.5 + this.visual.rideHeight + this.heave;
    }

    // At zero condition the engine is done, and the bonnet goes up with it. The
    // hinge is damped rather than thrown so the panel lifts over about a second;
    // the assembly is switched off entirely until then, so a healthy car — and
    // every traffic car — pays nothing for it.
    if (this.visual.hood) {
      this.hoodOpen = damp(this.hoodOpen, this.damage >= 99.5 ? 1 : 0, 2.6, dt);
      this.visual.hood.group.visible = this.hoodOpen > 0.015;
      this.visual.hood.hinge.rotation.z = this.hoodOpen * 0.44;
    }

    if (!this.effects) return;
    // Only a dead car smokes. Any earlier tier read as the body "glitching"
    // while the condition gauge still had life in it.
    if (this.damage >= 99.5) {
      this._damageTimer = (this._damageTimer ?? 0) - dt;
      if (this._damageTimer <= 0) {
        this._damageTimer = 0.12;
        const hoodF = this._lastF;
        this.effects.smokePuff(
          this.pos.x + hoodF.x * this.dims.length * 0.34,
          this.y + 0.9,
          this.pos.z + hoodF.z * this.dims.length * 0.34,
          3,
          0.7,
          0.22,
        );
      }
    }
    const speed = Math.abs(this.vLong);
    const f = this._lastF;
    const l = this._lastL;
    const W = this.def.shape.width;
    const rearOffset = -this.dims.wheelbase / 2;

    if ((sliding || (this.handbrake && speed > 3)) && speed > 2.5) {
      this._skidAccum += speed * dt;
      for (let i = 0; i < 2; i++) {
        const side = i === 0 ? -1 : 1;
        const wx = this.pos.x + f.x * rearOffset - l.x * side * (W / 2 - 0.1);
        const wz = this.pos.z + f.z * rearOffset - l.z * side * (W / 2 - 0.1);
        const prev = this._skidPrev[i];
        if (prev) {
          const d = Math.hypot(wx - prev.x, wz - prev.z);
          if (d > 0.16 && d < 3.5) {
            this.effects.addSkid(
              prev.x,
              prev.z,
              wx,
              wz,
              0.3,
              clamp(this.wheelSlip + 0.35, 0, 1),
            );
            prev.x = wx;
            prev.z = wz;
          } else if (d >= 3.5) {
            prev.x = wx;
            prev.z = wz;
          }
        } else {
          this._skidPrev[i] = { x: wx, z: wz };
        }
        if (this._skidAccum > 0.5) {
          this.effects.smokePuff(
            wx,
            0.22,
            wz,
            1,
            0.9 + this.wheelSlip,
            this.surface.type === "grass" ? 0.5 : 0.74,
          );
        }
      }
      if (this._skidAccum > 0.5) this._skidAccum = 0;
      this._smokeTimer = 0;
    } else {
      this._skidPrev[0] = null;
      this._skidPrev[1] = null;
      this._skidAccum = 0;
    }

    if (wheelspin) {
      this._smokeTimer -= dt;
      if (this._smokeTimer <= 0) {
        this._smokeTimer = 0.055;
        const side = Math.random() < 0.5 ? -1 : 1;
        const wx = this.pos.x + f.x * rearOffset - l.x * side * (W / 2 - 0.1);
        const wz = this.pos.z + f.z * rearOffset - l.z * side * (W / 2 - 0.1);
        this.effects.smokePuff(wx, 0.25, wz, 2, 1.3, 0.8);
      }
    }

    // Unburnt fuel out of the tailpipes — a gear change or a jump unloads the
    // drivetrain and the exhaust throws fire for a few frames afterwards. Emitted
    // from each pipe's own lateral offset so a quad-tip car spits from four holes
    // and an EV, which has none, stays clean whatever its driver does with the
    // shifter.
    if (this._flameT > 0) {
      this._flameT = Math.max(0, this._flameT - dt);
      if (this._pipes.length) {
        this._exhaustTimer -= dt;
        if (this._exhaustTimer <= 0) {
          this._exhaustTimer = 0.042;
          const rear = this.dims.length * 0.5 + 0.14;
          const pipeHeight = 0.3;
          const pitch = this.rampPitch || 0;
          const cp = Math.cos(pitch);
          const sp = Math.sin(pitch);
          const rearOffset = -rear * cp + pipeHeight * sp;
          const ey = this.y + pipeHeight * cp + rear * sp;
          const jetForward = cp;
          const jetUp = -sp;
          for (const q of this._pipes) {
            const ex = this.pos.x + f.x * rearOffset + l.x * q * W;
            const ez = this.pos.z + f.z * rearOffset + l.z * q * W;
            this.effects.exhaustPop(ex, ey, ez, f.x * jetForward, f.z * jetForward, jetUp);
          }
        }
      }
    }

    if (this.boosting && this._pipes.length) {
      this._nitroTimer -= dt;
      if (this._nitroTimer <= 0) {
        this._nitroTimer = 0.02;
        // The bore mouth, at the pipe's own height and lateral offset: nitro is
        // burnt fuel leaving the exhaust, so it has to start at the tip the driver
        // can see rather than floating out of the bodywork above or around it.
        const rear = this.dims.length * 0.5 + 0.13;
        const pipeHeight = 0.3;
        const pitch = this.rampPitch || 0;
        const cp = Math.cos(pitch);
        const sp = Math.sin(pitch);
        const rearOffset = -rear * cp + pipeHeight * sp;
        const ey = this.y + pipeHeight * cp + rear * sp;
        const jetForward = cp;
        const jetUp = -sp;
        const cvx = f.x * this.vLong + l.x * this.vLat;
        const cvz = f.z * this.vLong + l.z * this.vLat;
        for (const q of this._pipes) {
          const ex = this.pos.x + f.x * rearOffset + l.x * q * W;
          const ez = this.pos.z + f.z * rearOffset + l.z * q * W;
          this.effects.nitroFlame(
            ex,
            ey,
            ez,
            f.x * jetForward,
            f.z * jetForward,
            cvx,
            cvz,
            jetUp,
            0,
          );
        }
      }
    }
  }

  _syncTransform() {
    this.root.position.set(this.pos.x, this.y, this.pos.z);
    this.root.rotation.y = this.yaw;
    this.root.rotation.x = this.rampPitch;
  }

  /** State packet for the audio engine. */
  audioState() {
    return {
      rpm: this.rpm,
      throttle: this.throttle,
      speed: this.speedMs,
      slip: this.wheelSlip,
      boosting: this.boosting,
      gear: this.gear,
      active: this.isPlayer,
    };
  }

  setDriverLabel(name) {
    if (this._driverLabel) {
      this.root.remove(this._driverLabel);
      this._driverLabel.material.map?.dispose();
      this._driverLabel.material.dispose();
    }
    const canvas = document.createElement("canvas");
    canvas.width = 512; canvas.height = 96;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "rgba(4, 9, 14, 0.86)";
    ctx.roundRect(6, 8, 500, 80, 16); ctx.fill();
    ctx.font = "700 34px Arial"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillStyle = "#ffffff";
    ctx.fillText(String(name || "DRIVER").slice(0, 24), 256, 48);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
    sprite.position.set(0, 3.6, 0); sprite.scale.set(4.8, 0.9, 1);
    sprite.renderOrder = 20;
    this.root.add(sprite);
    this._driverLabel = sprite;
  }

  dispose() {
    if (this._driverLabel) {
      this.root.remove(this._driverLabel);
      this._driverLabel.material.map?.dispose();
      this._driverLabel.material.dispose();
      this._driverLabel = null;
    }
    this.scene.remove(this.root);
    disposeCarModel(this.visual);
    if (this._beam) {
      // The quad and the canvas are shared by every car; only this car's
      // material belongs to it.
      this._beam.material.dispose();
      this._beam.removeFromParent();
      this._beam = null;
    }
    for (const light of this._headlights) {
      light.target.removeFromParent();
      light.removeFromParent();
    }
    this._headlights.length = 0;
  }
}
