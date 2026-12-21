// Module responsibility: online parkour session coordination.
import { CAR_BY_ID, purchasedCosmetics } from "../data.js";
import { applyRemotePose } from "./online-collision.js";
import {
  getParkourCourse,
  parkourActiveAttempt,
  parkourGateReached,
} from "./parkour.js";

const emptyInput = () => ({
  throttle: 0,
  brake: 0,
  steer: 0,
  handbrake: false,
  boost: false,
});
const round = (value) => Math.round(value * 100) / 100;
const finite = (value, min, max) =>
  Number.isFinite(value) && value >= min && value <= max;
const STATE_STALE_MS = 2000;

function validMotion(value, turnStartedAt, now) {
  return value &&
    Number.isSafeInteger(value.at) &&
    value.at >= turnStartedAt &&
    value.at <= now &&
    now - value.at <= STATE_STALE_MS &&
    finite(value.x, -2000, 2000) &&
    finite(value.y, -100, 500) &&
    finite(value.z, -2000, 2000) &&
    finite(value.yaw, -1e6, 1e6) &&
    finite(value.speed, 0, 500)
    ? value
    : null;
}

export class OnlineParkour {
  constructor(manager) {
    this.manager = manager;
    this.game = manager.game;
    this.transport = null;
    this.room = null;
    this.event = null;
    this._ranking = null;
    this.course = null;
    this.localId = null;
    this.localAttempt = null;
    this._active = false;
    this._sendElapsed = 1;
    this._pendingCheckpoint = null;
    this._checkpointRetryAt = 0;
    this._turnSignature = "";
    this._count = 0;
    this._goTimer = 0;
    this._goShown = false;
    this._resultsShown = false;
  }

  get active() {
    return this._active;
  }
  get activeAttempt() {
    return this.event ? parkourActiveAttempt(this.event) : null;
  }
  get localDriving() {
    return (
      this._active &&
      this.event?.phase === "running" &&
      this.activeAttempt?.playerId === this.localId
    );
  }

  start(value, transport, room, options = {}) {
    const course = value && getParkourCourse(value.courseId);
    const localId = transport?.playerId || this.game.driver?.id || room?.hostId;
    const local = room?.players?.find((player) => player.id === localId);
    const attempt = value?.attempts?.find((row) => row.playerId === localId);
    if (!course || !transport || !room || !local || !attempt) return false;
    if (this._active && !options.resume) this.dispose();
    this.transport = transport;
    this.room = room;
    this.localId = localId;
    this.event = value;
    this._ranking = options.ranking || null;
    this.course = course;
    this.localAttempt = attempt;
    this._active = true;
    this._resultsShown = false;
    this._pendingCheckpoint = null;
    this._checkpointRetryAt = 0;
    this._sendElapsed = 1;
    this._turnSignature = "";
    this._count = 0;
    this._goTimer = 0;
    this._goShown = false;
    this._barrierCourse =
      this.game.world?.parkourCourses?.find((item) => item.id === course.id) ||
      null;
    this._setBarrier(true);
    this.manager.onlineRoam?.suspend();
    this.manager.online = true;
    this.manager.onlineSession = this;
    this.manager.phase = "idle";
    this.manager.race = null;
    this.manager.rivals = [];
    this._syncGhosts();
    this._syncTurn(true);
    this.game.state = "play";
    this.game.hud.show?.();
    this.game.hud.hidePrompt?.();
    this.game.hud.hideResults?.();
    this.game.hud.setNav?.(null);
    this.game.hud.setRaceVisible?.(false);
    this.game.hud.setLetterbox?.(false);
    this.game.nav?.clear?.();
    this.game.nav?.setBeaconVisible?.(false);
    this.game.cameraMode = "chase";
    this.game.camera.setMode?.("chase");
    if (this.event.phase === "results") this._showResults();
    return true;
  }

  resync(value, transport = this.transport, room = this.room, ranking = null) {
    if (!this._active || !value || !transport || !room) return false;
    const attempt = value.attempts.find((row) => row.playerId === this.localId);
    if (!attempt || !getParkourCourse(value.courseId)) return false;
    this.transport = transport;
    this.room = room;
    this.event = value;
    this._ranking = ranking || null;
    this.course = getParkourCourse(value.courseId);
    this.localAttempt = attempt;
    this._pendingCheckpoint = null;
    this._checkpointRetryAt = 0;
    this._sendElapsed = 1;
    this._syncGhosts();
    this._syncTurn(true);
    if (value.phase === "results") this._showResults();
    return true;
  }

  apply(value, ranking = null) {
    if (!this._active || !value || !getParkourCourse(value.courseId))
      return false;
    const attempt = value.attempts.find((row) => row.playerId === this.localId);
    if (!attempt) return false;
    this.event = value;
    this._ranking = ranking || null;
    this.course = getParkourCourse(value.courseId);
    this.localAttempt = attempt;
    this._pendingCheckpoint = null;
    this._checkpointRetryAt = 0;
    this._syncTurn(false);
    if (value.phase === "results") this._showResults();
    return true;
  }

  syncRoom(room) {
    if (!this._active || !room) return false;
    this.room = room;
    this._syncGhosts();
    return true;
  }

  controls() {
    if (!this.localDriving) return emptyInput();
    const input = this.game.input;
    return {
      throttle: input.throttle,
      brake: input.brake,
      steer: input.steer,
      handbrake: input.handbrake,
      boost: input.boost,
    };
  }

  forfeit() {
    if (
      !this._active ||
      !this.localAttempt ||
      !["countdown", "running"].includes(this.event.phase) ||
      this.activeAttempt?.playerId !== this.localId
    )
      return false;
    return this.transport.parkourForfeit() === true;
  }

  update(dt) {
    if (!this._active) return false;
    const now = this.transport.serverNow();
    this._syncTurn(false);
    this._syncDamageLock();
    if (this.event.phase === "countdown") {
      const count = Math.max(
        1,
        Math.ceil((this.event.countdownEndsAt - now) / 1000),
      );
      if (count !== this._count) {
        this._count = count;
        this.game.hud.showCountdown?.(count);
        this.game.audio?.countdown?.(false);
      }
    } else if (this.event.phase === "running") {
      if (this._count || !this._goShown) {
        this.game.hud.showGo?.();
        this.game.audio?.countdown?.(true);
        this._count = 0;
        this._goShown = true;
        this._goTimer = 1.2;
        this._sendElapsed = 1;
      }
    }
    if (this._goTimer > 0) {
      this._goTimer -= dt;
      if (this._goTimer <= 0) this.game.hud.hideCountdown?.();
    }
    this._updateRemotes(now, dt);
    if (this.localDriving) {
      this._sendElapsed += dt;
      if (this._sendElapsed >= 0.1) {
        this._sendElapsed -= 0.1;
        this._sendState();
      }
      this._updateCheckpoint(now);
    } else {
      this._pendingCheckpoint = null;
    }
    this._updateObjective(now);
    return true;
  }

  rankedResults() {
    if (
      !this.event ||
      this.event.phase !== "results" ||
      !this.room ||
      !Array.isArray(this._ranking)
    )
      return [];
    const attempts = new Map(
      this.event.attempts.map((attempt) => [attempt.playerId, attempt]),
    );
    if (
      this._ranking.length !== attempts.size ||
      new Set(this._ranking).size !== attempts.size ||
      !this._ranking.every((id) => attempts.has(id))
    )
      return [];
    const players = new Map(
      this.room.players.map((player) => [player.id, player]),
    );
    return this._ranking.map((id, index) => {
      const attempt = attempts.get(id);
      const player = players.get(id) || {};
      const dnf = attempt.status === "dnf";
      return {
        id: attempt.playerId,
        number: attempt.number,
        position: index + 1,
        username: player.username || `PLAYER ${attempt.number}`,
        result: {
          position: index + 1,
          timeMs: attempt.timeMs,
          bestLapMs: attempt.timeMs,
          dnf,
          reason: attempt.reason,
        },
      };
    });
  }

  _syncGhosts() {
    const present = new Set(this.manager.remotes.map((remote) => remote.id));
    for (const player of this.room.players) {
      if (player.id === this.localId || present.has(player.id)) continue;
      const def = CAR_BY_ID[player.carId] || CAR_BY_ID.sp320;
      const owned = this.game.save?.owned?.[player.carId] || {};
      const staging =
        this.course.staging[player.number - 1] || this.course.staging[0];
      const vehicle = new this.game.VehicleClass(
        this.game.scene,
        def,
        owned.upgrades || {},
        purchasedCosmetics(this.game.save, player.carId),
        { simple: true, driverName: player.username, x: staging.x, z: staging.z, yaw: staging.yaw || 0 },
      );
      vehicle.y = staging.y;
      vehicle._groundY = staging.y;
      vehicle.damageLocked = true;
      vehicle._syncTransform?.();
      this.manager.remotes.push({
        id: player.id,
        username: player.username,
        vehicle,
      });
      present.add(player.id);
    }
    const allowed = new Set(this.room.players.map((player) => player.id));
    for (let index = this.manager.remotes.length - 1; index >= 0; index--) {
      const remote = this.manager.remotes[index];
      if (allowed.has(remote.id) && remote.id !== this.localId) continue;
      remote.vehicle.dispose();
      this.manager.remotes.splice(index, 1);
    }
  }

  _syncTurn(forcePose) {
    const signature = `${this.event.phase}:${this.event.activeIndex}`;
    if (signature === this._turnSignature && !forcePose) return;
    this._turnSignature = signature;
    this._count = 0;
    this._goTimer = 0;
    this._goShown = false;
    this._pendingCheckpoint = null;
    const active = this.activeAttempt;
    for (const remote of this.manager.remotes) {
      const player = this.room.players.find((row) => row.id === remote.id);
      const pose =
        active?.playerId === remote.id &&
        ["countdown", "running"].includes(this.event.phase)
          ? this.course.start
          : this.course.staging[(player?.number || 1) - 1];
      this._place(remote.vehicle, pose);
    }
    if (
      active?.playerId === this.localId &&
      ["countdown", "running"].includes(this.event.phase)
    ) {
      const now = this.transport.serverNow();
      const sampled =
        this.event.phase === "running"
          ? validMotion(
              this.transport.sample(this.localId, now, true),
              this.event.turnStartedAt,
              now,
            )
          : null;
      this._place(this.game.player, sampled || this.course.start);
    } else {
      this._place(
        this.game.player,
        this.course.staging[this.localAttempt.number - 1],
      );
    }
    this.game.camera.snap?.(this.game.player);
    this._syncDamageLock();
  }

  _updateRemotes(now, dt) {
    const active = this.activeAttempt;
    for (const remote of this.manager.remotes) {
      if (this.event.phase !== "running" || active?.playerId !== remote.id)
        continue;
      const pose = validMotion(
        this.transport.sample(remote.id, now, true),
        this.event.turnStartedAt,
        now,
      );
      if (pose) applyRemotePose(remote, pose, dt);
    }
  }

  _syncDamageLock() {
    this.game.player.damageLocked = !this.localDriving;
    for (const remote of this.manager.remotes)
      remote.vehicle.damageLocked = true;
  }

  _sendState() {
    const player = this.game.player;
    this.transport.sendState({
      x: round(player.pos.x),
      y: round(player.y ?? player.pos.y ?? 0),
      z: round(player.pos.z),
      yaw: round(player.yaw),
      speed: round(Math.hypot(player.vLong, player.vLat || 0) * 3.6),
    });
  }

  _updateCheckpoint(now) {
    const index = this.localAttempt.checkpoint;
    const gate = this.course.gates[index];
    if (!gate) return;
    const player = this.game.player;
    if (
      !parkourGateReached(
        this.course,
        index,
        player.pos.x,
        player.y,
        player.pos.z,
        this.course.gateRadius * 0.8,
      )
    ) {
      this._pendingCheckpoint = null;
      return;
    }
    if (this._pendingCheckpoint === index && now < this._checkpointRetryAt)
      return;
    this._pendingCheckpoint = index;
    this._checkpointRetryAt = now + 500;
    this.transport.parkourCheckpoint(index);
  }

  _updateObjective(now) {
    const attempt = this.localAttempt;
    const active = this.activeAttempt?.playerId === this.localId;
    let text;
    if (this.event.phase === "results") {
      text = `${this.course.name} · FINAL RANKINGS`;
    } else if (this.event.phase === "running" && active) {
      const elapsed = Math.max(0, now - this.event.turnStartedAt) / 1000;
      text = `${this.course.name} · P${attempt.number} · GATE ${attempt.checkpoint + 1}/${this.course.gates.length} · ${elapsed.toFixed(1)}S`;
    } else if (["countdown", "running"].includes(this.event.phase)) {
      text = `${this.course.name} · P${this.activeAttempt.number} DRIVING · P${attempt.number} STAGED`;
    } else {
      text = `${this.course.name} · NEXT DRIVER SOON`;
    }
    this.game.hud.setObjective?.(text);
  }

  _showResults() {
    if (this._resultsShown) return;
    this._resultsShown = true;
    this.game.hud.hideCountdown?.();
    this.game.hud.setRaceVisible?.(false);
    this.game.hud.setLetterbox?.(false);
    this.game.showOnlineParkourResults?.(this.rankedResults());
  }

  _place(vehicle, pose) {
    const fallback = Number.isFinite(pose.y) ? pose.y : 0;
    const ground = this.game.world?.groundHeightAt?.(pose.x, pose.z, fallback);
    vehicle.setPose(pose.x, pose.z, pose.yaw || 0);
    vehicle.y = Number.isFinite(ground) ? ground : fallback;
    vehicle._groundY = vehicle.y;
    vehicle.vLong = 0;
    vehicle.vLat = 0;
    vehicle.yawRate = 0;
    vehicle._syncTransform?.();
  }

  _setBarrier(open) {
    if (this._barrierCourse) this.game._setBarrier?.(this._barrierCourse, open);
  }

  _clearGhosts() {
    for (const remote of this.manager.remotes) remote.vehicle.dispose();
    this.manager.remotes.length = 0;
  }

  dispose() {
    if (!this._active) return;
    this._active = false;
    this._setBarrier(false);
    this._clearGhosts();
    this.game.player.damageLocked = false;
    if (this.manager.onlineSession === this) this.manager.onlineSession = null;
    if (this.game.onlineParkour === this) this.game.onlineParkour = null;
    this.manager.online = false;
    this.manager.phase = "idle";
    this.manager.race = null;
    this.game.hud.hideCountdown?.();
    this.game.hud.setRaceVisible?.(false);
    this.game.hud.setLetterbox?.(false);
    this.event = null;
    this._ranking = null;
    this.course = null;
    this.room = null;
    this.transport = null;
    this.localAttempt = null;
    this._barrierCourse = null;
  }
}
