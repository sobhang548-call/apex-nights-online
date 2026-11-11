import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  RACES, RACE_BY_ID, CAR_BY_ID, emptyCosmetics,
} from '../data.js';
import { clamp, wrapAngle, createCanvas } from '../util.js';
import { writeSave } from '../storage.js';
import { Vehicle } from '../car/vehicle.js';
import { obbNormal } from './traffic.js';

const INTRO_TIME = 3.4;
const COUNTDOWN_STEP = 0.9;
const GATE_RADIUS = 16;
// A driver taking a wider line than a checkpoint's centre is credited as soon as
// his own continuous course distance reaches that checkpoint. Without such a path
// one missed circle left a driver aiming at a gate they would never pass again,
// and a split race — which waited for every driver — never ended. The distance is
// integrated frame by frame rather than read off the nearest projection, so a
// course whose legs run beside each other cannot drag a driver through several
// gates, or over the finish line, in one jump.
const MISS_SIDE = 34;
// Track the field gets once the first car is home, so one stranded driver can
// no longer hold the results screen shut.
const SPLIT_GRACE = 25;

// Street geometry: barriers sit just outside the tarmac on each side of the
// race route and stop short of every junction so corners stay open.
const GRID_HALF = 16;
const RING_HALF = 17;
const WALL_OFFSET = 2.2;
const WALL_TRIM = 19.5;
const WALL_TRIM_RING = 20.0;
const WALL_HEIGHT = 1.02;
const WALL_THICK = 0.55;
const WALL_TEX_LEN = 3.4;
// The racing line cuts each right-angle junction by this much per leg, which
// turns a 90° stop-and-go corner into two flowing 45° kinks.
const ROUTE_CHAMFER = 18;
// 45° face across the outside barrier corner so a car running wide glances off
// on a long diagonal instead of hooking the square edge.
const CORNER_BEVEL = 5.0;

function barrierTexture() {
  const { canvas, ctx } = createCanvas(128, 64);
  ctx.fillStyle = '#d9d6cf';
  ctx.fillRect(0, 0, 128, 64);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, 128, 64);
  ctx.clip();
  // Charcoal on off-white, the same language as the start-line chequers. Red was
  // the old hazard chevron, and a wall of it running the length of the course is
  // exactly the "red lights during the race" the player keeps asking to have
  // deleted — the barrier must read as track furniture, never as a signal.
  ctx.fillStyle = '#252b32';
  for (let x = -64; x < 192; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 64);
    ctx.lineTo(x + 32, 0);
    ctx.lineTo(x + 64, 0);
    ctx.lineTo(x + 32, 64);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  const grime = ctx.createLinearGradient(0, 0, 0, 64);
  grime.addColorStop(0, 'rgba(255,255,255,0.10)');
  grime.addColorStop(0.55, 'rgba(0,0,0,0)');
  grime.addColorStop(1, 'rgba(0,0,0,0.55)');
  ctx.fillStyle = grime;
  ctx.fillRect(0, 0, 128, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function checkerTexture() {
  const { canvas, ctx } = createCanvas(128, 32);
  const cell = 16;
  for (let x = 0; x < 8; x++) {
    for (let y = 0; y < 2; y++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? '#f2f3f0' : '#0b0e13';
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export class RaceManager {
  constructor(game) {
    this.game = game;
    this.phase = 'idle';
    this.race = null;
    this.rivals = [];
    this.time = 0;
    this.lap = 1;
    this.nextIdx = 0;
    this.position = 1;
    this.playerScore = 0;

    this.route = [];
    this.wallRoute = [];
    this._blockSegs = [];
    this._blockBounds = null;
    this._blockHalf = 18;
    this.routeLens = [];
    this.routeTotal = 0;
    this.gateS = [];
    this.gateHx = [];
    this.gateHz = [];
    this.closedLoop = false;
    this.finish = null;
    this.courseGroup = null;
    this.wallColliders = [];

    this.phaseTimer = 0;
    this.count = 3;
    this._goTimer = 0;
    this._lastRaceId = null;

    // Split-screen session state. When split is true the race is driven by
    // the local multiplayer cars instead of AI rivals and the player.
    this.split = false;
    this.splitPlayers = [];
    this._splitLaps = 2;
    this._splitGrace = null;
  }

  get active() {
    return this.phase !== 'idle';
  }

  get player() {
    return this.game.player;
  }

  get save() {
    return this.game.save;
  }

  get totalRacers() {
    return this.rivals.length + 1;
  }

  // ── session lifecycle ─────────────────────────────────────
  start(id) {
    const race = RACE_BY_ID[id];
    if (!race) {
      this.game.audio.deny();
      return;
    }
    this.abort();
    this.race = race;
    this._lastRaceId = id;
    this.lap = 1;
    this.nextIdx = 0;
    // A fresh course: the integrated distance is measured against this route only.
    this.courseS = undefined;
    this.coursePrev = undefined;
    this.time = 0;
    this.position = 1;
    this.playerScore = 0;
    this.phase = 'intro';
    this.phaseTimer = 0;
    this.count = 3;
    this.game.state = 'play';
    this.game.hud.hidePrompt();
    this.game.hud.hideResults();
    this.game.hud.setNav(null);
    if (this.game.nav) {
      this.game.nav.clear();
      this.game.nav.setBeaconVisible(false);
    }

    this._buildRoute();
    const p0 = this.route[0];
    const p1 = this.route[1] || race.gates[0];
    const yaw = Math.atan2(p1.x - p0.x, p1.z - p0.z);

    this.player.setPose(p0.x, p0.z, yaw);
    this.game.cameraMode = 'chase';
    this.game.camera.setMode('chase');
    this.game.camera.snap(this.player);

    this._spawnRivals(p0, yaw);
    this._buildCourseVisuals();
    this.game.hud.setObjective(`${race.name} · 1/${race.laps}`, this.distanceToFinish());

    this.game.hud.setRaceVisible(false);
    this.game.hud.setLetterbox(true);
    this.game.hud.showIntro(race, this._distanceKm(race), this.totalRacers, race.payout[0]);
    this.game.camera.setMode('cinematic');
    this.game.audio.ui();
  }

  // ── split-screen race ─────────────────────────────────────
  startSplit(id, opts = {}) {
    const base = RACE_BY_ID[id];
    const players = opts.players || [];
    if (!base || players.length < 1) return false;
    const laps = clamp(Math.round(opts.laps || this._splitLaps || 2), 1, 9);

    this.abort();
    this.split = true;
    this._splitLaps = laps;
    this._lastRaceId = id;
    this.race = { ...base, laps };
    this.rivals = [];
    this.splitPlayers = players.map((p, i) => ({
      name: p.name || `P${i + 1}`,
      vehicle: p.vehicle,
      gateIdx: 0,
      lap: 1,
      finished: false,
      finishTime: 0,
      score: 0,
      position: i + 1,
    }));
    this.phase = 'countdown';
    this.phaseTimer = 0;
    this.count = 3;
    this.time = 0;
    this._goTimer = 0;
    this._splitGrace = null;

    this.game.hud.hidePrompt();
    this.game.hud.hideResults();
    this.game.hud.setNav(null);
    this.game.hud.setRaceVisible(false);
    if (this.game.nav) {
      this.game.nav.clear();
      this.game.nav.setBeaconVisible(false);
    }

    this._buildRoute();
    const p0 = this.route[0];
    const p1 = this.route[1] || this.race.gates[0];
    const yaw = Math.atan2(p1.x - p0.x, p1.z - p0.z);
    this._placeSplitGrid(p0, yaw);

    this._buildCourseVisuals();
    this.game.audio.ui();
    this.game.audio.countdown(false);
    this.game.hud.showCountdown(3);
    return true;
  }

  // Everyone lines up abreast on the same start line, so the split-screen
  // grid is a fair drag rather than a staggered handicap.
  _placeSplitGrid(p0, yaw) {
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const world = this.game.world;
    const n = this.splitPlayers.length;
    const lane = n > 3 ? 3.1 : 3.7;
    this.splitPlayers.forEach((sp, i) => {
      const side = (i - (n - 1) / 2) * lane;
      const x = p0.x + rx * side;
      const z = p0.z + rz * side;
      sp.vehicle.setPose(x, z, yaw);
      sp.vehicle.y = world && world.groundHeightAt ? world.groundHeightAt(x, z, 0) : 0;
      sp.vehicle._groundY = sp.vehicle.y;
      sp.vehicle._syncTransform?.();
      const proj = this._projectRouteS(sp.vehicle.pos);
      sp.courseS = this._seamSafeS(proj.s, sp);
      sp.coursePrev = proj.s;
    });
    const first = this.splitPlayers[0] && this.splitPlayers[0].vehicle;
    if (this.game.multi) this.game.multi.snapCameras();
    if (first) {
      this.game.cameraMode = 'chase';
      this.game.camera.setMode('chase');
      this.game.camera.snap(first);
    }
  }

  restartSplit() {
    if (!this.split || !this.splitPlayers.length) return false;
    const players = this.splitPlayers.map((sp) => ({ name: sp.name, vehicle: sp.vehicle }));
    return this.startSplit(this._lastRaceId, { players, laps: this._splitLaps });
  }

  endSplit() {
    if (!this.split) return;
    this._disposeCourse();
    this.split = false;
    this.splitPlayers.length = 0;
    this.phase = 'idle';
    this.race = null;
    this.game.hud.hideCountdown();
    this.game.hud.setRaceVisible(false);
  }

  /** Race info for one split-screen cell, null outside a split race. */
  splitInfo(i) {
    if (!this.split || !this.splitPlayers[i] || !this.race) return null;
    const sp = this.splitPlayers[i];
    return {
      lap: Math.min(sp.lap, this.race.laps),
      laps: this.race.laps,
      position: sp.position,
      total: this.splitPlayers.length,
      time: this.time,
      finished: sp.finished,
      finishTime: sp.finishTime,
      countdown: this.phase === 'countdown' ? this.count : 0,
      go: this.phase === 'racing' && this._goTimer > 0,
      racing: this.phase === 'racing',
      grace: this._splitGrace > 0 ? Math.ceil(this._splitGrace) : 0,
    };
  }

  updateSplit(dt) {
    if (this.phase === 'idle') return;

    if (this.phase === 'countdown') {
      this.phaseTimer += dt;
      if (this.phaseTimer >= COUNTDOWN_STEP) {
        this.phaseTimer = 0;
        this.count--;
        if (this.count > 0) {
          this.game.hud.showCountdown(this.count);
          this.game.audio.countdown(false);
        } else {
          this.game.hud.showGo();
          this.game.audio.countdown(true);
          this.phase = 'racing';
          this.time = 0;
          this._goTimer = 1.2;
          const first = this.splitPlayers[0] && this.splitPlayers[0].vehicle;
          if (first) {
            this.game.camera.setMode('chase');
            this.game.camera.snap(first);
          }
        }
      }
      return;
    }

    if (this.phase !== 'racing') return;

    if (this._goTimer > 0) {
      this._goTimer -= dt;
      if (this._goTimer <= 0) this.game.hud.hideCountdown();
    }

    this.time += dt;
    const gates = this.race.gates;

    for (const sp of this.splitPlayers) {
      if (sp.finished) continue;
      this._splitGateStep(sp, gates, dt);
    }

    this._updateSplitStandings();
    if (this.splitPlayers.every((sp) => sp.finished)) {
      this._finishSplit();
      return;
    }
    // The checkered flag used to require every driver to pass every circle, so
    // the keyboard player who got home had to sit in a live race waiting for a
    // pad driver that could no longer reach a gate. Everyone gets the grace, then
    // the field is scored where it stands.
    if (this.splitPlayers.some((sp) => sp.finished)) {
      if (this._splitGrace === null) this._splitGrace = SPLIT_GRACE;
      this._splitGrace -= dt;
      if (this._splitGrace <= 0) this._finishSplit();
    }
  }

  // One credit decision per frame for one driver: the circle when it is close
  // enough, the gate plane once the car has driven past it.
  _splitGateStep(sp, gates, dt) {
    const idx = sp.gateIdx;
    const gate = gates[idx];
    const dx = sp.vehicle.pos.x - gate.x;
    const dz = sp.vehicle.pos.z - gate.z;
    const isFinish = idx === gates.length - 1 && sp.lap >= this.race.laps;
    // Checkpoints keep their circle — a car that touches the painted ring has
    // earned the split. The finish has no circle at all: it is credited only when
    // the driver's own course distance reaches the line, which is what "reached
    // the finish" means, and it is the same test for a keyboard and a pad.
    if (!isFinish && Math.hypot(dx, dz) < GATE_RADIUS) {
      this._awardSplit(sp, gate, 8);
      return;
    }
    if (this._gateReached(sp, sp.vehicle, idx, sp.lap, dt)) {
      this._awardSplit(sp, gate, 4);
    }
  }

  _awardSplit(sp, gate, sparks) {
    if (this.game.effects) this.game.effects.sparkBurst(gate.x, 1.4, gate.z, sparks, 0, 1, 0.7);
    sp.gateIdx++;
    if (sp.gateIdx >= this.race.gates.length) {
      sp.gateIdx = 0;
      sp.lap++;
      if (sp.lap > this.race.laps) {
        sp.finished = true;
        sp.finishTime = this.time;
        sp.vehicle.vLong = 0;
        sp.vehicle.vLat = 0;
        sp.vehicle.yawRate = 0;
        this.game.hud.toast(`${sp.name}`, 'CHECKERED FLAG', 'Waiting on the field', '');
      }
    }
  }

  // A closed circuit's projection restarts at zero on the seam, which is where
  // the grid stands. A car parked a metre the wrong side of it reads as nearly a
  // full lap, and since every gate of the course sits under that number, a driver
  // who has not touched the throttle can satisfy them all at once. Unwrap the
  // first reading against the gate the car is actually aiming at, so the grid
  // starts a few metres short of gate one like any other standing start.
  _seamSafeS(s, holder) {
    const total = this.routeTotal || 0;
    if (!this.closedLoop || total <= 0) return s;
    const idx = holder.gateIdx !== undefined ? holder.gateIdx : holder.nextIdx;
    const gs = this.gateS && this.gateS[idx];
    if (gs === undefined) return s;
    const ref = gs - 1;
    let d = (s - ref) % total;
    if (d > total / 2) d -= total;
    else if (d < -total / 2) d += total;
    return ref + d;
  }

  // One driver's course distance, integrated from the step-to-step change of his
  // projection and unwrapped at a circuit's seam. A projection that suddenly lands
  // somewhere else — the leg beside the finish, a chamfer cut hard — contributes
  // only what the car could really have covered, so the score keeps up with the
  // driver without ever overtaking him.
  _advanceCourseS(holder, vehicle, dt) {
    const proj = this._projectRouteS(vehicle.pos);
    const total = this.routeTotal || 1;
    if (holder.courseS === undefined) {
      holder.courseS = this._seamSafeS(proj.s, holder);
      holder.coursePrev = proj.s;
      return proj;
    }
    let delta = proj.s - holder.coursePrev;
    if (this.closedLoop && total > 0) {
      if (delta < -total / 2) delta += total;
      else if (delta > total / 2) delta -= total;
    }
    // The chamfer lets a projection slide ahead of the car at a corner, so the
    // clamp is generous: three times the ground covered this step, floor of a
    // car-length. A real jump onto another leg is hundreds of metres.
    const reach = Math.max(12, (vehicle.speedMs || 0) * dt * 3 + 8);
    holder.courseS += clamp(delta, -reach, reach);
    holder.coursePrev = proj.s;
    return proj;
  }

  // True once the driver's course distance has reached gate `idx` for the current
  // lap while he is still standing on the route. Gates are strictly ordered, so a
  // driver can never be credited for a gate ahead of the one he is aiming at.
  _gateReached(holder, vehicle, idx, lap, dt) {
    const gs = this.gateS && this.gateS[idx];
    if (gs === undefined) return false;
    const proj = this._advanceCourseS(holder, vehicle, dt);
    if (proj.dist > MISS_SIDE) return false;
    return holder.courseS >= gs + (this.closedLoop ? (lap - 1) * this.routeTotal : 0);
  }

  _updateSplitStandings() {
    for (const sp of this.splitPlayers) {
      if (sp.finished) {
        sp.score = 1e6 - sp.finishTime;
      } else {
        sp.score = this._progress(sp.lap, sp.gateIdx, sp.vehicle.pos);
      }
    }
    const order = this.splitPlayers.slice().sort((a, b) => b.score - a.score);
    order.forEach((sp, i) => { sp.position = i + 1; });
  }

  _finishSplit() {
    this.phase = 'finished';
    this._splitGrace = null;
    const order = this.splitPlayers.slice().sort((a, b) => b.score - a.score);
    const results = order.map((sp, i) => ({
      position: i + 1,
      name: sp.name,
      time: sp.finished ? sp.finishTime : this.time,
      finished: sp.finished,
      lap: Math.min(sp.lap, this.race.laps),
      laps: this.race.laps,
    }));
    this.game.audio.finish();
    this.game.multi?.showSplitResults({ race: this.race, results });
    this.game.state = 'splitResults';
  }

  abort() {
    this._disposeRivals();
    this._disposeCourse();
    this.split = false;
    this.splitPlayers.length = 0;
    if (!this.race) {
      this.phase = 'idle';
      return;
    }
    this.game.hud.hideIntro();
    this.game.hud.hideCountdown();
    this.game.hud.setLetterbox(false);
    this.game.hud.setRaceVisible(false);
    this.phase = 'idle';
    this.race = null;
    this.rivals = [];
  }

  retry() {
    const id = this._lastRaceId || this.race?.id;
    if (!id) return;
    this.game.hud.hideResults();
    this.game.state = 'play';
    this.start(id);
  }

  continueToCity() {
    this.game.hud.hideResults();
    this.game.state = 'play';
    this.abort();
    this.game.cameraMode = this.game.cameraMode === 'hood' ? 'hood' : 'chase';
    this.game.camera.setMode(this.game.cameraMode);
    this.game.camera.snap(this.player);
    this.game._updateObjective?.();
  }

  // ── route ─────────────────────────────────────────────────
  _buildRoute() {
    const race = this.race;
    const graph = this.game.nav ? this.game.nav.graph : null;
    const pts = [{ x: race.start.x, z: race.start.z }];
    const push = (x, z) => {
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(last.x - x, last.z - z) > 0.75) pts.push({ x, z });
    };

    if (graph) {
      let prev = graph.nearest(race.start.x, race.start.z);
      if (Math.hypot(prev.x - race.start.x, prev.z - race.start.z) > 2) {
        push(prev.x, prev.z);
      }
      for (const gate of race.gates) {
        const goal = graph.nearest(gate.x, gate.z);
        const path = graph.shortest(prev, goal);
        if (path && path.length) {
          for (let i = 1; i < path.length; i++) push(path[i].x, path[i].z);
        } else {
          push(gate.x, gate.z);
        }
        prev = goal;
      }
    } else {
      for (const gate of race.gates) push(gate.x, gate.z);
    }

    const lastGate = race.gates[race.gates.length - 1];
    const nearStart = Math.hypot(lastGate.x - race.start.x, lastGate.z - race.start.z) < 2;
    const last = pts[pts.length - 1];
    this.closedLoop = !!(nearStart && Math.hypot(last.x - race.start.x, last.z - race.start.z) < 2);
    if (this.closedLoop) {
      last.x = race.start.x;
      last.z = race.start.z;
    }
    this.finish = this.closedLoop
      ? { x: race.start.x, z: race.start.z }
      : { x: lastGate.x, z: lastGate.z };

    // Barriers follow the original right-angle street grid; the racing line
    // gets its corners cut so the field flows through junctions instead of
    // stopping in them.
    this.roadHalf = GRID_HALF - WALL_OFFSET;
    this.wallRoute = pts.map((p) => ({ x: p.x, z: p.z }));
    this.route = this._chamferRoute(pts);
    this.routeLens = new Array(this.route.length).fill(0);
    let total = 0;
    for (let i = 1; i < this.route.length; i++) {
      total += Math.hypot(this.route[i].x - this.route[i - 1].x, this.route[i].z - this.route[i - 1].z);
      this.routeLens[i] = total;
    }
    this.routeTotal = total;

    // Gate distances along the racing line. Rivals score checkpoints by this
    // course distance: the chamfered line angles across each junction, so a
    // car can legitimately pass 20+ m from the painted gate and still deserve
    // the split. A circuit's final gate sits on the start line, so unwrap it
    // past the seam to keep the list monotonic.
    this.gateS = [];
    let prevGate = 0;
    for (const gate of race.gates) {
      let gs = this._projectRouteS(gate).s;
      while (gs < prevGate - 1) gs += this.routeTotal;
      this.gateS.push(gs);
      prevGate = gs;
    }

    // Unit heading of the racing line at each gate. The split and career finish
    // tests need to know which side of a gate a car has passed, and the chamfered
    // line — not the straight line between gates — is what the cars actually drive.
    this.gateHx = [];
    this.gateHz = [];
    for (const gs of this.gateS) {
      let hx = 0;
      let hz = 1;
      for (let k = 0; k < this.route.length - 1; k++) {
        if (this.routeLens[k + 1] < gs) continue;
        const dx = this.route[k + 1].x - this.route[k].x;
        const dz = this.route[k + 1].z - this.route[k].z;
        const l = Math.hypot(dx, dz);
        if (l > 1e-3) {
          hx = dx / l;
          hz = dz / l;
        }
        break;
      }
      this.gateHx.push(hx);
      this.gateHz.push(hz);
    }

    this._buildAiLine();
    this._buildTrafficBlock();
  }

  // The corridor streets are closed to street traffic while the event runs, so
  // NPC cars route around the course instead of flowing down the racing line.
  // The walls already stop a car crossing in from the side; this stops one
  // driving along the road the same way the racers are going.
  _buildTrafficBlock() {
    const r = this.wallRoute;
    const half = (this.roadHalf || 14) + 5;
    const segs = [];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 1; i < r.length; i++) {
      const a = r[i - 1], b = r[i];
      const dx = b.x - a.x, dz = b.z - a.z;
      const len2 = dx * dx + dz * dz;
      if (len2 < 1) continue;
      segs.push({
        ax: a.x, az: a.z, dx, dz, len2,
        minX: Math.min(a.x, b.x) - half, maxX: Math.max(a.x, b.x) + half,
        minZ: Math.min(a.z, b.z) - half, maxZ: Math.max(a.z, b.z) + half,
      });
      minX = Math.min(minX, a.x, b.x); maxX = Math.max(maxX, a.x, b.x);
      minZ = Math.min(minZ, a.z, b.z); maxZ = Math.max(maxZ, a.z, b.z);
    }
    this._blockSegs = segs;
    this._blockHalf = half;
    this._blockBounds = segs.length
      ? { minX: minX - half, maxX: maxX + half, minZ: minZ - half, maxZ: maxZ + half }
      : null;
  }

  // True when (x,z) sits on the race road (within the corridor half-width of the
  // barrier centerline). Cheap global-bounds reject first, then a per-segment
  // box, so a Dijkstra exploring the far side of the city pays almost nothing.
  closedToTraffic(x, z) {
    const b = this._blockBounds;
    if (!b) return false;
    if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) return false;
    const h2 = this._blockHalf * this._blockHalf;
    const segs = this._blockSegs;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
      let t = ((x - s.ax) * s.dx + (z - s.az) * s.dz) / s.len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = s.ax + s.dx * t - x;
      const pz = s.az + s.dz * t - z;
      if (px * px + pz * pz <= h2) return true;
    }
    return false;
  }

  _chamferRoute(pts) {
    const n = pts.length;
    const out = [];
    for (let i = 0; i < n; i++) {
      const b = pts[i];
      const isCorner = i > 0 && i < n - 1;
      if (!isCorner) { out.push({ x: b.x, z: b.z }); continue; }
      const a = pts[i - 1];
      const d = pts[i + 1];
      const inX = b.x - a.x;
      const inZ = b.z - a.z;
      const outX = d.x - b.x;
      const outZ = d.z - b.z;
      const l1 = Math.hypot(inX, inZ);
      const l2 = Math.hypot(outX, outZ);
      if (l1 < 2 || l2 < 2) { out.push({ x: b.x, z: b.z }); continue; }
      const u1x = inX / l1;
      const u1z = inZ / l1;
      const u2x = outX / l2;
      const u2z = outZ / l2;
      const dot = u1x * u2x + u1z * u2z;
      // Gentle bends stay as they are; junction turns get the cut.
      if (dot > 0.9) { out.push({ x: b.x, z: b.z }); continue; }
      const cut = Math.min(ROUTE_CHAMFER, l1 * 0.4, l2 * 0.4);
      out.push({ x: b.x - u1x * cut, z: b.z - u1z * cut });
      out.push({ x: b.x + u2x * cut, z: b.z + u2z * cut });
    }
    return out;
  }

  // Rivals follow a rounded version of the chamfered route: each junction
  // kink becomes a constant-radius arc, which gives continuous curvature to
  // aim at and an exact grip-limited corner speed. The painted route and the
  // barriers keep the sharper chamfer.
  _buildAiLine() {
    const src = this.route;
    const n = src.length;
    this.ai = null;
    if (n < 3) return;
    const closed = this.closedLoop;
    const m = closed ? n - 1 : n;
    const P = (i) => src[((i % m) + m) % m];
    const R = 23;
    // Cornering budget for the profile. The rivals run a wider rear axle grip
    // and a stability controller, so they can hold a little more than the
    // player's coasting-neutral chassis without the tail leaving.
    const aLat = 9.81 * 1.09;

    const pts = [];
    const curv = [];
    const push = (x, z, k) => {
      const last = pts[pts.length - 1];
      if (last && Math.hypot(last.x - x, last.z - z) < 0.3) {
        curv[curv.length - 1] = Math.max(curv[curv.length - 1], k);
        return;
      }
      pts.push({ x, z });
      curv.push(k);
    };

    // Arc through the two tangent points. The centre sits R away from the
    // incoming leg on the side of the turn; pick the normal that also lands R
    // from the outgoing tangent point.
    const addArc = (sx, sz, u1x, u1z, ex, ez, rr) => {
      const nx = -u1z;
      const nz = u1x;
      let cx = sx + nx * rr;
      let cz = sz + nz * rr;
      if (Math.abs(Math.hypot(ex - cx, ez - cz) - rr) > Math.abs(Math.hypot(ex - (sx - nx * rr), ez - (sz - nz * rr)) - rr)) {
        cx = sx - nx * rr;
        cz = sz - nz * rr;
      }
      const a0 = Math.atan2(sz - cz, sx - cx);
      const a1 = Math.atan2(ez - cz, ex - cx);
      const da = wrapAngle(a1 - a0);
      const steps = Math.max(2, Math.ceil(Math.abs(da) * rr / 1.6));
      for (let k = 1; k < steps; k++) {
        const a = a0 + (da * k) / steps;
        push(cx + Math.cos(a) * rr, cz + Math.sin(a) * rr, 1 / rr);
      }
      push(ex, ez, 1 / rr);
    };

    const addVertex = (i) => {
      const b = P(i);
      const a = P(i - 1);
      const c = P(i + 1);
      const l1 = Math.hypot(b.x - a.x, b.z - a.z);
      const l2 = Math.hypot(c.x - b.x, c.z - b.z);
      if (l1 < 2 || l2 < 2) { push(b.x, b.z, 0); return; }
      const u1x = (b.x - a.x) / l1;
      const u1z = (b.z - a.z) / l1;
      const u2x = (c.x - b.x) / l2;
      const u2z = (c.z - b.z) / l2;
      const ang = Math.acos(clamp(u1x * u2x + u1z * u2z, -1, 1));
      if (ang < 0.06) { push(b.x, b.z, 0); return; }
      const t = Math.min(R * Math.tan(ang / 2), l1 * 0.48, l2 * 0.48);
      const sx = b.x - u1x * t;
      const sz = b.z - u1z * t;
      const ex = b.x + u2x * t;
      const ez = b.z + u2z * t;
      push(sx, sz, 0);
      addArc(sx, sz, u1x, u1z, ex, ez, t / Math.tan(ang / 2));
    };

    if (!closed) push(src[0].x, src[0].z, 0);
    for (let i = closed ? 0 : 1; i < (closed ? m : n - 1); i++) addVertex(i);
    if (!closed) push(src[n - 1].x, src[n - 1].z, 0);
    if (closed && pts.length > 1) pts.push({ x: pts[0].x, z: pts[0].z });
    if (closed) curv.push(0);
    if (pts.length < 3) return;

    const lens = new Array(pts.length).fill(0);
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      lens[i] = total;
    }

    // Long straights are single segments, but the braking profile needs
    // samples along them or the followers never see room to accelerate.
    const dense = [];
    const denseCurv = [];
    for (let i = 0; i < pts.length; i++) {
      dense.push(pts[i]);
      denseCurv.push(curv[i]);
      const b = pts[i + 1];
      if (!b) break;
      const len = Math.hypot(b.x - pts[i].x, b.z - pts[i].z);
      const steps = Math.floor(len / 6);
      for (let k = 1; k <= steps; k++) {
        const t = (k * 6) / len;
        dense.push({ x: pts[i].x + (b.x - pts[i].x) * t, z: pts[i].z + (b.z - pts[i].z) * t });
        denseCurv.push(0);
      }
    }
    // A straight whose length is an exact multiple of 6 m lands its last
    // sample on the next vertex, leaving a zero-length segment. The braking
    // pass cannot propagate across a zero-length step, so the ramp broke and
    // rivals met the corner at full speed. Drop coincident samples.
    let w = 0;
    for (let i = 0; i < dense.length; i++) {
      const p = dense[i];
      if (w > 0) {
        const q = dense[w - 1];
        if (Math.hypot(p.x - q.x, p.z - q.z) < 0.05) continue;
      }
      dense[w] = p;
      denseCurv[w] = denseCurv[i];
      w++;
    }
    dense.length = w;
    denseCurv.length = w;
    pts.length = 0;
    curv.length = 0;
    pts.push(...dense);
    curv.push(...denseCurv);

    lens.length = 0;
    total = 0;
    lens.push(0);
    for (let i = 1; i < pts.length; i++) {
      total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      lens.push(total);
    }

    const speed = curv.map((k) => (k > 1e-5 ? Math.sqrt(aLat / k) : 1e6));
    // The steering budget shrinks with speed: the same tyre that turns a
    // hairpin at 1 g cannot lean on a fast bend at 260 km/h. A flat cornering
    // figure made gentle high-speed bends read as flat out, so the cars
    // drifted ten metres wide and had to scrub the speed back by hand.
    // Solve v² k = aGrip(v) for each sample, using the controller's own curve.
    const aGrip = 9.81 * 1.05;
    for (let it = 0; it < 4; it++) {
      for (let i = 0; i < speed.length; i++) {
        const k = curv[i];
        if (k <= 1e-5) continue;
        const slack = clamp(1 - Math.max(0, speed[i] - 30) / 70, 0.58, 1);
        speed[i] = Math.min(speed[i], Math.sqrt((aGrip * slack) / k));
      }
    }
    // Braking budget for the profile. The chassis pulls about 1.45 g on the
    // pedal; the profile assumes well under half that so the ramp is built for
    // a car that is also still turning as it comes off the straight.
    const brakeA = 10.2;
    const count = pts.length;
    // Backward braking pass. A lap is periodic, so the closed loop gets extra
    // passes with the seam relaxed, which stops the first corner of a lap from
    // being approached at full speed.
    for (let pass = 0; pass < (closed ? 3 : 1); pass++) {
      for (let i = count - 2; i >= 0; i--) {
        const ds = lens[i + 1] - lens[i];
        if (ds > 0.05) speed[i] = Math.min(speed[i], Math.sqrt(speed[i + 1] * speed[i + 1] + 2 * brakeA * ds));
      }
      if (closed) {
        // The array closes back onto its first sample, so the wrap step is
        // zero-length and carries no distance of its own. Skipping it left
        // the last sample at the raw straight-line sentinel, and every metre
        // from the last real corner to the seam read as unlimited — rivals
        // met the finish hairpin flat out.
        const ds = total - lens[count - 1];
        speed[count - 1] = Math.min(speed[count - 1], Math.sqrt(speed[0] * speed[0] + 2 * brakeA * ds));
      }
    }

    this.ai = { pts, lens, total, speed, curv, closed };
  }

  _aiPointAt(s) {
    const ai = this.ai;
    if (!ai) return { x: this.player.pos.x, z: this.player.pos.z, yaw: 0 };
    const d = ai.closed
      ? ((s % ai.total) + ai.total) % ai.total
      : clamp(s, 0, ai.total);
    const pts = ai.pts;
    let lo = 1;
    let hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ai.lens[mid] < d) lo = mid + 1;
      else hi = mid;
    }
    const i = Math.max(1, lo);
    const segLen = ai.lens[i] - ai.lens[i - 1];
    const t = segLen > 1e-6 ? (d - ai.lens[i - 1]) / segLen : 0;
    const a = pts[i - 1];
    const b = pts[i];
    return {
      x: a.x + (b.x - a.x) * t,
      z: a.z + (b.z - a.z) * t,
      yaw: Math.atan2(b.x - a.x, b.z - a.z),
    };
  }

  _aiSpeedAt(s) {
    const ai = this.ai;
    if (!ai) return 30;
    const d = ai.closed ? ((s % ai.total) + ai.total) % ai.total : clamp(s, 0, ai.total);
    const lens = ai.lens;
    let lo = 1;
    let hi = lens.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (lens[mid] < d) lo = mid + 1;
      else hi = mid;
    }
    return Math.min(ai.speed[lo], ai.speed[Math.max(0, lo - 1)]);
  }

  /** Largest tangent change per metre over the next `span` metres. */
  _aiCurvAhead(s, span) {
    let yaw0 = this._aiPointAt(s).yaw;
    let best = 0;
    for (let d = 10; d <= span; d += 10) {
      const p = this._aiPointAt(s + d);
      best = Math.max(best, Math.abs(wrapAngle(p.yaw - yaw0)) / d);
      yaw0 = p.yaw;
    }
    return best;
  }

  /** Line curvature (1/m) at a distance along the course. */
  _aiCurvAt(s) {
    const ai = this.ai;
    if (!ai || !ai.curv) return 0;
    const d = ai.closed ? ((s % ai.total) + ai.total) % ai.total : clamp(s, 0, ai.total);
    const lens = ai.lens;
    let lo = 1;
    let hi = lens.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (lens[mid] < d) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(Math.abs(ai.curv[lo] || 0), Math.abs(ai.curv[lo - 1] || 0));
  }

  _projectAi(pos, hint = -1) {
    const ai = this.ai;
    if (!ai) return { s: 0, dist: 0, i: 0 };
    const pts = ai.pts;
    const lens = ai.lens;
    const n = pts.length;
    const last = n - 1;
    let best = Infinity;
    let bs = 0;
    let bi = 0;
    const test = (i) => {
      const a = pts[i - 1];
      const b = pts[i];
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const len2 = abx * abx + abz * abz;
      if (len2 < 1e-6) return;
      const t = clamp(((pos.x - a.x) * abx + (pos.z - a.z) * abz) / len2, 0, 1);
      const px = a.x + abx * t;
      const pz = a.z + abz * t;
      const d = Math.hypot(pos.x - px, pos.z - pz);
      if (d < best) {
        best = d;
        bs = lens[i - 1] + Math.sqrt(len2) * t;
        bi = i;
      }
    };
    // A rival covers a few metres a frame, so last frame's segment is a strong
    // hint: search ±48 segments around it and keep the full scan only as the
    // fallback for a car that has left the line (respawn, spin into a side
    // street). On a 1400-point line this is the difference between scanning
    // the whole course five times a frame and scanning 97 segments.
    if (hint >= 1 && hint <= last) {
      const span = 48;
      for (let k = -span; k <= span; k++) {
        const i = ai.closed ? ((((hint + k - 1) % last) + last) % last) + 1 : hint + k;
        if (i >= 1 && i <= last) test(i);
      }
    }
    if (best > 24) {
      best = Infinity;
      bs = 0;
      bi = 0;
      for (let i = 1; i < n; i++) test(i);
    }
    return { s: bs, dist: best, i: bi };
  }

  _distanceKm(race) {
    let d = 0;
    let prev = race.start;
    for (const g of race.gates) {
      d += Math.hypot(g.x - prev.x, g.z - prev.z);
      prev = g;
    }
    return (d * race.laps) / 1000;
  }

  _projectRouteS(pos) {
    const route = this.route;
    if (!route || route.length < 2) return { s: 0, dist: 0, idx: 0 };
    let s = 0;
    let dist = Infinity;
    let idx = 0;
    for (let i = 1; i < route.length; i++) {
      const a = route[i - 1];
      const b = route[i];
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const len2 = abx * abx + abz * abz;
      if (len2 < 1e-6) continue;
      let t = ((pos.x - a.x) * abx + (pos.z - a.z) * abz) / len2;
      t = clamp(t, 0, 1);
      const px = a.x + abx * t;
      const pz = a.z + abz * t;
      const d = Math.hypot(pos.x - px, pos.z - pz);
      if (d < dist) {
        dist = d;
        s = this.routeLens[i - 1] + Math.sqrt(len2) * t;
        idx = i;
      }
    }
    return { s, dist, idx };
  }

  _pointAtDistance(s) {
    const route = this.route;
    if (!route || route.length < 2) return { x: 0, z: 0, idx: 0 };
    const total = this.routeTotal;
    if (total <= 0) return { x: route[0].x, z: route[0].z, idx: 0 };
    if (this.closedLoop) {
      s = ((s % total) + total) % total;
    } else {
      s = clamp(s, 0, total);
    }
    let lo = 1;
    let hi = route.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.routeLens[mid] < s) lo = mid + 1;
      else hi = mid;
    }
    const i = Math.max(1, lo);
    const segLen = this.routeLens[i] - this.routeLens[i - 1];
    const t = segLen > 1e-6 ? (s - this.routeLens[i - 1]) / segLen : 0;
    return {
      x: route[i - 1].x + (route[i].x - route[i - 1].x) * t,
      z: route[i - 1].z + (route[i].z - route[i - 1].z) * t,
      idx: i,
    };
  }

  _turnAhead(s, dist) {
    const route = this.route;
    if (!route || route.length < 3) return 0;
    const total = this.routeTotal;
    let best = 0;
    for (let i = 1; i < route.length - 1; i++) {
      let d = this.routeLens[i] - s;
      if (this.closedLoop && total > 0) {
        d = ((d % total) + total) % total;
      }
      if (d < 0 || d > dist) continue;
      const a = route[i - 1];
      const b = route[i];
      const c = route[i + 1];
      const inYaw = Math.atan2(b.x - a.x, b.z - a.z);
      const outYaw = Math.atan2(c.x - b.x, c.z - b.z);
      const ang = Math.abs(wrapAngle(outYaw - inYaw));
      if (ang > best) best = ang;
    }
    return best;
  }

  /** First meaningful corner ahead: { d: metres, ang: radians } or null. */
  _nextTurn(s, maxDist) {
    const route = this.route;
    if (!route || route.length < 3) return null;
    const total = this.routeTotal;
    for (let i = 1; i < route.length - 1; i++) {
      let d = this.routeLens[i] - s;
      if (this.closedLoop && total > 0) {
        d = ((d % total) + total) % total;
      }
      if (d < -0.5) continue;
      if (d > maxDist) {
        if (!this.closedLoop) break;
        continue;
      }
      const a = route[i - 1];
      const b = route[i];
      const c = route[i + 1];
      const inYaw = Math.atan2(b.x - a.x, b.z - a.z);
      const outYaw = Math.atan2(c.x - b.x, c.z - b.z);
      const delta = wrapAngle(outYaw - inYaw);
      const ang = Math.abs(delta);
      if (ang > 0.3) return { d: Math.max(0, d), ang, dir: Math.sign(delta) || 1 };
    }
    return null;
  }

  /** Direction of the route segment under s. */
  _routeYawAt(s) {
    const route = this.route;
    if (!route || route.length < 2) return 0;
    const s2 = clamp(s, 0, Math.max(0.01, this.routeTotal - 0.01));
    let i = 1;
    while (i < route.length - 1 && this.routeLens[i] < s2) i++;
    const a = route[i - 1];
    const b = route[i];
    return Math.atan2(b.x - a.x, b.z - a.z);
  }

  distanceToFinish() {
    if (!this.route || !this.race) return null;
    const proj = this._projectRouteS(this.player.pos);
    return Math.max(0, this.routeTotal - proj.s);
  }

  // ── course visuals ────────────────────────────────────────
  _buildCourseVisuals() {
    const group = new THREE.Group();
    group.name = 'race-course';
    this.game.scene.add(group);
    this.courseGroup = group;

    const checker = checkerTexture();
    this._checkerTex = checker;
    const startMat = new THREE.MeshBasicMaterial({
      map: checker, polygonOffset: true, polygonOffsetFactor: -4,
    });
    const finishMat = new THREE.MeshBasicMaterial({
      map: checker, color: 0xffcf7a, polygonOffset: true, polygonOffsetFactor: -4,
    });

    const p0 = this.route[0];
    const p1 = this.route[1] || this.race.gates[0];
    const yaw0 = Math.atan2(p1.x - p0.x, p1.z - p0.z);
    group.add(this._lineMesh(p0, yaw0, startMat));

    if (!this.closedLoop && this.finish) {
      const prev = this.route[this.route.length - 2] || p0;
      const yawF = Math.atan2(this.finish.x - prev.x, this.finish.z - prev.z);
      group.add(this._lineMesh(this.finish, yawF, finishMat));
    }

    this._buildWalls();

    // The course's four materials are new to the GPU, and a program links on the
    // first frame that draws with it — which used to be the frame the countdown
    // ended. The intro camera has seconds to spare, so the linking goes there.
    this.game.warmShaders(group);
  }

  _lineMesh(pos, yaw, mat) {
    const onRing = Math.max(Math.abs(pos.x), Math.abs(pos.z)) > 960;
    const half = (onRing ? RING_HALF : GRID_HALF) - 1.5;
    const geo = new THREE.PlaneGeometry(half * 2, 3.4);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(pos.x, 0.046, pos.z);
    mesh.rotation.y = yaw;
    mesh.renderOrder = 2;
    return mesh;
  }

  _buildWalls() {
    const route = this.wallRoute.length > 1 ? this.wallRoute : this.route;
    const world = this.game.world;
    if (!route || route.length < 2) return;
    const seen = new Set();
    const bodies = [];
    const caps = [];

    const addRun = (sx, sz, ex, ez) => {
      const horizontal = Math.abs(ex - sx) >= Math.abs(ez - sz);
      const runLen = horizontal ? Math.abs(ex - sx) : Math.abs(ez - sz);
      if (runLen < 0.6) return;
      const key = `${Math.min(sx, ex).toFixed(1)}:${Math.min(sz, ez).toFixed(1)}`
        + `:${Math.max(sx, ex).toFixed(1)}:${Math.max(sz, ez).toFixed(1)}`;
      if (seen.has(key)) return;
      seen.add(key);

      const cx = (sx + ex) / 2;
      const cz = (sz + ez) / 2;
      const body = new THREE.BoxGeometry(
        horizontal ? runLen : WALL_THICK,
        WALL_HEIGHT,
        horizontal ? WALL_THICK : runLen,
      );
      const uv = body.attributes.uv;
      for (let k = 0; k < uv.count; k++) {
        uv.setXY(k, uv.getX(k) * (runLen / WALL_TEX_LEN), uv.getY(k));
      }
      body.translate(cx, WALL_HEIGHT / 2, cz);
      bodies.push(body);

      const cap = new THREE.BoxGeometry(
        horizontal ? runLen : 0.18,
        0.09,
        horizontal ? 0.18 : runLen,
      );
      cap.translate(cx, WALL_HEIGHT + 0.045, cz);
      caps.push(cap);

      const col = {
        minX: horizontal ? Math.min(sx, ex) : cx - 0.6,
        maxX: horizontal ? Math.max(sx, ex) : cx + 0.6,
        minZ: horizontal ? cz - 0.6 : Math.min(sz, ez),
        maxZ: horizontal ? cz + 0.6 : Math.max(sz, ez),
        tag: 'racewall',
      };
      if (world) {
        world.addCollider(col);
        this.wallColliders.push(col);
      }
    };

    // Angled wall piece used to bevel the outside corner so it does not read
    // as a square hook when a car runs wide.
    const addDiag = (sx, sz, ex, ez) => {
      const len = Math.hypot(ex - sx, ez - sz);
      if (len < 0.6) return;
      const key = `d:${Math.min(sx, ex).toFixed(1)}:${Math.min(sz, ez).toFixed(1)}`
        + `:${Math.max(sx, ex).toFixed(1)}:${Math.max(sz, ez).toFixed(1)}`;
      if (seen.has(key)) return;
      seen.add(key);
      const cx = (sx + ex) / 2;
      const cz = (sz + ez) / 2;
      const yaw = Math.atan2(-(ez - sz), ex - sx);
      const body = new THREE.BoxGeometry(len, WALL_HEIGHT, WALL_THICK);
      const uv = body.attributes.uv;
      for (let k = 0; k < uv.count; k++) {
        uv.setXY(k, uv.getX(k) * (len / WALL_TEX_LEN), uv.getY(k));
      }
      body.rotateY(yaw);
      body.translate(cx, WALL_HEIGHT / 2, cz);
      bodies.push(body);

      const cap = new THREE.BoxGeometry(len, 0.09, 0.18);
      cap.rotateY(yaw);
      cap.translate(cx, WALL_HEIGHT + 0.045, cz);
      caps.push(cap);

      // Pre-rotated mesh, so the collider has to be an oriented box as well:
      // an axis-aligned box around a diagonal wall would be a fat invisible
      // square parked in the middle of the corner.
      const col = {
        cx, cz, yaw, hx: len / 2, hz: WALL_THICK / 2, tag: 'racewall',
      };
      if (world) {
        world.addCollider(col);
        this.wallColliders.push(col);
      }
    };

    for (let i = 1; i < route.length; i++) {
      const a = route[i - 1];
      const b = route[i];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 2) continue;
      const ux = dx / len;
      const uz = dz / len;
      if (Math.abs(ux) > 0.02 && Math.abs(uz) > 0.02) continue;
      const horizontal = Math.abs(ux) > 0.5;
      const midX = (a.x + b.x) / 2;
      const midZ = (a.z + b.z) / 2;
      const onRing = horizontal ? Math.abs(midZ) > 960 : Math.abs(midX) > 960;
      const off = (onRing ? RING_HALF : GRID_HALF) + WALL_OFFSET;
      const trim = onRing ? WALL_TRIM_RING : WALL_TRIM;
      if (len <= trim * 2 + 5) continue;
      const s0 = trim;
      const s1 = len - trim;

      for (const side of [-1, 1]) {
        const sx = a.x + ux * s0 + (horizontal ? 0 : side * off);
        const sz = a.z + uz * s0 + (horizontal ? side * off : 0);
        const ex = a.x + ux * s1 + (horizontal ? 0 : side * off);
        const ez = a.z + uz * s1 + (horizontal ? side * off : 0);
        addRun(sx, sz, ex, ez);
      }
    }

    // Outer corner barriers. The straight walls have to stop short of a
    // junction so cars can turn, which left the far block corner open — wide
    // lines could leave the course there. A two-segment run around that
    // corner closes the turn without narrowing the racing line.
    if (route.length > 2) {
      const closed = this.closedLoop;
      const n = route.length;
      for (let i = closed ? 0 : 1; i <= n - 2; i++) {
        const a = route[(i - 1 + n) % n];
        const b = route[i];
        const c = route[i + 1] || route[0];
        const d1x = b.x - a.x;
        const d1z = b.z - a.z;
        const d2x = c.x - b.x;
        const d2z = c.z - b.z;
        const l1 = Math.hypot(d1x, d1z);
        const l2 = Math.hypot(d2x, d2z);
        if (l1 < 2 || l2 < 2) continue;
        const u1x = d1x / l1, u1z = d1z / l1;
        const u2x = d2x / l2, u2z = d2z / l2;
        const dot = u1x * u2x + u1z * u2z;
        const cross = u1x * u2z - u1z * u2x;
        if (Math.abs(dot) > 0.25) continue;

        // Outside of the turn: right of travel for a left-hander, left for a
        // right-hander. Both normals are axis-aligned, so the corner run is
        // just two straight wall segments.
        const left = cross < 0;
        const n1x = left ? -u1z : u1z;
        const n1z = left ? u1x : -u1x;
        const n2x = left ? -u2z : u2z;
        const n2z = left ? u2x : -u2x;

        const ring1 = Math.abs(u1x) > 0.5 ? Math.abs(b.z) > 960 : Math.abs(b.x) > 960;
        const ring2 = Math.abs(u2x) > 0.5 ? Math.abs(c.z) > 960 : Math.abs(c.x) > 960;
        const trim1 = ring1 ? WALL_TRIM_RING : WALL_TRIM;
        const trim2 = ring2 ? WALL_TRIM_RING : WALL_TRIM;
        if (l1 <= trim1 * 2 + 5 || l2 <= trim2 * 2 + 5) continue;
        const off1 = (ring1 ? RING_HALF : GRID_HALF) + WALL_OFFSET;
        const off2 = (ring2 ? RING_HALF : GRID_HALF) + WALL_OFFSET;

        const p1x = b.x - u1x * trim1 + n1x * off1;
        const p1z = b.z - u1z * trim1 + n1z * off1;
        const p2x = b.x + u2x * trim2 + n2x * off2;
        const p2z = b.z + u2z * trim2 + n2z * off2;
        const cornerX = b.x + n1x * off1 + n2x * off2;
        const cornerZ = b.z + n1z * off1 + n2z * off2;

        addRun(p1x, p1z, cornerX - u1x * CORNER_BEVEL, cornerZ - u1z * CORNER_BEVEL);
        addDiag(
          cornerX - u1x * CORNER_BEVEL, cornerZ - u1z * CORNER_BEVEL,
          cornerX + u2x * CORNER_BEVEL, cornerZ + u2z * CORNER_BEVEL,
        );
        addRun(cornerX + u2x * CORNER_BEVEL, cornerZ + u2z * CORNER_BEVEL, p2x, p2z);
      }
    }

    if (bodies.length) {
      const merged = mergeGeometries(bodies, false);
      bodies.forEach((g) => g.dispose());
      const mat = new THREE.MeshStandardMaterial({
        map: barrierTexture(), roughness: 0.72, metalness: 0.08,
      });
      const mesh = new THREE.Mesh(merged, mat);
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      this.courseGroup.add(mesh);
    }
    if (caps.length) {
      const merged = mergeGeometries(caps, false);
      caps.forEach((g) => g.dispose());
      const mat = new THREE.MeshBasicMaterial({ color: 0x25e0ff, toneMapped: false });
      mat.color.multiplyScalar(2.1);
      this.courseGroup.add(new THREE.Mesh(merged, mat));
    }
  }

  _disposeCourse() {
    if (this.courseGroup) {
      this.courseGroup.parent?.remove(this.courseGroup);
      this.courseGroup.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          mats.forEach((m) => {
            if (m.map) m.map.dispose();
            m.dispose();
          });
        }
      });
      this.courseGroup = null;
    }
    this._checkerTex = null;
    if (this.game.world) {
      for (const c of this.wallColliders) this.game.world.removeCollider(c);
    }
    this.wallColliders.length = 0;
    this.route = [];
    this.wallRoute = [];
    this._blockSegs = [];
    this._blockBounds = null;
    this.routeLens = [];
    this.routeTotal = 0;
    this.gateS = [];
    this.gateHx = [];
    this.gateHz = [];
    this.closedLoop = false;
    this.finish = null;
  }

  // ── grid ──────────────────────────────────────────────────
  _spawnRivals(start, yaw) {
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    this.rivals.length = 0;

    this.race.rivals.forEach((carId, i) => {
      const def = CAR_BY_ID[carId] || CAR_BY_ID.sp320;
      const side = i % 2 === 0 ? -3.6 : 3.6;
      const back = 7 + i * 8;
      const x = start.x - fx * back + rx * side;
      const z = start.z - fz * back + rz * side;
      const vehicle = new Vehicle(
        this.game.scene,
        def,
        {},
        emptyCosmetics(def.color),
        { simple: true, x, z, yaw },
      );
      vehicle.manual = false;
      vehicle.aiAssist = true;
      vehicle.setNight(this.game.sky ? this.game.sky.night : 0);
      this.game.warmShaders(vehicle.root);
      // A touch of extra bite so the field can actually corner cleanly.
      vehicle.stats = {
        ...vehicle.stats,
        grip: vehicle.stats.grip * 1.07,
        handling: vehicle.stats.handling * 1.06,
      };
      const proj = this._projectRouteS(vehicle.pos);
      this.rivals.push({
        vehicle,
        gateIdx: 0,
        lap: 1,
        score: 0,
        routeS: proj.s,
        prevS: proj.s,
        prog: 0,
        boostHold: 0,
        finished: false,
        finishTime: 0,
        stuck: 0,
        offRoute: 0,
        aiIdx: -1,
        // Three standing lanes instead of two: with a pair sharing a side the
        // two of them chased the same line all race and spent it leaning on
        // the separation push.
        laneBias: ((i % 3) - 1) * 1.0,
      });
    });
  }

  _disposeRivals() {
    for (const r of this.rivals) r.vehicle.dispose();
    this.rivals.length = 0;
  }

  // ── input ─────────────────────────────────────────────────
  controls() {
    const input = this.game.input;
    if (this.phase !== 'racing') {
      return { throttle: 0, brake: 0, steer: 0, handbrake: false, boost: false };
    }
    return {
      throttle: input.throttle,
      brake: input.brake,
      steer: input.steer,
      handbrake: input.handbrake,
      boost: input.boost,
    };
  }

  // ── update ────────────────────────────────────────────────
  update(dt) {
    if (this.phase === 'idle') return;
    if (this.split) {
      this.updateSplit(dt);
      return;
    }

    if (this.phase === 'intro') {
      this.phaseTimer += dt;
      const p = clamp(this.phaseTimer / INTRO_TIME, 0, 1);
      this.game.camera.updateCinematic(dt, this.player, p, 12);
      if (this.phaseTimer >= INTRO_TIME) {
        this.phase = 'countdown';
        this.phaseTimer = 0;
        this.game.hud.hideIntro();
        this.game.hud.showCountdown(3);
        this.game.audio.countdown(false);
      }
      return;
    }

    if (this.phase === 'countdown') {
      this.phaseTimer += dt;
      this.game.camera.updateCinematic(dt, this.player, 1, 12);
      if (this.phaseTimer >= COUNTDOWN_STEP) {
        this.phaseTimer = 0;
        this.count--;
        if (this.count > 0) {
          this.game.hud.showCountdown(this.count);
          this.game.audio.countdown(false);
        } else {
          this.game.hud.showGo();
          this.game.audio.countdown(true);
          this.phase = 'racing';
          this.time = 0;
          this._goTimer = 1.2;
          this.game.hud.setLetterbox(false);
          this.game.hud.setRaceVisible(true);
          this.game.camera.setMode(this.game.cameraMode === 'hood' ? 'hood' : 'chase');
          this.game.camera.snap(this.player);
          this._lastRaceId = this.race.id;
        }
      }
      return;
    }

    if (this.phase !== 'racing') return;

    if (this._goTimer > 0) {
      this._goTimer -= dt;
      if (this._goTimer <= 0) this.game.hud.hideCountdown();
    }

    this.time += dt;
    this._updateRivals(dt);
    this._updatePlayerProgress(dt);
    if (this.phase !== 'racing') return;
    this._updateStandings();
    this._separate(dt);

    this.game.hud.updateRace({
      position: this.position,
      total: this.totalRacers,
      lap: this.lap,
      laps: this.race.laps,
      time: this.time,
      name: this.race.name,
    });
  }

  _updatePlayerProgress(dt) {
    const gates = this.race.gates;
    const gate = gates[this.nextIdx];
    const dx = this.player.pos.x - gate.x;
    const dz = this.player.pos.z - gate.z;
    const isFinish = this.nextIdx >= gates.length - 1 && this.lap >= this.race.laps;
    // The last gate of the last lap is the painted line, so it is judged by
    // course distance past the paint rather than by a 16 m circle around it.
    const inside = !isFinish && Math.hypot(dx, dz) < GATE_RADIUS;
    // A wide line through a junction used to strand the whole race: the player
    // drove past a checkpoint they never entered, kept aiming at it, and the lap
    // counter stopped moving. Same continuous course distance the rivals and every
    // split driver are scored on, so the flag cannot fall before the paint.
    const through = !inside && this._gateReached(this, this.player, this.nextIdx, this.lap, dt);
    if (!inside && !through) return;

    this.game.audio.ui();
    if (this.game.effects) {
      this.game.effects.sparkBurst(gate.x, 1.4, gate.z, 10, 0, 1, 0.8);
    }
    this.nextIdx++;
    if (this.nextIdx >= this.race.gates.length) {
      this.nextIdx = 0;
      this.lap++;
      if (this.lap > this.race.laps) {
        this._finish();
        return;
      }
      this.lapToast();
    }
  }

  lapToast() {
    const left = this.race.laps - this.lap + 1;
    this.game.hud.toast('LAP', `LAP ${this.lap} OF ${this.race.laps}`, left === 1 ? 'FINAL LAP' : `${left} LAPS TO GO`, '');
  }

  _updateRivals(dt) {
    const race = this.race;
    const diff = race.difficulty || 1;
    // Career ramp. Every event already banked tightens the screws, so the
    // opening races stay a warm-up for a stock starter car while the late ones
    // run at the limit of the AI line. Difficulty alone was not enough: it
    // pinned the first event to almost the same pace as the last.
    const wins = this.save && this.save.completed ? this.save.completed.length : 0;
    const ramp = 1 + Math.min(0.14, wins * 0.014);
    const pace = clamp((0.5 + diff * 0.07) * ramp, 0.48, 0.94);
    // How much of the corner speed the precomputed line they may actually use.
    const cornerCap = 0.8 + Math.min(0.15, diff * 0.02 + wins * 0.008);
    const traffic = this.game.traffic;
    const playerS = this._projectRouteS(this.player.pos).s + (this.lap - 1) * this.routeTotal;

    for (const r of this.rivals) {
      const v = r.vehicle;
      if (r.finished) {
        v.vLong = 0;
        v.vLat = 0;
        continue;
      }

      const proj = this._projectRouteS(v.pos);
      r.routeS = proj.s;

      // Accumulate distance driven along the course, unwrapped at the seam on
      // circuits, then award every checkpoint the car has driven past.
      let cross = proj.s - r.prevS;
      if (this.closedLoop && this.routeTotal > 0) {
        if (cross < -this.routeTotal / 2) cross += this.routeTotal;
        else if (cross > this.routeTotal / 2) cross -= this.routeTotal;
      }
      r.prevS = proj.s;
      r.prog += cross;
      if (this.gateS) {
        for (let n = 0; n < 12; n++) {
          const target = this.gateS[r.gateIdx] + (r.lap - 1) * this.routeTotal;
          if (r.prog < target) break;
          r.gateIdx++;
          if (r.gateIdx >= race.gates.length) {
            r.gateIdx = 0;
            r.lap++;
            if (r.lap > race.laps) {
              r.finished = true;
              r.finishTime = this.time;
              v.vLong = 0;
              v.vLat = 0;
              break;
            }
          }
        }
        if (r.finished) continue;
      }

      // Reached the end of a point-to-point course with a checkpoint still
      // outstanding: drop the car back before the missed gate instead of
      // letting it circle the endpoint forever.
      if (!this.closedLoop && r.gateIdx < race.gates.length - 1 && proj.s > this.routeTotal - 4) {
        const back = Math.max(0, (this.gateS ? this.gateS[r.gateIdx] : this.routeTotal) - 40);
        const here = this._pointAtDistance(back);
        const ahead = this._pointAtDistance(back + 20);
        v.setPose(here.x, here.z, Math.atan2(ahead.x - here.x, ahead.z - here.z));
        v.vLong = 10;
        r.prevS = back;
        r.offRoute = 0;
        r.aiIdx = -1;
        continue;
      }

      const speed = v.speedMs;
      if (v.fuel < 22) v.fuel = 100;

      // A missed corner must not leave the driver lost on a parallel street:
      // if we stray from the course (or face the wrong way) snap back onto it.
      const routeYaw = this._routeYawAt(proj.s);
      const headingError = Math.abs(wrapAngle(routeYaw - v.yaw));
      // Rivals launch behind the first route point, so ignore the brief
      // "off course" reading while the field rolls up to the start line.
      const launched = this.time > 2.5;
      if (launched && (proj.dist > 16 || (headingError > 2.1 && speed > 6))) r.offRoute += dt;
      else r.offRoute = Math.max(0, r.offRoute - dt * 2);
      if (r.offRoute > 1.2) {
        r.offRoute = 0;
        const here = this._pointAtDistance(proj.s + 3);
        const ahead = this._pointAtDistance(proj.s + 22);
        const keep = Math.min(16, Math.max(8, speed * 0.45));
        v.setPose(here.x, here.z, Math.atan2(ahead.x - here.x, ahead.z - here.z));
        v.vLong = keep;
        v.fuel = Math.max(v.fuel, 30);
        r.aiIdx = -1;
        continue;
      }

      const fx = Math.sin(v.yaw);
      const fz = Math.cos(v.yaw);
      const rx = Math.cos(v.yaw);
      const rz = -Math.sin(v.yaw);

      // Follow the rounded AI line. Its precomputed profile already encodes
      // every corner at the grip limit, so what is left here is pace, rubber
      // banding and traffic.
      const aiP = this._projectAi(v.pos, r.aiIdx);
      r.aiIdx = aiP.i;
      const rivalS = r.routeS + (r.lap - 1) * this.routeTotal;
      const rubber = clamp(1 + (playerS - rivalS) * 0.0018, 0.97, 1.12);
      const vmax = (v.stats.topSpeed || 240) / 3.6;
      const brakeLook = 4 + speed * 0.5;
      const profile = Math.min(this._aiSpeedAt(aiP.s), this._aiSpeedAt(aiP.s + brakeLook));
      // The rubber band may only lift straight-line pace. Scaling the corner
      // limit with it put trailing cars into junctions above the grip the
      // profile was built for, and they spun on entry.
      let target = Math.min(vmax * pace * rubber, profile * cornerCap);
      // Only a car that is genuinely off the course gets a crawl cap. A few
      // metres of offset is normal racing width; clamping at 5 m used to
      // slam a 190 km/h car onto the pedal and pitch it into the barriers.
      if (aiP.dist > 12) target = Math.min(target, 26);
      if (aiP.dist > 20) target = Math.min(target, 15);

      // Read the road ahead: hold a sane gap to the car in front and pull out
      // to pass it, so a pack never gridlocks itself into the barriers.
      let dodge = 0;
      const scan = (px, pz, otherSpeed, gap, allowFollow = true) => {
        const dx = px - v.pos.x;
        const dz = pz - v.pos.z;
        const ahead = dx * fx + dz * fz;
        if (ahead > gap || ahead < -6) return;
        const side = dx * rx + dz * rz;
        if (Math.abs(side) > 3.2) return;
        const want = side > 0 ? -1 : 1;
        const push = 2.6 + (3.2 - Math.abs(side)) * 0.4;
        if (ahead <= 1) {
          // Abreast: both cars aim at the same line and lean into each other
          // until the separation push wedges the pair. Turn away instead; each
          // car computes its own side, so the pair parts symmetrically.
          const part = 1.6 + (3.2 - Math.abs(side)) * 0.25;
          if (Math.abs(dodge) < part) dodge = want * part;
          return;
        }
        if (Math.abs(dodge) < push) dodge = want * push;
        if (ahead < 10 && allowFollow) {
          const follow = Math.max(5, otherSpeed + Math.max(0, ahead - 5) * 1.7);
          target = Math.min(target, follow);
        }
      };
      if (traffic) for (const c of traffic.cars) scan(c.pos.x, c.pos.z, c.speed, 26);
      const myS = (r.lap - 1) * this.routeTotal + r.routeS;
      for (const other of this.rivals) {
        if (other === r) continue;
        // Two cars running abreast see each other a couple of metres "ahead"
        // at the same time, and each caps the other to its own speed — a
        // locked 20 km/h pair that neither one can ever break. Only a rival
        // that is genuinely further round the course may set the pace.
        const aheadS = (other.lap - 1) * this.routeTotal + other.routeS - myS;
        scan(other.vehicle.pos.x, other.vehicle.pos.z, other.vehicle.speedMs, 20, aheadS > 0.5);
      }
      scan(this.player.pos.x, this.player.pos.z, this.player.speedMs, 16);

      // Pure pursuit on the rounded line: the carrot sits a constant distance
      // ahead, so the bearing is smooth through a junction instead of jumping
      // when the line kinks.
      const look = clamp(10 + speed * 1.15, 13, 46);
      const aim = this._aiPointAt(aiP.s + look);
      // Lane offset and overtaking bias are a metre or two of geometry, which
      // at 200 km/h is a full-grip lane change. Fade them out with speed so a
      // fast car stays planted on the line instead of weaving down a straight.
      const bias = (r.laneBias + dodge) * clamp(1 - speed / 42, 0.12, 1);
      const aimX = aim.x + Math.cos(aim.yaw) * bias;
      const aimZ = aim.z - Math.sin(aim.yaw) * bias;
      const bearing = Math.atan2(aimX - v.pos.x, aimZ - v.pos.z);
      const diffA = wrapAngle(bearing - v.yaw);

      if (r.boostHold > 0) r.boostHold -= dt;
      let boost = false;
      if (speed > 14 && this._aiCurvAhead(aiP.s, 80) < 0.012) {
        if (r.boostHold > 0 || v.boostTank > 55) {
          if (r.boostHold <= 0) r.boostHold = (1.2 + diff * 0.13) * ramp;
          boost = true;
        }
      }

      // Ackermann-style pure pursuit: ask for the wheel angle that matches
      // the arc through the carrot, instead of slamming full lock. Cap the
      // requested curvature at what the tyres can actually deliver so the
      // car does not command a slide it then has to chase.
      const carrot = Math.max(4, Math.hypot(aimX - v.pos.x, aimZ - v.pos.z));
      const grow = Math.min(1, speed / 8);
      const kappaMax = (30 * grow) / Math.max(1, speed * speed);
      const kappa = clamp((2 * Math.sin(diffA)) / carrot, -kappaMax, kappaMax);
      const wheel = Math.atan(v.wheelbase * kappa);
      // Same lock curve the chassis uses, so the grip clamp below predicts
      // the yaw the wheels will actually deliver.
      const speedSteer = 0.58 / (1 + Math.pow(speed / 12, 1.35));
      const maxSteer = speedSteer * (v.stats.handling || 1);
      const yawDamp = clamp(v.yawRate * 0.15, -0.3, 0.3);
      let steerCmd = wheel / Math.max(0.06, maxSteer);
      // Extra lock only while there is road speed left to scrub off: at
      // 200 km/h the pursuit angle alone is the whole steering budget.
      steerCmd += clamp(diffA * 0.8, -0.3, 0.3) * clamp(1 - speed / 30, 0, 1);
      // Brake straight, then turn. The pedal unloads the rear axle, so the
      // lock is faded with it; the assist in Vehicle already stops a slide
      // from becoming a spin, so the car may keep most of its steering.
      if ((r.brake || 0) > 0.02) steerCmd *= clamp(1 - (r.brake || 0) * 0.55, 0.45, 1);
      // Grip-circle limit: the curvature the wheel asks for may not exceed
      // mu*g/v², so a car arriving hot is steered gently instead of being
      // commanded into a spin it then has to catch. At speed the model has
      // almost no yaw margin, so the budget tightens well below the limit;
      // the profile keeps entry speeds low enough that corners are still
      // turned at full low-speed lock.
      // A deadband plus a wide band: an overspeed of a couple of km/h used to
      // command most of the pedal, which unloaded the rear axle for no reason.
      const braked = clamp((speed - target - 0.6) / 3, 0, 1);
      const kappaDemand = Math.tan(clamp(steerCmd, -1, 1) * maxSteer) / v.wheelbase;
      const speedSlack = clamp(1 - Math.max(0, speed - 30) / 70, 0.58, 1);
      const gripPool = 9.81 * 1.05 * (v.stats.grip || 1) * speedSlack * (1 - 0.62 * (r.brake || 0));
      const kappaGrip = gripPool / Math.max(36, speed * speed);
      if (Math.abs(kappaDemand) > kappaGrip) steerCmd *= kappaGrip / Math.abs(kappaDemand);
      // Already sliding? Unwind the lock and counter-steer so the slide is
      // caught rather than pinned into a spin. Slip is signed by the lateral
      // velocity, so steering with that sign turns the wheels into the slide.
      // Catch it early: the rear starts to walk the moment a little pedal
      // unloads it, and at 250 km/h two degrees of crabbing is enough to miss
      // a straight before the pursuit loop sees any heading error at all.
      if (Math.abs(v.slipAngle) > 0.05) {
        const counter = clamp((Math.abs(v.slipAngle) - 0.05) * 3.0, 0, 1);
        steerCmd = steerCmd * (1 - counter) + Math.sign(v.slipAngle) * counter * 0.9;
      }
      // Braking spends the same tyres as cornering, and this car unloads its
      // rear axle under the pedal — full brake with any lock at all spins it.
      // Meter the pedal by what the *line* is using, not the pursuit error:
      // the carrot sits in the coming corner, so a transient heading error
      // would lift the pedal on every straight and send the car in hot.
      const pathCurv = this._aiCurvAt(aiP.s + 2);
      const gripCircle = 9.81 * 1.04 * (v.stats.grip || 1);
      const latUse = clamp((pathCurv * speed * speed) / gripCircle, 0, 1);
      const slipping = Math.abs(v.slipAngle) > 0.3;
      const wantBrake = braked * clamp(1 - latUse * 1.25, 0.05, 1) * (slipping ? 0 : 1);
      // Ramp the pedal: a snap release throws the weight back onto the rear
      // mid-corner and kicks the tail out.
      r.brake = clamp((r.brake || 0) + clamp(wantBrake - (r.brake || 0), -6 * dt, 9 * dt), 0, 1);
      const ctrl = {
        throttle: slipping ? 0 : speed < target ? 1 : 0.08,
        brake: r.brake,
        steer: clamp(steerCmd - yawDamp, -1, 1),
        handbrake: false,
        boost,
      };
      // Nose against a barrier: back off in a fixed arc to open an angle.
      // The wheel direction is latched when recovery starts; steering from
      // the live heading error flipped sides as it crossed zero, so the car
      // rocked in place instead of reversing clear.
      if ((r.recover || 0) > 0) {
        r.recover -= dt;
        ctrl.throttle = 0;
        ctrl.brake = 1;
        ctrl.steer = r.recoverDir || 0.85;
        ctrl.boost = false;
        r.brake = 0;
      }
      v.update(dt, ctrl, this.game.world);

      // Progress-based stuck detection: creeping against a barrier or queued
      // behind traffic never reads zero on the speedo, so displacement is the
      // reliable signal that a driver is going nowhere.
      if (this.time > 3) {
        const lastX = r.lastX ?? v.pos.x;
        const lastZ = r.lastZ ?? v.pos.z;
        r.moveAcc = (r.moveAcc || 0) + Math.hypot(v.pos.x - lastX, v.pos.z - lastZ);
        r.moveTimer = (r.moveTimer || 0) + dt;
        if (r.moveTimer >= 1.1) {
          // Queued behind another car on the grid or in a pack is not stuck:
          // no reverse and no reset can help, the car in front has to move.
          // A neighbour that is just as stopped as we are is not a queue, it
          // is two cars wedged together, and that needs the recovery arc.
          let queued = false;
          for (const other of this.rivals) {
            if (other === r) continue;
            if (other.vehicle.speedMs < 3.5) continue;
            if (Math.hypot(other.vehicle.pos.x - v.pos.x, other.vehicle.pos.z - v.pos.z) < 6) {
              queued = true;
              break;
            }
          }
          // Nose in a barrier reads the same as a dead stop: a big heading
          // error is the tell — real driving keeps the carrot close to
          // straight ahead.
          const wedged = v.speedMs < 3.5 || (Math.abs(diffA) > 1.0 && v.speedMs < 11);
          if (!queued && wedged && r.moveAcc < (v.speedMs < 3.5 ? 3 : 7)) {
            r.stuck += 1.1;
            r.laneBias = -r.laneBias;
            // Well off the line there is nothing to reverse into — the wall is
            // between the car and the course. Reset from beyond the corner.
            if ((r.recoveries || 0) >= 2 || aiP.dist > 10) {
              r.stuck = 99;
            } else if ((r.recover || 0) <= 0) {
              r.recoveries = (r.recoveries || 0) + 1;
              r.recover = 1.2;
              // Alternate sides: one arc may be blocked by the wall itself.
              r.recoverDir = (r.recoveries % 2 ? 1 : -1) * 0.85;
            }
          } else {
            r.stuck = Math.max(0, r.stuck - 0.8);
            if (v.speedMs > 8) r.recoveries = 0;
          }
          r.moveTimer = 0;
          r.moveAcc = 0;
        }
        r.lastX = v.pos.x;
        r.lastZ = v.pos.z;
      }
      // A car that still cannot free itself after several reverse attempts is
      // genuinely trapped; put it back on the line from beyond the corner.
      if (r.stuck > 6.6) {
        r.stuck = 0;
        r.recover = 0;
        r.recoveries = 0;
        r.respawns = (r.respawns || 0) + 1;
        const jump = 4 + Math.min(10, r.respawns * 2);
        const here = this._pointAtDistance(r.routeS + jump);
        const ahead = this._pointAtDistance(r.routeS + jump + 18);
        const yaw = Math.atan2(ahead.x - here.x, ahead.z - here.z);
        v.setPose(here.x, here.z, yaw);
        v.vLong = 16;
        v.fuel = Math.max(v.fuel, 30);
        r.aiIdx = -1;
      }
    }
  }

  _progress(lap, idx, pos) {
    const gates = this.race.gates;
    const gate = gates[idx];
    const prev = idx === 0 ? this.race.start : gates[idx - 1];
    const seg = Math.max(1, Math.hypot(gate.x - prev.x, gate.z - prev.z));
    const remaining = Math.hypot(gate.x - pos.x, gate.z - pos.z);
    const frac = clamp(1 - remaining / seg, 0, 0.98);
    return (lap - 1) * gates.length + idx + frac;
  }

  _updateStandings() {
    this.playerScore = this._progress(this.lap, this.nextIdx, this.player.pos);
    let pos = 1;
    for (const r of this.rivals) {
      if (r.finished) {
        r.score = 1e6 - r.finishTime;
      } else {
        r.score = this._progress(r.lap, r.gateIdx, r.vehicle.pos);
      }
      if (r.score > this.playerScore) pos++;
    }
    this.position = pos;
  }

  _separate(dt = 1 / 60) {
    const cars = this.rivals;
    // Only the closing speed of a contact costs pace. Charging both cars a
    // flat 1.5% of their speed every frame held a pair that touched on corner
    // exit at a 25 km/h crawl — and the follower's gap limit then followed
    // that same crawl, so neither could ever pull away. A scrape that is not
    // closing is free.
    const rub = (a, b, nx, nz) => {
      // Two cars rubbing doors while running abreast are not punting each
      // other; charging them for it locked a side-by-side pair into a crawl
      // that the separation push then held in place. Only a hit along the
      // cars' own axis — one driving into the other — costs pace.
      const ax = Math.sin(a.yaw), az = Math.cos(a.yaw);
      const bx = Math.sin(b.yaw), bz = Math.cos(b.yaw);
      const axN = Math.abs(ax * nx + az * nz);
      const bxN = Math.abs(bx * nx + bz * nz);
      if (axN < 0.55 && bxN < 0.55) return;
      const close = (a.vLong * ax - b.vLong * bx) * nx + (a.vLong * az - b.vLong * bz) * nz;
      if (close < 0.5) return;
      const loss = Math.min(0.4, close * 0.5 * dt);
      a.vLong *= 1 - loss;
      b.vLong *= 1 - loss;
    };
    for (let i = 0; i < cars.length; i++) {
      const a = cars[i].vehicle;
      for (let j = i + 1; j < cars.length; j++) {
        const b = cars[j].vehicle;
        // The old test was a 3.4 m circle. Two cars are about 4.4 m long, so a
        // pair closing at racing speed stepped clean through each other between
        // samples and only ever touched side by side — which is what made a rival
        // look like it had no body in it.
        const hit = obbNormal(
          a.pos.x, a.pos.z, a.yaw, a.halfLength, a.halfWidth,
          b.pos.x, b.pos.z, b.yaw, b.halfLength, b.halfWidth,
        );
        if (!hit) continue;
        const push = hit.pen * 0.5;
        a.pos.x -= hit.nx * push;
        a.pos.z -= hit.nz * push;
        b.pos.x += hit.nx * push;
        b.pos.z += hit.nz * push;
        rub(a, b, hit.nx, hit.nz);
      }
      const dx = a.pos.x - this.player.pos.x;
      const dz = a.pos.z - this.player.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < a.halfLength + this.player.halfLength + a.halfWidth + 2.2 && d > 1e-4) {
        const hit = obbNormal(
          a.pos.x, a.pos.z, a.yaw, a.halfLength, a.halfWidth,
          this.player.pos.x, this.player.pos.z, this.player.yaw ?? 0,
          this.player.halfLength, this.player.halfWidth,
        );
        if (hit) {
          const nx = hit.nx;
          const nz = hit.nz;
          const pen = hit.pen;
          // Decide the impact direction from the pre-separation geometry: a
          // coaxial rear-end or frontal punt resolves its SAT normal sideways,
          // which reads as zero closing speed and let an AI bump the player for
          // free. When the contact normal is square to the centre line, take the
          // centre line as the impact direction so a straight punt still costs
          // condition and control; angled hits keep the SAT normal.
          let inx = nx, inz = nz;
          const clx = this.player.pos.x - a.pos.x, clz = this.player.pos.z - a.pos.z;
          const cll = Math.hypot(clx, clz) || 1;
          if (Math.abs(nx * (clx / cll) + nz * (clz / cll)) < 0.35) { inx = clx / cll; inz = clz / cll; }
          const ma = a.mass || 1400;
          const mp = this.player.mass || 1400;
          // The normal points rival → player, so the player gives ground along
          // +n and the rival recoils along −n, mass-weighted. The old code only
          // nudged the rival and left the player immovable: an AI punt cost the
          // driver nothing.
          a.pos.x -= nx * pen * (mp / (ma + mp));
          a.pos.z -= nz * pen * (mp / (ma + mp));
          this.player.pos.x += nx * pen * (ma / (ma + mp));
          this.player.pos.z += nz * pen * (ma / (ma + mp));
          rub(a, this.player, nx, nz);

          // Contact patch on the rival's box nearest the player, for torque.
          const as = Math.sin(a.yaw);
          const ac = Math.cos(a.yaw);
          const du = (this.player.pos.x - a.pos.x) * as + (this.player.pos.z - a.pos.z) * ac;
          const dw = (this.player.pos.x - a.pos.x) * ac - (this.player.pos.z - a.pos.z) * as;
          const cu = clamp(du, -a.halfLength, a.halfLength);
          const cw = clamp(dw, -a.halfWidth, a.halfWidth);
          const rx = cu * as + cw * ac;
          const rz = cu * ac - cw * as;
          const contactX = a.pos.x + rx;
          const contactZ = a.pos.z + rz;

          const ps = Math.sin(this.player.yaw ?? 0);
          const pc = Math.cos(this.player.yaw ?? 0);
          const pvx = ps * this.player.vLong + pc * (this.player.vLat || 0);
          const pvz = pc * this.player.vLong - ps * (this.player.vLat || 0);
          const pyaw = this.player.yawRate || 0;
          const px = contactX - this.player.pos.x;
          const pz = contactZ - this.player.pos.z;
          const avx = as * a.vLong + ac * (a.vLat || 0);
          const avz = ac * a.vLong - as * (a.vLat || 0);
          const ayaw = a.yawRate || 0;

          // Closing speed of the player relative to the rival along the normal.
          const vn = (pvx + pyaw * pz - avx - ayaw * rz) * inx
            + (pvz - pyaw * px - avz + ayaw * rx) * inz;
          if (vn < -0.2) {
            const rnp = pz * inx - px * inz;
            const rna = rz * inx - rx * inz;
            const ip = this.player.izz || (mp * (this.player.halfLength ** 2 + this.player.halfWidth ** 2)) / 3;
            const ia = a.izz || (ma * (a.halfLength ** 2 + a.halfWidth ** 2)) / 3;
            const invEff = 1 / ma + 1 / mp + (rna * rna) / ia + (rnp * rnp) / ip;
            let j = (-1.16 * vn) / invEff;
            j = Math.min(j, 22 * ma, 13 * mp);
            const jx = j * inx;
            const jz = j * inz;

            a.vLong += (-jx * as - jz * ac) / ma;
            a.vLat += (-jx * ac + jz * as) / ma;
            a.yawRate = (a.yawRate || 0) + clamp((-rz * jx + rx * jz) / ia, -1.2, 1.2);
            a.vLong *= 0.86;

            this.player.vLong += (jx * ps + jz * pc) / mp;
            this.player.vLat += (jx * pc - jz * ps) / mp;
            this.player.yawRate = (this.player.yawRate || 0) + clamp((pz * jx - px * jz) / ip, -1.2, 1.2);

            const closing = -vn;
            if (a.collisionCooldown <= 0 && closing > 1.4) {
              a.collisionCooldown = 0.6;
              const impact = clamp(0.8 + closing * 0.62, 1.2, 8);
              this.player.impact = Math.max(this.player.impact || 0, impact);
              if (this.player.applyDamage) this.player.applyDamage(clamp(impact * 1.7, 1.2, 14));
              // Harder control for a beat after the hit, scaled by how hard it
              // landed: less grip and slower steering until the driver settles.
              this.player.controlLoss = Math.max(this.player.controlLoss || 0, clamp(impact / 8, 0.35, 1));
              if (this.game.effects) this.game.effects.sparkBurst(contactX, 0.72, contactZ, 14, inx, inz, 1.1);
              if (this.game.audio) this.game.audio.crash(clamp(impact / 9, 0.25, 1.1));
            }
          }
        }
      }
      // A rival that fails to dodge a bus used to drive straight through it: the
      // avoidance steering is a bias, not a body. Pushing the two apart costs one
      // reject per traffic car and gives the street something to be hit by.
      const traffic = this.game.traffic;
      if (traffic) {
        const reach = a.halfLength + 8;
        const reach2 = reach * reach;
        for (const c of traffic.cars) {
          const cx = c.pos.x - a.pos.x;
          const cz = c.pos.z - a.pos.z;
          if (cx * cx + cz * cz > reach2) continue;
          const cHit = obbNormal(
            a.pos.x, a.pos.z, a.yaw, a.halfLength, a.halfWidth,
            c.pos.x, c.pos.z, c.yaw, c.halfLength ?? 2.2, c.halfWidth ?? 1.05,
          );
          if (!cHit) continue;
          a.pos.x += cHit.nx * cHit.pen * 0.7;
          a.pos.z += cHit.nz * cHit.pen * 0.7;
          // Velocity, not impulse: a shove in the direction the rival arrived
          // from, capped well below a crash so a glancing brush does not spin the
          // bus across three lanes.
          const shove = Math.min(5, Math.abs(a.vLong) * 0.22);
          c.applyKnock(-cHit.nx * shove, -cHit.nz * shove, 0);
          a.vLong *= 0.99;
        }
      }
    }
  }

  // ── finish ────────────────────────────────────────────────
  _finish() {
    this.phase = 'finished';
    this._updateStandings();
    const race = this.race;
    const pos = this.position;
    const time = this.time;
    // The owner's live reward multiplier scales the purse; the grid's own payout
    // table stays the source, and the local save keeps whole credits.
    const payout = Math.round((pos <= race.payout.length ? race.payout[pos - 1] : 0)
      * (this.game.portalTuning?.rewardMultiplier ?? 1));

    const best = this.save.best?.[race.id];
    const isRecord = !best || time < best;
    if (isRecord) {
      this.save.best = this.save.best || {};
      this.save.best[race.id] = time;
    }
    this.save.races = (this.save.races || 0) + 1;
    // The portal keeps its own tally and best run for the owner's dashboard. The
    // local save above stays the single source of truth for gameplay.
    if (this.game.portalRace) this.game.portalRace(Math.round(time * 1000), race.id, pos);

    let unlockName = null;
    if (pos === 1) {
      this.save.wins = (this.save.wins || 0) + 1;
      if (!this.save.completed.includes(race.id)) this.save.completed.push(race.id);
      const next = RACES.find((r) => r.requires === race.id && !this.save.completed.includes(r.id));
      if (next) unlockName = next.name;
    }

    if (payout > 0) {
      this.save.money += payout;
      this.game.hud.setMoney(this.save.money);
      this.game.audio.cash();
    }
    writeSave(this.save);

    const player = this.player;
    player.vLong = 0;
    player.vLat = 0;
    player.yawRate = 0;

    this._disposeRivals();
    this._disposeCourse();
    this.game.hud.setRaceVisible(false);
    this.game.hud.setLetterbox(false);
    this.game.hud.hideCountdown();
    this.game.hud.showResults({
      position: pos,
      name: race.name,
      time,
      payout,
      best: isRecord ? time : best,
      unlockName,
      isRecord,
      canRetry: true,
    });
    this.game.audio.finish();
    this.game.state = 'results';
    this.phase = 'idle';
    this.race = null;
    this.game.objective = '';
  }

  // ── helpers for HUD / minimap ─────────────────────────────
  hudState() {
    if (this.phase !== 'racing' || this.split) return null;
    return {
      position: this.position,
      total: this.totalRacers,
      lap: this.lap,
      laps: this.race.laps,
      time: this.time,
      name: this.race.name,
    };
  }
}
