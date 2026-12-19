// Module responsibility: chase camera modes and cinematic camera motion.
import * as THREE from "three";
import { clamp, damp, smoothstep, wrapAngle } from "../util.js";

const UP = new THREE.Vector3(0, 1, 0);

export class ChaseCamera {
  constructor(camera, world) {
    this.camera = camera;
    this.world = world;
    this.mode = "chase";
    this.pos = new THREE.Vector3(0, 5, -10);
    this.look = new THREE.Vector3();
    this.camYaw = 0;
    this.orbitYaw = 0;
    this.orbitPitch = 0;
    this.manualTimer = 0;
    this.fov = 62;
    this.trauma = 0;
    this.roll = 0;
    this.t = 0;
    this.distanceScale = 1;
    this.orbitAngle = 0;
    this.snapDone = false;
  }

  setMode(mode) {
    this.mode = mode;
  }

  addShake(amount) {
    this.trauma = Math.min(1, this.trauma + amount);
  }

  snap(car) {
    const f = car.forward();
    const cy = car.y || 0;
    this.pos.set(car.pos.x - f.x * 6.6, 2.5 + cy, car.pos.z - f.z * 6.6);
    this.look.set(car.pos.x + f.x * 4, 1.1 + cy, car.pos.z + f.z * 4);
    this.camYaw = car.yaw;
    // A camera re-used by a new session inherits the last one's residue, and the
    // host cell is the only view that gets handed an already-used object. An
    // uncleared trauma offset or mouse-orbit angle starts the session with a lean
    // that the damping then spends seconds fighting — which reads as shaking.
    this.trauma = 0;
    this.orbitYaw = 0;
    this.orbitPitch = 0;
    this.t = 0;
    this.camera.position.copy(this.pos);
    this.snapDone = true;
  }

  update(dt, car, input) {
    // Rendering may follow several fixed simulation steps. A large catch-up
    // delta would make the chase rig jump toward its target in one frame.
    const viewDt = clamp(Number.isFinite(dt) ? dt : 1 / 60, 0, 1 / 30);
    this.t += viewDt;
    this.trauma = Math.max(0, this.trauma - viewDt * 1.9);

    if (input && this.mode === "chase") {
      const { dx, dy } = input.consumeMouse();
      if (dx || dy) {
        this.orbitYaw -= dx * 0.0055;
        this.orbitPitch = clamp(this.orbitPitch + dy * 0.004, -0.35, 0.7);
        this.manualTimer = 1.6;
      }
      this.manualTimer = Math.max(0, this.manualTimer - dt);
      if (this.manualTimer <= 0 && !input.dragging) {
        this.orbitYaw = damp(this.orbitYaw, 0, 2.2, viewDt);
        this.orbitPitch = damp(this.orbitPitch, 0, 2.2, viewDt);
      }
    }

    if (this.mode === "cinematic") return;
    if (this.mode === "orbit") {
      this.updateOrbit(dt);
      return;
    }

    if (this.mode === "hood") {
      const f = car.forward();
      const cy = car.y || 0;
      // Rigid mount on the bonnet, just ahead of the windscreen. Any positional
      // damping (even 14/s) left the eye trailing metres behind a fast car,
      // which dragged it back inside the dark cabin glass.
      const nose = car.dims && car.dims.length ? car.dims.length * 0.24 : 1.1;
      this.pos.x = car.pos.x + f.x * nose;
      // Height is the one axis that can be smoothed without falling behind: x/z
      // are the car's own travel, but `heave` is suspension noise at wheel frequency.
      // In split only player one can reach this mode (the camera keys are bound to
      // the keyboard), so raw heave put a vibration in his view that no guest had.
      this.pos.y = damp(this.pos.y, 1.16 + cy + car.heave * 0.5, 16, viewDt);
      this.pos.z = car.pos.z + f.z * nose;
      // Azimuth follows the car exactly; only the horizon line gets a little
      // smoothing so bumps do not make the view strobe.
      const lookX = car.pos.x + f.x * 24;
      const lookZ = car.pos.z + f.z * 24;
      if (!this._hoodInit) {
        this._hoodInit = true;
        this.look.set(lookX, 0.98 + cy, lookZ);
      }
      this.look.x = lookX;
      this.look.z = lookZ;
      this.look.y = damp(this.look.y, 0.98 + cy, 18, viewDt);
      this.fov = damp(this.fov, 68 + Math.min(12, car.speedKmh * 0.05), 5, viewDt);
      this.roll = damp(
        this.roll,
        clamp(-car.bodyRoll * 0.55, -0.07, 0.07),
        5,
        viewDt,
      );
      this._apply();
      return;
    }
    if (this.mode === "cockpit") {
      const f = car.forward();
      const left = car.left();
      const cy = car.y || 0;
      const eye = car.dims && car.dims.length ? car.dims.length * 0.02 : 0;
      this.pos.x = car.pos.x + f.x * eye + left.x * -0.14;
      this.pos.y = damp(this.pos.y, 1.08 + cy + car.heave * 0.25, 15, viewDt);
      this.pos.z = car.pos.z + f.z * eye + left.z * -0.14;
      const lookAhead = 18 + Math.min(8, car.speedKmh * 0.035);
      this.look.x = car.pos.x + f.x * lookAhead + left.x * -0.12;
      this.look.y = damp(this.look.y, 1.13 + cy + car.bodyPitch * 0.5, 12, viewDt);
      this.look.z = car.pos.z + f.z * lookAhead + left.z * -0.12;
      this.fov = damp(this.fov, 72 + Math.min(5, car.speedKmh * 0.02), 5, viewDt);
      this.roll = damp(
        this.roll,
        clamp(-car.bodyRoll * 0.32, -0.045, 0.045),
        5,
        viewDt,
      );
      this._apply();
      return;
    }
    this._hoodInit = false;

    const speed = car.speedKmh;
    const f = car.forward();

    const sideYaw =
      this.mode === "left"
        ? -Math.PI / 2
        : this.mode === "right"
          ? Math.PI / 2
          : this.mode === "rear"
            ? Math.PI
            : 0;

    const driftAmt = clamp(car.driftBlend || 0, 0, 1);
    // Only swing the camera into an actual slide; following raw slip made the
    // view wobble on every small steering correction.
    const drift =
      clamp(car.slipAngle * 0.8, -0.55, 0.55) * clamp(driftAmt * 1.3, 0, 1);
    const targetYaw = car.yaw + sideYaw + (sideYaw ? 0 : this.orbitYaw + drift);
    const yawFollow = sideYaw ? 7.5 : 5.4 + 2.6 * driftAmt;
    this.camYaw +=
      wrapAngle(targetYaw - this.camYaw) * (1 - Math.exp(-yawFollow * viewDt));

    const dist =
      (sideYaw ? 8.2 : 6.3 + Math.min(3.4, speed * 0.018)) * this.distanceScale;
    const height =
      (sideYaw ? 1.9 : 2.25) +
      Math.min(1.5, speed * 0.006) +
      (sideYaw ? 0 : this.orbitPitch * 5);
    const carY = car.y || 0;

    const desired = this._desired || (this._desired = new THREE.Vector3());
    // Cruising keeps the old soft vertical sag; a jump is tall enough that the
    // camera has to climb with the car or the frame empties out under it.
    const lift = car.airborne ? 1 : 0.92;
    // On a parkour deck the tail of the chase view reaches back into the tower
    // it just climbed, and the pull-out only moves XZ, so the camera ended up
    // inside the building under the car. Above a low climb the view rides with
    // the deck instead of sagging behind it, and the pull-back shortens so it
    // stays over the roof rather than over the wall.
    const elev = clamp((carY - 5) / 14, 0, 1);
    const eDist = dist * (1 - 0.3 * elev);
    const eDx = Math.sin(this.camYaw) * eDist;
    const eDz = Math.cos(this.camYaw) * eDist;
    desired.set(
      car.pos.x - eDx,
      height + carY * (lift + (1 - lift) * elev) + 1.6 * elev,
      car.pos.z - eDz,
    );

    if (this.world && this.world.collideCircle) {
      const p = { x: desired.x, z: desired.z };
      const hit = this.world.collideCircle(p, 0.85, null, carY + height);
      if (hit) {
        desired.x = p.x;
        desired.z = p.z;
        desired.y = Math.max(desired.y, height + carY + 0.4);
      }
      desired.x = clamp(desired.x, -1260, 1100);
      desired.z = clamp(desired.z, -1260, 1260);
    }
    if (elev > 0) desired.y = Math.max(desired.y, carY + 1.15);
    desired.y = Math.max(1.1, desired.y);

    if (!this.snapDone) {
      this.snap(car);
    }

    // Keep the chase rig close during hard acceleration. The old 6..10/s
    // damping visibly trailed a fast launch by several metres on low-FPS
    // frames, making steering feel delayed even when physics was current.
    const follow = smoothstep(0, 60, speed) * 6 + 10;
    this.pos.x = damp(this.pos.x, desired.x, follow, viewDt);
    this.pos.y = damp(this.pos.y, desired.y, car.airborne ? 9 : 4.5, viewDt);
    this.pos.z = damp(this.pos.z, desired.z, follow, viewDt);

    const lookAhead = clamp(3 + speed * 0.055, 3, 12);
    // Rear camera sits ahead of the car and points back down the road.
    const lookDir = this.mode === "rear" ? -1 : 1;
    const lookTarget = this._look || (this._look = new THREE.Vector3());
    lookTarget.set(
      car.pos.x +
        f.x * lookAhead * lookDir +
        car.left().x * clamp(car.vLat * 0.25, -3, 3),
      1.05 + carY + car.bodyPitch * 2,
      car.pos.z +
        f.z * lookAhead * lookDir +
        car.left().z * clamp(car.vLat * 0.25, -3, 3),
    );
    this.look.x = damp(this.look.x, lookTarget.x, 14, viewDt);
    this.look.y = damp(this.look.y, lookTarget.y, 10, viewDt);
    this.look.z = damp(this.look.z, lookTarget.z, 14, viewDt);

    const targetFov =
      60 +
      16 * Math.pow(clamp(speed / 300, 0, 1), 0.9) +
      (car.boosting ? 4 : 0) +
      3.5 * clamp(car.driftBlend || 0, 0, 1);
    this.fov = damp(this.fov, targetFov, 3.2, viewDt);

    const targetRoll = clamp(
      -car.bodyRoll * 0.35 - car.steerAngle * 0.03,
      -0.06,
      0.06,
    );
    this.roll = damp(this.roll, targetRoll, 4, viewDt);

    this._apply();
  }

  updateCinematic(dt, car, progress, radiusBase = 11) {
    const p = clamp(progress, 0, 1);
    const angle = car.yaw + Math.PI * 0.82 + p * 1.5;
    const radius = radiusBase - p * 3.2;
    const height = 0.95 + p * 1.45;
    const cx = car.pos.x + Math.sin(angle) * radius;
    const cz = car.pos.z + Math.cos(angle) * radius;
    this.pos.x = damp(this.pos.x, cx, 3.2, dt);
    this.pos.y = damp(this.pos.y, height, 3.2, dt);
    this.pos.z = damp(this.pos.z, cz, 3.2, dt);
    this.look.x = damp(this.look.x, car.pos.x - car.forward().x * 0.8, 4, dt);
    this.look.y = damp(this.look.y, 0.85, 4, dt);
    this.look.z = damp(this.look.z, car.pos.z - car.forward().z * 0.8, 4, dt);
    this.fov = damp(this.fov, 46 + p * 8, 3, dt);
    this.roll = damp(this.roll, 0, 3, dt);
    this._apply();
  }

  orbitAround(dt, center, radius = 8, height = 2.4, speed = 0.28) {
    this.mode = "orbit";
    this._orbitCenter = center;
    this._orbitRadius = radius;
    this._orbitHeight = height;
    this._orbitSpeed = speed;
    this.orbitAngle = Math.atan2(this.pos.x - center.x, this.pos.z - center.z);
    this._orbitInit = false;
    this.updateOrbit(dt);
  }

  updateOrbit(dt) {
    const c = this._orbitCenter;
    if (!c) return;
    this.orbitAngle += (this._orbitSpeed || 0.25) * dt;
    const r = this._orbitRadius || 8;
    const h = this._orbitHeight || 2.4;
    this.pos.x = c.x + Math.sin(this.orbitAngle) * r;
    this.pos.z = c.z + Math.cos(this.orbitAngle) * r;
    this.pos.y = h;
    this.look.set(c.x, 0.75, c.z);
    this.fov = damp(this.fov, 40, 4, dt);
    this.roll = 0;
    this._apply();
  }

  _apply() {
    const cam = this.camera;
    cam.up.copy(UP);
    if (this.trauma > 0.001) {
      // Re-based from `this.pos` every shaken frame. Comparing the shaken camera
      // back against the target let a sub-centimetre wobble survive the guard and
      // seed the next frame, which is a drift no other viewport can get.
      cam.position.copy(this.pos);
      const s = this.trauma * this.trauma;
      const t = this.t * 42;
      cam.position.x += Math.sin(t * 1.7) * 0.12 * s;
      cam.position.y += Math.sin(t * 2.3 + 1.1) * 0.09 * s;
      cam.position.z += Math.cos(t * 1.9) * 0.12 * s;
    } else {
      // Unconditional. This used to be gated on the gap exceeding 2 cm, which
      // froze the eye whenever the damped target crept closer than that and then
      // let it jump the whole band in one step — a freeze-pop-freeze cycle, while
      // the lookAt below kept swinging the view around the stale position. The
      // measurement that caught it: player one's eye sat 1.9 cm from its target,
      // pressed against the guard, every single substep. Three float writes are
      // not worth a band of visible jitter.
      cam.position.copy(this.pos);
    }
    cam.lookAt(this.look);
    if (Math.abs(this.roll) > 0.0004) cam.rotateZ(this.roll);

    if (Math.abs(cam.fov - this.fov) > 0.01) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }
  }
}
