// Module responsibility: online free-roam session coordination.
import { CAR_BY_ID, purchasedCosmetics } from "../data.js";
import { getTowerSpawn } from "../world/apex-tower.js";
import { applyRemotePose, separateOnlineVehicles } from "./online-collision.js";

const round = (value) => Math.round(value * 100) / 100;
const finite = (value, min, max) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= min &&
  value <= max;

function validRoamPose(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    Number.isSafeInteger(value.at) &&
    value.at >= 0 &&
    finite(value.x, -2000, 2000) &&
    finite(value.y, -100, 500) &&
    finite(value.z, -2000, 2000) &&
    finite(value.yaw, -1e6, 1e6) &&
    finite(value.speed, 0, 200)
  );
}

// The session flag stays set between races; only an active race freezes time.
export function onlinePauseBlocked(manager) {
  return !!manager?.online && manager.phase !== "idle";
}

export class OnlineRoam {
  constructor(manager) {
    this.manager = manager;
    this.game = manager.game;
    this.transport = null;
    this.room = null;
    this.localId = null;
    this._active = false;
    this._equipped = false;
    this._disposed = false;
    this._sendElapsed = 0;
  }

  ensureCar(carId) {
    if (this._disposed || this._equipped) return !this._disposed;
    if (!this.game.equipOnlineCar(carId)) return false;
    this._equipped = true;
    return true;
  }

  start(room, transport, { resume = false } = {}) {
    if (this._disposed || !room || !transport || room.status !== "roam")
      return false;
    const localId = transport.playerId || this.game.driver?.id || room.hostId;
    const local = room.players.find((player) => player.id === localId);
    if (!local) return false;
    if (!this.ensureCar(local.carId)) return false;
    this.transport = transport;
    this.room = room;
    this.localId = localId;
    this._active = true;
    this._sendElapsed = 0;
    this.manager.online = true;
    this.manager.onlineRoam = this;
    this.manager.phase = "idle";
    this.manager.rivals = [];
    this._clearGhosts();
    this._placeLocal(
      resume && validRoamPose(local.roamPose)
        ? local.roamPose
        : getTowerSpawn(local.number),
    );
    this._buildGhosts();
    this.game.state = "play";
    this.game.hud.show?.();
    this.game.hud.hidePrompt();
    this.game.hud.setRaceVisible(false);
    this.game.hud.setLetterbox(false);
    this.game.hud.setObjective("APEX TOWER · SHARED FREE ROAM");
    return true;
  }

  _placeLocal(pose) {
    const player = this.game.player;
    const y = this.game.world?.groundHeightAt?.(pose.x, pose.z, 0) || 0;
    player.setPose(pose.x, pose.z, pose.yaw);
    player.y = y;
    player._groundY = y;
    player.vLong = 0;
    player.vLat = 0;
    player.yawRate = 0;
    player._syncTransform?.();
    this.game.camera.snap(player);
  }

  _buildGhosts() {
    const present = new Set(this.manager.remotes.map((remote) => remote.id));
    for (const player of this.room.players) {
      if (player.id !== this.localId && !present.has(player.id))
        this._buildGhost(player);
    }
  }

  _buildGhost(player) {
    const pose = validRoamPose(player.roamPose)
      ? player.roamPose
      : getTowerSpawn(player.number);
    const def = CAR_BY_ID[player.carId] || CAR_BY_ID.sp320;
    const owned = this.game.save?.owned?.[player.carId] || {};
    const vehicle = new this.game.VehicleClass(
      this.game.scene,
      def,
      owned.upgrades || {},
      purchasedCosmetics(this.game.save, player.carId),
      { simple: true, driverName: player.username, x: pose.x, z: pose.z, yaw: pose.yaw },
    );
    vehicle.y = this.game.world?.groundHeightAt?.(pose.x, pose.z, 0) || 0;
    vehicle._groundY = vehicle.y;
    vehicle._syncTransform?.();
    this.manager.remotes.push({
      id: player.id,
      username: player.username,
      vehicle,
      result: null,
    });
  }

  syncRoom(room) {
    if (this._disposed || !this._active || !room || room.status !== "roam")
      return false;
    this.room = room;
    const present = new Set(room.players.map((player) => player.id));
    for (let index = this.manager.remotes.length - 1; index >= 0; index--) {
      if (present.has(this.manager.remotes[index].id)) continue;
      this.manager.remotes[index].vehicle.dispose();
      this.manager.remotes.splice(index, 1);
    }
    this._buildGhosts();
    return true;
  }

  update(dt) {
    if (!this._active || !this.transport || this.manager.phase !== "idle")
      return;
    const now = this.transport.serverNow();
    for (const remote of this.manager.remotes) {
      const pose = this.transport.sample(remote.id, now);
      if (!pose) continue;
      applyRemotePose(remote, pose, dt);
    }
    separateOnlineVehicles(this.manager, dt);
    this._sendElapsed += dt;
    if (this._sendElapsed < 0.1) return;
    this._sendElapsed -= 0.1;
    const player = this.game.player;
    this.transport.sendState({
      x: round(player.pos.x),
      y: round(player.y ?? player.pos.y ?? 0),
      z: round(player.pos.z),
      yaw: round(player.yaw),
      speed: round(Math.hypot(player.vLong, player.vLat || 0) * 3.6),
    });
  }

  suspend() {
    this._active = false;
    this._clearGhosts();
  }

  _clearGhosts() {
    for (const remote of this.manager.remotes) remote.vehicle.dispose();
    this.manager.remotes.length = 0;
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._active = false;
    this._clearGhosts();
    if (this.manager.onlineRoam === this) this.manager.onlineRoam = null;
    this.manager.online = false;
    if (this._equipped) this.game.restoreOnlinePlayer();
    this._equipped = false;
    this.transport = null;
    this.room = null;
  }
}
