// Module responsibility: APEX Tower entry and return-pose state.
function validPose(pose) {
  return (
    pose &&
    Number.isFinite(pose.x) &&
    Number.isFinite(pose.z) &&
    Number.isFinite(pose.yaw)
  );
}

export function beginTowerEntry(game, returnPose) {
  if (!game || !validPose(returnPose)) return false;
  game._towerReturnPose = {
    x: returnPose.x,
    z: returnPose.z,
    yaw: returnPose.yaw,
  };
  if (game.save) game.save.position = { ...game._towerReturnPose };
  game._towerEntryRearm = false;
  return true;
}

export function lockTowerEntry(game) {
  if (!game?._towerReturnPose) return false;
  game.world?.setTowerEntryOpen(false);
  return true;
}

export function cancelTowerEntry(game) {
  const pose = game?._towerReturnPose;
  if (!pose) return false;
  game.stopOnlineSession();
  game.world?.setTowerEntryOpen(true, true);
  game.player?.setPose(pose.x, pose.z, pose.yaw);
  game.camera?.snap(game.player);
  game._towerReturnPose = null;
  game._towerEntryRearm = true;
  return true;
}

export function careerPositionIsCurrent(game) {
  return !game?._towerReturnPose && !game?.raceManager?.online;
}

export function saveCareerPosition(game) {
  if (!game?.player) return false;
  const positionIsCurrent = careerPositionIsCurrent(game);
  if (positionIsCurrent) {
    game.save.position = {
      x: game.player.pos.x,
      z: game.player.pos.z,
      yaw: game.player.yaw,
    };
  }
  game.syncPlayerFuel();
  game.syncPlayerDamage();
  return positionIsCurrent;
}
