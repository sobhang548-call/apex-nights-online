// Module responsibility: online vehicle collision resolution helpers.
const wrapAngle = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const MAX_OFFSET = 12;
const CONTACT_HOLD = 0.18;

function stateFor(remote) {
  if (!remote._online) {
    remote._online = {
      base: null,
      baseVx: 0,
      baseVz: 0,
      x: 0,
      z: 0,
      yaw: 0,
      vx: 0,
      vz: 0,
      spin: 0,
      contact: 0,
    };
  }
  return remote._online;
}

function resetCorrection(state) {
  state.baseVx = 0;
  state.baseVz = 0;
  state.x = 0;
  state.z = 0;
  state.yaw = 0;
  state.vx = 0;
  state.vz = 0;
  state.spin = 0;
  state.contact = 0;
}

function baseVelocity(pose, previous, step) {
  const speed = Math.max(0, pose.speed) / 3.6;
  if (previous && step > 0) {
    const dx = pose.x - previous.x;
    const dz = pose.z - previous.z;
    const distance = Math.hypot(dx, dz);
    if (distance > 1e-4)
      return { x: (dx / distance) * speed, z: (dz / distance) * speed };
  }
  return { x: Math.sin(pose.yaw) * speed, z: Math.cos(pose.yaw) * speed };
}

function worldVelocity(vehicle) {
  const s = Math.sin(vehicle.yaw);
  const c = Math.cos(vehicle.yaw);
  return {
    x: s * vehicle.vLong + c * (vehicle.vLat || 0),
    z: c * vehicle.vLong - s * (vehicle.vLat || 0),
  };
}

function boundedOffset(x, z) {
  const length = Math.hypot(x, z);
  if (length <= MAX_OFFSET) return { x, z };
  const scale = MAX_OFFSET / length;
  return { x: x * scale, z: z * scale };
}

// Network samples describe the remote car's observed path, not its locally
// resolved body. Keep collision correction beside that path so the next
// interpolated sample cannot teleport the car back through an impact.
export function applyRemotePose(remote, pose, dt) {
  if (!remote?.vehicle || !pose) return;
  const vehicle = remote.vehicle;
  const state = stateFor(remote);
  const step = Number.isFinite(dt) ? Math.max(0, Math.min(dt, 0.1)) : 0;
  const previous = state.base;
  const travelAllowance = 6 + (pose.speed / 3.6) * Math.max(step, 0.16) * 2;
  const jumped =
    !previous ||
    Math.hypot(pose.x - previous.x, pose.z - previous.z) > travelAllowance;
  if (jumped) {
    // A sparse buffer or reconnect may legitimately skip a long section of the
    // remote path. Do not sweep or retain correction across that discontinuity.
    resetCorrection(state);
  } else {
    state.contact = Math.max(0, state.contact - step);
    const velocityDamp = Math.exp(-5 * step);
    state.vx *= velocityDamp;
    state.vz *= velocityDamp;
    state.spin *= Math.exp(-5 * step);
    state.yaw += state.spin * step;
    if (state.contact <= 0) {
      const positionDamp = Math.exp(-3 * step);
      state.x *= positionDamp;
      state.z *= positionDamp;
      state.yaw *= Math.exp(-4 * step);
    }
  }
  state.base = {
    x: pose.x,
    y: pose.y,
    z: pose.z,
    yaw: pose.yaw,
    speed: pose.speed,
  };

  if (vehicle.pos?.set)
    vehicle.pos.set(pose.x + state.x, pose.y, pose.z + state.z);
  else vehicle.pos = { x: pose.x + state.x, y: pose.y, z: pose.z + state.z };
  vehicle.y = pose.y;
  vehicle.yaw = pose.yaw + state.yaw;

  // Preserve the observed world velocity plus the locally resolved recoil. The
  // body-frame write lets RaceManager use the same contact impulse as offline.
  // Sampled displacement preserves reverse and lateral motion that unsigned speed cannot.
  const base = baseVelocity(pose, jumped ? null : previous, step);
  state.baseVx = base.x;
  state.baseVz = base.z;
  const vx = base.x + state.vx;
  const vz = base.z + state.vz;
  const s = Math.sin(vehicle.yaw);
  const c = Math.cos(vehicle.yaw);
  vehicle.vLong = vx * s + vz * c;
  vehicle.vLat = vx * c - vz * s;
  vehicle.yawRate = state.spin;
  vehicle._syncTransform?.();
}

// Online ghosts are deliberately kept out of the career rival/traffic field.
// Resolve only the local car and remote cars, reusing RaceManager's swept OBB
// contact, world-aware separation and mass/inertia impulse implementation.
export function separateOnlineVehicles(manager, dt) {
  const remotes = manager?.remotes;
  const player = manager?.game?.player;
  if (!player?.pos || !Array.isArray(remotes) || !remotes.length) return;
  if (
    typeof manager._sweptContact !== "function" ||
    typeof manager._resolveContact !== "function" ||
    typeof manager._moveContactBody !== "function" ||
    typeof manager._contactHit !== "function" ||
    typeof manager._rememberContactPose !== "function"
  )
    return;

  const step = Number.isFinite(dt) ? Math.max(0, Math.min(dt, 0.1)) : 1 / 60;
  manager._raceHitCooldown = Math.max(
    0,
    (manager._raceHitCooldown || 0) - step,
  );
  const bodies = [player];
  for (const remote of remotes) {
    if (
      remote.vehicle?.pos &&
      Number.isFinite(remote.vehicle.halfLength) &&
      Number.isFinite(remote.vehicle.halfWidth)
    )
      bodies.push(remote.vehicle);
  }
  if (bodies.length < 2) return;

  const pairs = [];
  for (let i = 0; i < bodies.length - 1; i++) {
    const a = bodies[i];
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j];
      const dx = b.pos.x - a.pos.x;
      const dz = b.pos.z - a.pos.z;
      const reach =
        2 * (a.halfLength + b.halfLength + a.halfWidth + b.halfWidth) + 12;
      if (dx * dx + dz * dz > reach * reach) continue;
      const sweep = manager._sweptContact(a, b, step);
      pairs.push({ a, b, sweep, resolved: false });
    }
  }
  pairs.sort((a, b) => (a.sweep?.t ?? 2) - (b.sweep?.t ?? 2));

  const touched = new Set();
  for (const pair of pairs) {
    const { a, b } = pair;
    // An earlier contact may already have shortened either trajectory.
    const sweep = manager._sweptContact(a, b, step);
    if (!sweep) continue;
    manager._moveContactBody(a, sweep.ap.x - a.pos.x, sweep.ap.z - a.pos.z);
    a.yaw = sweep.ap.yaw;
    manager._moveContactBody(b, sweep.bp.x - b.pos.x, sweep.bp.z - b.pos.z);
    b.yaw = sweep.bp.yaw;
    manager._resolveContact(a, b, sweep.hit, true);
    pair.resolved = true;
    touched.add(a);
    touched.add(b);
  }

  // Packs and wall sandwiches need a few positional passes, but the bound is
  // fixed so a bad sample cannot turn into an unbounded relaxation loop.
  for (let pass = 0; pass < 10; pass++) {
    let contacts = 0;
    for (const pair of pairs) {
      const { a, b } = pair;
      if (
        Math.abs(a.pos.x - b.pos.x) + Math.abs(a.pos.z - b.pos.z) >
        2 * (a.halfLength + b.halfLength + a.halfWidth + b.halfWidth)
      )
        continue;
      const hit = manager._contactHit(a, b);
      if (!hit) continue;
      manager._resolveContact(a, b, hit, !pair.resolved);
      pair.resolved = true;
      touched.add(a);
      touched.add(b);
      contacts++;
    }
    if (!contacts) break;
  }

  for (const remote of remotes) {
    const vehicle = remote.vehicle;
    if (!touched.has(vehicle)) continue;
    const state = stateFor(remote);
    if (!state.base) continue;
    const offset = boundedOffset(
      vehicle.pos.x - state.base.x,
      vehicle.pos.z - state.base.z,
    );
    state.x = offset.x;
    state.z = offset.z;
    state.yaw = wrapAngle(vehicle.yaw - state.base.yaw);
    const velocity = worldVelocity(vehicle);
    state.vx = velocity.x - state.baseVx;
    state.vz = velocity.z - state.baseVz;
    state.spin = vehicle.yawRate || 0;
    state.contact = CONTACT_HOLD;
  }

  for (const vehicle of bodies) {
    if (touched.has(vehicle)) vehicle._syncTransform?.();
    manager._rememberContactPose(vehicle);
  }
}
