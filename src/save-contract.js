// Module responsibility: save-shape defaults, migration, and validation.
const finiteTimestamp = (value) =>
  Number.isFinite(value) && value >= 0 ? value : null;

export function saveTimestamp(save, now = Date.now()) {
  return (
    finiteTimestamp(save?.updatedAt) ??
    finiteTimestamp(save?.createdAt) ??
    finiteTimestamp(now) ??
    0
  );
}

export function careerPayload(save) {
  const { settings, revision, ...career } = save;
  return career;
}

export function careerProgress(save) {
  const { updatedAt, timeOfDay, position, nav, visitedGarage, ...progress } =
    careerPayload(save);
  progress.owned = Object.fromEntries(
    Object.entries(progress.owned).map(([id, state]) => {
      const { fuel, damage, ...car } = state;
      return [id, car];
    }),
  );
  return progress;
}

export function sameCareerProgress(left, right) {
  if (!left || !right) return left === right;
  return (
    JSON.stringify(careerProgress(left)) ===
    JSON.stringify(careerProgress(right))
  );
}

const maxScores = (left = {}, right = {}) =>
  Object.fromEntries(
    [...new Set([...Object.keys(left), ...Object.keys(right)])].map((key) => [
      key,
      Math.max(left[key] || 0, right[key] || 0),
    ]),
  );

const mergeCar = (cloud, local, base, additive) => ({
  ...cloud,
  upgrades: Object.fromEntries(
    Object.entries({ ...cloud.upgrades, ...local.upgrades }).map(
      ([key, value]) => [
        key,
        additive
          ? Math.max(
              0,
              (cloud.upgrades?.[key] || 0) +
                (value - (base.upgrades?.[key] || 0)),
            )
          : Math.max(cloud.upgrades?.[key] || 0, value),
      ],
    ),
  ),
  cosmetics: Object.fromEntries(
    Object.entries({ ...cloud.cosmetics, ...local.cosmetics }).map(
      ([key, value]) => [
        key,
        additive && local.cosmetics?.[key] === base.cosmetics?.[key]
          ? (cloud.cosmetics?.[key] ?? value)
          : value,
      ],
    ),
  ),
  invested: additive
    ? Math.max(
        0,
        (cloud.invested || 0) + ((local.invested || 0) - (base.invested || 0)),
      )
    : Math.max(cloud.invested || 0, local.invested || 0),
  paints: [...new Set([...(cloud.paints || []), ...(local.paints || [])])],
  rims: [...new Set([...(cloud.rims || []), ...(local.rims || [])])],
  spoilers: [
    ...new Set([...(cloud.spoilers || []), ...(local.spoilers || [])]),
  ],
  neons: [...new Set([...(cloud.neons || []), ...(local.neons || [])])],
});

export function mergeStarterProgress(base, local, cloud) {
  const starter = careerProgress(base);
  const progress = careerProgress(local);
  const result = careerPayload(cloud);
  result.money = Math.max(0, result.money + (progress.money - starter.money));
  result.wins += Math.max(0, progress.wins - starter.wins);
  result.races += Math.max(0, progress.races - starter.races);
  result.completed = [...new Set([...result.completed, ...progress.completed])];
  result.best = maxScores(result.best, progress.best);
  result.trapBest = maxScores(result.trapBest, progress.trapBest);
  result.driftBest = maxScores(result.driftBest, progress.driftBest);
  result.speedRecord = Math.max(result.speedRecord, progress.speedRecord);
  result.parkourBest = Math.max(result.parkourBest, progress.parkourBest);
  result.jumpBest = Math.max(result.jumpBest, progress.jumpBest);
  result.owned = { ...result.owned };
  for (const [id, car] of Object.entries(progress.owned)) {
    const original = starter.owned[id];
    result.owned[id] =
      original && result.owned[id]
        ? mergeCar(result.owned[id], car, original, true)
        : mergeCar(result.owned[id] || {}, car, {}, false);
  }
  if (progress.active !== starter.active && result.owned[progress.active])
    result.active = progress.active;
  result.createdAt = cloud.createdAt;
  result.updatedAt = Math.max(local.updatedAt, result.updatedAt + 1);
  return result;
}

export function withLocalRuntime(career, local) {
  const result = careerPayload(career);
  for (const key of ["timeOfDay", "position", "nav", "visitedGarage"]) {
    if (local && Object.prototype.hasOwnProperty.call(local, key))
      result[key] = local[key];
  }
  result.owned = Object.fromEntries(
    Object.entries(result.owned).map(([id, car]) => {
      const next = { ...car };
      if (
        local?.owned?.[id] &&
        Object.prototype.hasOwnProperty.call(local.owned[id], "fuel")
      )
        next.fuel = local.owned[id].fuel;
      if (
        local?.owned?.[id] &&
        Object.prototype.hasOwnProperty.call(local.owned[id], "damage")
      )
        next.damage = local.owned[id].damage;
      return [id, next];
    }),
  );
  return result;
}

export function chooseNewestSave(
  local,
  cloud,
  settings = local?.settings,
  now = Date.now(),
) {
  if (!local)
    return cloud
      ? { ...careerPayload(cloud), settings: settings || cloud.settings }
      : null;
  if (!cloud)
    return { ...careerPayload(local), settings: settings || local.settings };
  const winner =
    saveTimestamp(cloud, now) >= saveTimestamp(local, now) ? cloud : local;
  return { ...careerPayload(winner), settings: settings || winner.settings };
}

export function nextSaveTimestamp(save, now = Date.now()) {
  const stamp = Math.max(Math.trunc(now), saveTimestamp(save, now) + 1);
  save.updatedAt = stamp;
  return stamp;
}
