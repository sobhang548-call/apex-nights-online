// Module responsibility: split-screen parkour race coordination.
import {
  getParkourCourse,
  createParkourEvent,
  tickParkour,
  parkourActiveAttempt,
  recordParkourCheckpoint,
  finishParkourAttempt,
  rankParkourAttempts,
} from "./parkour.js";

const playerId = (slot) => `p${slot + 1}`;

// Sequential, local-only parkour. The portable parkour module owns the rules and
// clock; this coordinator owns split-screen poses, input isolation, and cleanup.
export class SplitParkourCoordinator {
  constructor(game) {
    this.game = game;
    this.event = null;
    this.course = null;
    this.players = [];
    this.byId = new Map();
    this.saved = [];
    this.barrierCourse = null;
    this.clockMs = 0;
    this._turnSignature = "";
    this._count = 0;
    this._goUntilMs = 0;
    this._resultsShown = false;
  }

  get active() {
    return !!this.event;
  }

  get phase() {
    return this.event?.phase || null;
  }

  get activeAttempt() {
    return this.active ? parkourActiveAttempt(this.event) : null;
  }

  get activeSlot() {
    const attempt = this.activeAttempt;
    return attempt ? (this.byId.get(attempt.playerId)?.slot ?? null) : null;
  }

  // Traffic and props are solid only against the car currently taking its turn.
  // Countdown, intermission, and results cars are all frozen spectators.
  get activeVehicle() {
    if (!this.active || this.event.phase !== "running") return null;
    const slot = this.activeSlot;
    return slot == null ? null : this.byId.get(playerId(slot))?.vehicle || null;
  }

  start(courseId) {
    const course = getParkourCourse(courseId);
    const multi = this.game.multi;
    const players = multi?.players?.length
      ? [...multi.players]
          .filter((p) => Number.isInteger(p.slot) && p.slot >= 0 && p.slot < 4)
          .sort((a, b) => (a.number || a.slot + 1) - (b.number || b.slot + 1))
      : [];
    if (!course || players.length < 2 || players.length > 4) return false;

    this.stop();
    this.players = players;
    this.byId = new Map(players.map((p) => [playerId(p.slot), p]));
    this.course = course;
    this.event = createParkourEvent(
      courseId,
      players.map((p) => ({
        id: playerId(p.slot),
        number: p.number || p.slot + 1,
      })),
      0,
      { unlimited: true },
    );
    this.saved = players.map((p) => ({
      slot: p.slot,
      x: p.vehicle.pos.x,
      y: p.vehicle.y,
      z: p.vehicle.pos.z,
      yaw: p.vehicle.yaw,
      damageLocked: !!p.vehicle.damageLocked,
    }));
    this.clockMs = 0;
    this._resultsShown = false;
    this._count = 0;
    this._turnSignature = "";

    // The portable course objects are metadata; city courses carry the actual
    // collider and mesh. Join them by the stable public course id only.
    this.barrierCourse =
      this.game.world?.parkourCourses?.find((c) => c.id === courseId) || null;

    for (const p of this.players) {
      const number = p.number || p.slot + 1;
      this._place(p.vehicle, course.staging[number - 1]);
    }
    this._setBarrier(true);
    this._syncTurn(0);
    return true;
  }

  update(dt) {
    if (!this.active) return false;
    if (Number.isFinite(dt) && dt > 0) this.clockMs += dt * 1000;
    const now = Math.round(this.clockMs);
    tickParkour(this.event, now);
    this._syncTurn(now);

    if (this.event.phase === "countdown" || this.event.phase === "running") {
      const reason = this._dnfReason();
      if (reason)
        finishParkourAttempt(
          this.event,
          this.activeAttempt.playerId,
          reason,
          now,
        );
    }
    if (this.event.phase === "running") this._recordCheckpoint(now);
    this._syncTurn(now);
    this._syncDamageLocks();

    if (this.event.phase === "results" && !this._resultsShown)
      this._showResults();
    return true;
  }

  controlsAllowed(slot) {
    return (
      this.active &&
      this.event.phase === "running" &&
      this.activeSlot === slot &&
      !this.game.voteOpen
    );
  }

  simulates(slot) {
    return this.controlsAllowed(slot);
  }

  hudFor(slot) {
    if (!this.active) return null;
    const attempt = this.event.attempts.find(
      (a) => a.playerId === playerId(slot),
    );
    if (!attempt) return null;
    const active = this.activeSlot === slot;
    const target =
      active &&
      (this.event.phase === "countdown" || this.event.phase === "running")
        ? this.course.gates[attempt.checkpoint] || null
        : null;
    return {
      course: this.course,
      phase: this.event.phase,
      count:
        this.event.phase === "countdown"
          ? Math.max(
              1,
              Math.ceil((this.event.countdownEndsAt - this.clockMs) / 1000),
            )
          : 0,
      go: this.event.phase === "running" && this.clockMs < this._goUntilMs,
      elapsedMs:
        this.event.phase === "running" && this.event.turnStartedAt != null
          ? Math.max(0, this.clockMs - this.event.turnStartedAt)
          : 0,
      remainingMs:
        this.event.deadlineAt == null
          ? null
          : Math.max(0, this.event.deadlineAt - this.clockMs),
      checkpoint: attempt.checkpoint,
      totalGates: this.course.gates.length,
      active,
      attempt,
      number: attempt.number,
      status: attempt.status,
      reason: attempt.reason,
      timeMs: attempt.timeMs,
      target,
    };
  }

  stop() {
    if (!this.active) return false;
    const bySlot = new Map(this.players.map((p) => [p.slot, p]));
    for (const pose of this.saved) {
      const player = bySlot.get(pose.slot);
      if (!player) continue;
      player.vehicle.damageLocked = pose.damageLocked;
      this._place(player.vehicle, pose);
      player.vehicle.damageLocked = pose.damageLocked;
    }
    this._setBarrier(false);
    this.event = null;
    this.course = null;
    this.players = [];
    this.byId.clear();
    this.saved = [];
    this.barrierCourse = null;
    this.clockMs = 0;
    this._turnSignature = "";
    this._count = 0;
    this._goUntilMs = 0;
    this._resultsShown = false;
    return true;
  }

  _place(vehicle, pose) {
    vehicle.setPose(pose.x, pose.z, pose.yaw || 0);
    vehicle.vLong = 0;
    vehicle.vLat = 0;
    vehicle.yawRate = 0;
    let y = pose.y;
    if (!Number.isFinite(y)) {
      const ground = this.game.world?.groundHeightAt?.(pose.x, pose.z, 0);
      y = Number.isFinite(ground) ? ground : 0;
    }
    vehicle.y = y;
    vehicle._groundY = vehicle.y;
    vehicle._syncTransform();
  }

  _setBarrier(open) {
    if (this.barrierCourse) this.game._setBarrier?.(this.barrierCourse, open);
  }

  _syncTurn(now) {
    const signature = `${this.event.phase}:${this.event.activeIndex}`;
    const changed = signature !== this._turnSignature;
    if (changed) {
      this._turnSignature = signature;
      if (this.event.phase === "countdown" || this.event.phase === "running") {
        const slot = this.activeSlot;
        const player = slot == null ? null : this.byId.get(playerId(slot));
        if (player) this._place(player.vehicle, this.course.start);
      }
    }

    if (this.event.phase === "countdown") {
      const count = Math.max(
        1,
        Math.ceil((this.event.countdownEndsAt - now) / 1000),
      );
      if (count !== this._count) {
        this._count = count;
        this.game.audio?.countdown?.(false);
      }
    } else if (this.event.phase === "running") {
      if (changed) this._goUntilMs = now + 750;
      if (this._count) this.game.audio?.countdown?.(true);
      this._count = 0;
    }
    this._syncDamageLocks();
  }

  _syncDamageLocks() {
    const drivingSlot =
      this.event?.phase === "running" ? this.activeSlot : null;
    for (const p of this.players)
      p.vehicle.damageLocked = p.slot !== drivingSlot;
  }

  _dnfReason() {
    const slot = this.activeSlot;
    if (slot == null) return null;
    const input = this.game.input;
    const pad = this.game.multi?.padSlotFor?.(slot);
    const player = this.byId.get(playerId(slot));
    if (player?.padIndex != null && !pad) return "disconnect";
    // The keyboard belongs to P1 only. Every pad reports canonical reset edges,
    // so P1's pad and guest pads take exactly the same route.
    if ((slot === 0 && input?.pressed?.("KeyR")) || pad?.edge?.has("KeyR"))
      return "reset";
    if ((slot === 0 && input?.pressed?.("KeyX")) || pad?.back) return "forfeit";
    return null;
  }

  _recordCheckpoint(now) {
    const attempt = this.activeAttempt;
    const vehicle = this.activeVehicle;
    const gate = this.course.gates[attempt.checkpoint];
    if (!vehicle || !gate) return;
    const dx = vehicle.pos.x - gate.x;
    const dy = vehicle.y - gate.y;
    const dz = vehicle.pos.z - gate.z;
    if (
      dx * dx + dy * dy + dz * dz >
      this.course.gateRadius * this.course.gateRadius
    )
      return;
    recordParkourCheckpoint(
      this.event,
      attempt.playerId,
      attempt.checkpoint,
      now,
    );
  }

  _showResults() {
    this._resultsShown = true;
    const ranked = rankParkourAttempts(this.event);
    const winner =
      ranked.find((attempt) => attempt.status === "finished") || null;
    const results = ranked.map((attempt, index) => {
      const player = this.byId.get(attempt.playerId);
      return {
        ...attempt,
        name: player?.name || `P${attempt.number}`,
        position: index + 1,
        time: attempt.timeMs == null ? null : attempt.timeMs / 1000,
        totalGates: this.course.gates.length,
      };
    });
    this.game.state = "splitResults";
    this.game.multi?.showSplitResults?.({
      parkour: {
        course: this.course,
        winner: winner
          ? results.find((r) => r.playerId === winner.playerId)
          : null,
        ranked: results,
      },
      results,
    });
  }
}
