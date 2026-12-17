// Module responsibility: online race state and remote participant coordination.
import { CAR_BY_ID, RACE_BY_ID, purchasedCosmetics } from "../data.js";
import { applyRemotePose, separateOnlineVehicles } from "./online-collision.js";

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
const validBestLapMs = (value) =>
  Number.isInteger(value) && value >= 0 && value <= 86400000;

function validRacingState(value, race, laps, startAt) {
  return value &&
    Number.isSafeInteger(value.at) &&
    value.at >= startAt &&
    finite(value.x, -2000, 2000) &&
    finite(value.y, -100, 500) &&
    finite(value.z, -2000, 2000) &&
    finite(value.yaw, -1e6, 1e6) &&
    finite(value.speed, 0, 200) &&
    Number.isInteger(value.lap) &&
    value.lap >= 1 &&
    value.lap <= laps &&
    Number.isInteger(value.gateIdx) &&
    value.gateIdx >= 0 &&
    value.gateIdx < race.gates.length
    ? value
    : null;
}

export class OnlineRace {
  constructor(manager) {
    this.manager = manager;
    this.game = manager.game;
    this.transport = null;
    this.room = null;
    this.localId = null;
    this._sendElapsed = 0.05;
    this._sampleAt = 0;
    this._finished = false;
    this._lastCount = null;
    this._knownResults = new Map();
    this._pendingFinish = null;
    this._finishSent = false;
    this._finishRetryAt = 0;
    this._lapTimingReliable = true;
  }

  start(room, transport) {
    const race = RACE_BY_ID[room?.raceId];
    const localId = transport?.playerId || this.game.driver?.id || room?.hostId;
    if (
      !race ||
      room?.status !== "racing" ||
      room.laps !== race.laps ||
      !room.players.some((player) => player.id === localId)
    )
      return false;
    this.transport = transport;
    this.room = room;
    this.localId = localId;
    this._finished = false;
    this._pendingFinish = null;
    this._finishSent = false;
    this._finishRetryAt = 0;
    this._sendElapsed = 0.05;
    const serverNow = transport.serverNow();
    const elapsed = Math.max(0, (serverNow - room.startAt) / 1000);
    const localPlayer = room.players.find((player) => player.id === localId);
    const localState =
      serverNow >= room.startAt
        ? validRacingState(
            localPlayer?.lastState,
            race,
            room.laps,
            room.startAt,
          )
        : null;
    const serverBestLapMs = localPlayer?.result?.bestLapMs;
    this._sampleAt = serverNow;
    this._lastCount = null;
    this._knownResults.clear();
    const manager = this.manager;
    const game = this.game;
    manager.onlineRoam?.suspend();
    manager.online = true;
    manager.onlineSession = this;
    manager.race = { ...race, laps: room.laps };
    manager._lastRaceId = race.id;
    manager.rivals = [];
    this._clearGhosts();
    manager.phase = "countdown";
    manager.phaseTimer = 0;
    manager.count = 3;
    manager.time = elapsed;
    manager.lap = localState?.lap || 1;
    manager.nextIdx = localState?.gateIdx ?? 0;
    manager.position = 1;
    manager.playerScore = 0;
    manager.onlineStartAt = room.startAt;
    manager._goTimer = 0;
    manager._bestLap = validBestLapMs(serverBestLapMs)
      ? serverBestLapMs / 1000
      : 0;
    manager._lapStartedAt = elapsed;
    // A cold client can restore progress, but the Worker does not persist lap
    // splits. Do not treat the partial lap observed after reconnect as a lap time.
    this._lapTimingReliable = serverNow < room.startAt;
    manager.courseS = undefined;
    manager.coursePrev = undefined;
    manager._buildRoute();
    manager._buildCourseVisuals?.();
    game.state = "play";
    game.hud.show?.();
    game.hud.hidePrompt();
    game.hud.hideResults();
    game.hud.setNav(null);
    game.hud.setRaceVisible(false);
    game.hud.setLetterbox(true);
    game.hud.setObjective(
      `${manager.race.name} · ONLINE · ${manager.lap}/${room.laps}`,
      manager.distanceToFinish?.(),
    );
    if (game.nav) {
      game.nav.clear();
      game.nav.setBeaconVisible(false);
    }
    game.cameraMode = "chase";
    game.camera.setMode("chase");

    const players = [...room.players].sort((a, b) => a.number - b.number);
    const p0 = manager.route[0];
    const p1 = manager.route[1] || manager.race.gates[0];
    const yaw = Math.atan2(p1.x - p0.x, p1.z - p0.z);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);
    const lane = players.length > 3 ? 3.1 : 3.7;
    players.forEach((player, index) => {
      const side = (index - (players.length - 1) / 2) * lane;
      const gridX = p0.x + rightX * side;
      const gridZ = p0.z + rightZ * side;
      const state =
        serverNow >= room.startAt
          ? validRacingState(player.lastState, race, room.laps, room.startAt)
          : null;
      const x = state?.x ?? gridX;
      const z = state?.z ?? gridZ;
      const poseYaw = state?.yaw ?? yaw;
      const y = state?.y ?? game.world?.groundHeightAt?.(x, z, 0) ?? 0;
      if (player.id === this.localId) {
        const vehicle = game.player;
        vehicle.setPose(x, z, poseYaw);
        vehicle.y = y;
        vehicle._groundY = y;
        vehicle.vLong = state ? state.speed / 3.6 : 0;
        vehicle.vLat = 0;
        vehicle.yawRate = 0;
        vehicle._syncTransform?.();
        game.camera.snap(vehicle);
        return;
      }
      const def = CAR_BY_ID[player.carId] || CAR_BY_ID.sp320;
      const owned = game.save?.owned?.[player.carId] || {};
      const vehicle = new game.VehicleClass(
        game.scene,
        def,
        owned.upgrades || {},
        purchasedCosmetics(game.save, player.carId),
        {
          simple: true,
          driverName: player.username,
          x,
          z,
          yaw: poseYaw,
        },
      );
      vehicle.y = y;
      vehicle._groundY = y;
      vehicle.vLong = state ? state.speed / 3.6 : 0;
      vehicle._syncTransform?.();
      manager.remotes.push({
        id: player.id,
        username: player.username,
        vehicle,
        result: player.result,
        lap: state?.lap || 1,
        gateIdx: state?.gateIdx ?? 0,
      });
    });
    game.audio.ui();
    this._countdown(3);
    return true;
  }

  resync(room, transport) {
    const race = RACE_BY_ID[room?.raceId];
    const localId = transport?.playerId || this.game.driver?.id;
    const manager = this.manager;
    if (
      !race ||
      room?.status !== "racing" ||
      room.laps !== race.laps ||
      manager.onlineSession !== this ||
      manager.race?.id !== race.id ||
      !Array.isArray(room.players) ||
      !room.players.some((player) => player.id === localId)
    )
      return false;

    this.transport = transport;
    this.room = room;
    this.localId = localId;
    this.applyResults(room.players);
    for (const player of room.players) {
      const remote = manager.remotes.find((item) => item.id === player.id);
      const state = player.lastState;
      if (!remote || !state) continue;
      if (
        Number.isInteger(state.lap) &&
        state.lap >= 1 &&
        state.lap <= room.laps
      )
        remote.lap = state.lap;
      if (
        Number.isInteger(state.gateIdx) &&
        state.gateIdx >= 0 &&
        state.gateIdx < race.gates.length
      ) {
        remote.gateIdx = state.gateIdx;
      }
      applyRemotePose(remote, state, 0);
    }

    const serverNow = transport.serverNow();
    this._sampleAt = serverNow;
    if (this._finished) {
      manager.phase = "finished";
      if (this._pendingFinish) {
        this._finishSent = false;
        this._finishRetryAt = serverNow;
      }
      return true;
    }

    const elapsed = Math.max(0, (serverNow - room.startAt) / 1000);
    manager.onlineStartAt = room.startAt;
    manager.time = elapsed;
    if (serverNow < room.startAt) {
      manager.phase = "countdown";
      manager.phaseTimer = 0;
      manager.count = 3;
      manager._lapStartedAt = 0;
      this._lapTimingReliable = true;
      manager._goTimer = 0;
      this._lastCount = null;
      this._countdown(3);
      return true;
    }

    const localPlayer = room.players.find((player) => player.id === localId);
    const localState = validRacingState(
      localPlayer?.lastState,
      race,
      room.laps,
      room.startAt,
    );
    if (localState) {
      manager.lap = localState.lap;
      manager.nextIdx = localState.gateIdx;
      const vehicle = this.game.player;
      vehicle.setPose(localState.x, localState.z, localState.yaw);
      vehicle.y = localState.y;
      vehicle._groundY = localState.y;
      vehicle.vLong = localState.speed / 3.6;
      vehicle.vLat = 0;
      vehicle.yawRate = 0;
      vehicle._syncTransform?.();
      this.game.camera.snap(vehicle);
    }
    manager._lapStartedAt = elapsed;
    this._lapTimingReliable = false;
    manager.phase = "racing";
    manager._goTimer = 0;
    this.game.hud.hideCountdown();
    this.game.hud.setLetterbox(false);
    this.game.hud.setRaceVisible(true);
    this.game.camera.setMode(
      this.game.cameraMode === "hood" ? "hood" : "chase",
    );
    this.game.camera.snap(this.game.player);
    this._updateStandings();
    return true;
  }

  _countdown(count) {
    if (this._lastCount === count) return;
    this._lastCount = count;
    this.manager.count = count;
    this.game.hud.showCountdown(count);
    this.game.audio.countdown(false);
  }

  controls() {
    if (
      this.transport?.connected === false ||
      this.manager.phase !== "racing" ||
      this._finished
    )
      return emptyInput();
    const input = this.game.input;
    return {
      throttle: input.throttle,
      brake: input.brake,
      steer: input.steer,
      handbrake: input.handbrake,
      boost: input.boost,
    };
  }

  _retryFinish(now) {
    if (
      !this._pendingFinish ||
      this._finishSent ||
      !this.transport ||
      now < this._finishRetryAt
    )
      return;
    this._finishSent = this.transport.finish(this._pendingFinish) === true;
    this._finishRetryAt = now + 250;
  }

  _acceptResult(id, result) {
    this._knownResults.set(id, result);
    if (id === this.localId) {
      this._pendingFinish = null;
      this._finishSent = true;
      if (!this._finished) {
        this._finished = true;
        this.manager.phase = "finished";
        this.game.hud.setRaceVisible(false);
        this.game.hud.setLetterbox(false);
        this.game.hud.hideCountdown();
        this.manager._disposeCourse?.();
        this._clearGhosts();
      }
    }
    const remote = this.manager.remotes.find((item) => item.id === id);
    if (remote) remote.result = result;
  }

  update(dt, { presentation = true, presentationDt = dt } = {}) {
    if (this.transport?.connected === false) return;
    const manager = this.manager;
    const visualDt = Number.isFinite(presentationDt)
      ? Math.max(0, presentationDt)
      : dt;
    this._retryFinish(this.transport?.serverNow?.() ?? 0);
    if (manager.phase === "countdown") {
      const remaining = this.room.startAt - this.transport.serverNow();
      if (remaining <= 0) {
        const now = this.transport.serverNow();
        const elapsed = Math.max(0, (now - this.room.startAt) / 1000);
        this._sampleAt = now;
        manager.phase = "racing";
        manager.time = elapsed;
        manager._lapStartedAt = elapsed;
        this._goTimer = 1.2;
        this._lastCount = 0;
        this.game.hud.showGo();
        this.game.audio.countdown(true);
        this.game.hud.setLetterbox(false);
        this.game.hud.setRaceVisible(true);
        this.game.camera.setMode(
          this.game.cameraMode === "hood" ? "hood" : "chase",
        );
        this.game.camera.snap(this.game.player);
        this.game.warmOnline?.();
      } else {
        this._countdown(Math.max(1, Math.ceil(remaining / 1000)));
        if (presentation)
          this.game.camera.updateCinematic?.(visualDt, this.game.player, 1, 12);
      }
      return;
    }
    if (manager.phase !== "racing" || this._finished) return;
    manager.time += dt;
    this._sampleAt += dt * 1000;
    if (manager._goTimer > 0) {
      manager._goTimer -= dt;
      if (manager._goTimer <= 0) this.game.hud.hideCountdown();
    }
    const now = this._sampleAt;
    for (const remote of manager.remotes) {
      const pose = this.transport.sample(remote.id, now);
      if (!pose) continue;
      if (Number.isInteger(pose.lap)) remote.lap = pose.lap;
      if (Number.isInteger(pose.gateIdx)) remote.gateIdx = pose.gateIdx;
      applyRemotePose(remote, pose, dt);
    }
    separateOnlineVehicles(manager, dt);
    this._sendElapsed += dt;
    if (this._sendElapsed >= 0.05) {
      this._sendElapsed -= 0.05;
      const player = this.game.player;
      this.transport.sendState({
        x: round(player.pos.x),
        y: round(player.y ?? player.pos.y ?? 0),
        z: round(player.pos.z),
        yaw: round(player.yaw),
        speed: round(Math.hypot(player.vLong, player.vLat || 0) * 3.6),
        lap: manager.lap,
        gateIdx: manager.nextIdx,
      });
    }
    manager._updatePlayerProgress(dt);
    if (manager.phase !== "racing" || this._finished) return;
    this._updateStandings();
    if (presentation) {
      this.game.hud.updateRace({
        position: manager.position,
        total: manager.remotes.length + 1,
        lap: manager.lap,
        laps: this.room.laps,
        time: manager.time,
        name: manager.race.name,
      });
    }
  }

  _updateStandings() {
    const manager = this.manager;
    manager.playerScore = manager._progress(
      manager.lap,
      manager.nextIdx,
      this.game.player.pos,
    );
    let position = 1;
    for (const remote of manager.remotes) {
      const score = remote.result
        ? 1e6 - remote.result.timeMs
        : manager._progress(
            remote.lap || 1,
            remote.gateIdx || 0,
            remote.vehicle.pos,
          );
      if (score > manager.playerScore) position++;
    }
    manager.position = position;
  }

  completeGate() {
    if (this._finished || this.manager.phase !== "racing") return false;
    const manager = this.manager;
    const lapTime = Math.max(0, manager.time - manager._lapStartedAt);
    if (
      this._lapTimingReliable &&
      lapTime > 0 &&
      (!manager._bestLap || lapTime < manager._bestLap)
    ) {
      manager._bestLap = lapTime;
    }
    manager._lapStartedAt = manager.time;
    this._lapTimingReliable = true;
    if (manager.lap < this.room.laps) {
      manager.lap += 1;
      manager.nextIdx = 0;
      manager.lapToast?.();
      return false;
    }
    manager.nextIdx = 0;
    this.finish();
    return true;
  }

  finish() {
    if (this._finished || this.manager.phase !== "racing") return false;
    this._finished = true;
    this._updateStandings();
    const manager = this.manager;
    const best = Math.max(0, manager._bestLap || 0);
    const timeMs = Math.max(0, Math.round(manager.time * 1000));
    const position = Math.max(1, Math.min(4, Math.round(manager.position)));
    const result = {
      timeMs,
      position,
      bestLapMs: Math.max(0, Math.round(best * 1000)),
    };
    this._knownResults.set(this.localId, result);
    this._pendingFinish = result;
    this._finishSent = this.transport.finish(result) === true;
    this._finishRetryAt = this.transport.serverNow() + 250;
    manager.phase = "finished";
    this.game.hud.setRaceVisible(false);
    this.game.hud.setLetterbox(false);
    this.game.hud.hideCountdown();
    manager._disposeCourse?.();
    this._clearGhosts();
    this.game.audio.finish();
    this.game.hud.showResults({
      position,
      name: manager.race.name,
      time: manager.time,
      payout: 0,
      lap: this.room.laps,
      laps: this.room.laps,
      best,
      unlockName: null,
      isRecord: false,
      canRetry: false,
      kicker: "ONLINE RACE COMPLETE · AWAITING FIELD",
    });
    this.game.state = "results";
    return true;
  }

  applyResults(rows) {
    for (const row of rows) {
      if (row.result) this._acceptResult(row.id, row.result);
    }
  }

  applyOfficialResults(rows) {
    for (const row of rows) {
      if (row.result) this._acceptResult(row.id, row.result);
    }
  }

  officialResults() {
    return [...this._knownResults]
      .map(([id, result]) => ({ id, result }))
      .sort(
        (a, b) =>
          a.result.position - b.result.position ||
          a.result.timeMs - b.result.timeMs,
      );
  }

  _clearGhosts() {
    for (const remote of this.manager.remotes) remote.vehicle.dispose();
    this.manager.remotes.length = 0;
  }

  dispose({ endSession = false } = {}) {
    this._clearGhosts();
    this.manager._disposeCourse?.();
    if (this.manager.onlineSession === this) this.manager.onlineSession = null;
    this.manager.onlineStartAt = null;
    this.manager.phase = "idle";
    this.manager.race = null;
    if (endSession) this.manager.online = false;
    this.game.hud.hideCountdown();
    this.game.hud.setRaceVisible(false);
    this.game.hud.setLetterbox(false);
    this.transport = null;
    this.room = null;
    this._pendingFinish = null;
    this._finishSent = false;
    this._finishRetryAt = 0;
  }
}
