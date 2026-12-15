// Shared, renderer-free geometry and state for the four APEX Tower doors.
// Keeping these definitions pure lets the world, menu trigger, and online lobby
// agree on openings and spawns without importing Three.js into the lobby layer.

export const APEX_TOWER = Object.freeze({
  x: 160,
  z: 0,
  width: 64,
  depth: 64,
  height: 14,
  wallThickness: 1,
  doorZ: 32,
  doorWidth: 10,
  doorHeight: 6,
  spawnZ: 42,
  entryLobbyDepth: 4,
  entryPoseZ: 24,
  panelDepth: 0.4,
  panelTravel: 5.6,
  openSeconds: 0.75,
  blockingThreshold: 0.55,
});

export const APEX_TOWER_DOORS = Object.freeze(
  [
    { number: 1, x: 136 },
    { number: 2, x: 152 },
    { number: 3, x: 168 },
    { number: 4, x: 184 },
  ].map((door) =>
    Object.freeze({
      ...door,
      z: APEX_TOWER.doorZ,
      width: APEX_TOWER.doorWidth,
      height: APEX_TOWER.doorHeight,
    }),
  ),
);

export const APEX_TOWER_DOOR_FRAME = Object.freeze({
  postWidth: 0.38,
  postOffset: 0.22,
  railWidth: 0.12,
  railOffset: 0.08,
});

// Door 1's opening and its bounded south-side approach. The crossing helper
// below checks the actual wall line, so simply driving past outside never fires.
export const TOWER_ENTRY = Object.freeze({
  minX: APEX_TOWER_DOORS[0].x - APEX_TOWER_DOORS[0].width / 2,
  maxX: APEX_TOWER_DOORS[0].x + APEX_TOWER_DOORS[0].width / 2,
  minZ: APEX_TOWER.doorZ,
  maxZ: APEX_TOWER.spawnZ,
});

const tag = "tower";
const wall = (minX, maxX, minZ, maxZ, y0 = 0, y1 = APEX_TOWER.height) => ({
  minX,
  maxX,
  minZ,
  maxZ,
  y0,
  y1,
  tag,
});

export const APEX_TOWER_FURNITURE = Object.freeze(
  [
    { kind: "console", minX: 132, maxX: 140, minZ: 13, maxZ: 17, y1: 2.4 },
    { kind: "desk", minX: 152, maxX: 168, minZ: 2, maxZ: 6, y1: 1.6 },
    { kind: "bench", minX: 143, maxX: 149, minZ: 10, maxZ: 12, y1: 1.1 },
    { kind: "bench", minX: 171, maxX: 177, minZ: 10, maxZ: 12, y1: 1.1 },
    { kind: "bench", minX: 143, maxX: 149, minZ: -6, maxZ: -4, y1: 1.1 },
    { kind: "bench", minX: 171, maxX: 177, minZ: -6, maxZ: -4, y1: 1.1 },
    { kind: "planter", minX: 130, maxX: 134, minZ: -28, maxZ: -24, y1: 3.2 },
    { kind: "planter", minX: 186, maxX: 190, minZ: -28, maxZ: -24, y1: 3.2 },
    { kind: "planter", minX: 186, maxX: 190, minZ: 24, maxZ: 28, y1: 3.2 },
  ].map(Object.freeze),
);

export function createTowerInteriorColliders() {
  return APEX_TOWER_FURNITURE.map((item) => ({
    minX: item.minX,
    maxX: item.maxX,
    minZ: item.minZ,
    maxZ: item.maxZ,
    y0: 0,
    y1: item.y1,
    tag: "tower-interior",
  }));
}

export function createTowerWallColliders() {
  const { wallThickness: t } = APEX_TOWER;
  const minX = APEX_TOWER.x - APEX_TOWER.width / 2;
  const maxX = APEX_TOWER.x + APEX_TOWER.width / 2;
  const minZ = APEX_TOWER.z - APEX_TOWER.depth / 2;
  const maxZ = APEX_TOWER.z + APEX_TOWER.depth / 2;
  const walls = [
    wall(minX, maxX, minZ, minZ + t),
    wall(minX, minX + t, minZ + t, maxZ),
    wall(maxX - t, maxX, minZ + t, maxZ),
  ];
  // Solid piers between the four ten-metre openings on the south face.
  let x = minX;
  for (const door of APEX_TOWER_DOORS) {
    const left = door.x - door.width / 2;
    if (left > x) walls.push(wall(x, left, maxZ - t, maxZ));
    x = door.x + door.width / 2;
  }
  if (x < maxX) walls.push(wall(x, maxX, maxZ - t, maxZ));
  // Headers keep the upper facade solid while leaving every ground-level
  // doorway traversable.
  for (const door of APEX_TOWER_DOORS) {
    walls.push(
      wall(
        door.x - door.width / 2,
        door.x + door.width / 2,
        door.z - t,
        door.z,
        door.height,
        APEX_TOWER.height,
      ),
    );
  }
  return walls;
}

function numberedDoor(number) {
  if (
    !Number.isInteger(number) ||
    number < 1 ||
    number > APEX_TOWER_DOORS.length
  ) {
    throw new RangeError(
      "Apex Tower door number must be an integer from 1 to 4",
    );
  }
  return APEX_TOWER_DOORS[number - 1];
}

export function createTowerDoorCollider(number) {
  const door = numberedDoor(number);
  const halfDepth = APEX_TOWER.panelDepth / 2 + 0.25;
  return {
    minX: door.x - door.width / 2,
    maxX: door.x + door.width / 2,
    minZ: door.z - halfDepth,
    maxZ: door.z + halfDepth,
    y0: 0,
    y1: door.height,
    tag: "tower-door",
    door: number,
  };
}

export function createTowerDoorController() {
  const doors = APEX_TOWER_DOORS.map((definition, index) => ({
    ...definition,
    open: index === 0,
    openAmt: index === 0 ? 1 : 0,
    blocking: index !== 0,
  }));
  return {
    doors,
    get entryOpen() {
      return doors[0].open;
    },
    setEntryOpen(open, immediate = false) {
      doors[0].open = !!open;
      if (immediate && doors[0].open) {
        doors[0].openAmt = 1;
        doors[0].blocking = false;
      }
    },
    update(dt) {
      const step = dt > 0 ? dt / APEX_TOWER.openSeconds : 0;
      let changed = false;
      for (let i = 0; i < doors.length; i++) {
        const door = doors[i];
        const target = door.open ? 1 : 0;
        if (door.openAmt !== target) {
          const next =
            target > door.openAmt
              ? Math.min(target, door.openAmt + step)
              : Math.max(target, door.openAmt - step);
          if (next !== door.openAmt) {
            door.openAmt = next;
            changed = true;
          }
        }
        const blocking = door.openAmt < APEX_TOWER.blockingThreshold;
        if (blocking !== door.blocking) {
          door.blocking = blocking;
          changed = true;
        }
      }
      return changed;
    },
  };
}

// The world owns the collision hash. This helper mirrors the airfield gate's
// transition rule: add/remove exactly once when blocking changes, never merely
// because the panel is still easing toward its target.
export function syncTowerDoorCollider(world, state, runtime) {
  if (state.blocking === runtime.colliderActive) return;
  runtime.colliderActive = state.blocking;
  if (state.blocking) world.addCollider(runtime.collider);
  else world.removeCollider(runtime.collider);
}

// OnlineLobby closes its visible panel while creating/joining a transport, so
// an inactive session means cancelled/finished; a hidden-but-active panel is
// still connecting and door 1 must stay shut behind the player.
export function shouldReopenTowerEntry(opened, lobby) {
  return opened && !lobby?._opened && !lobby?.active;
}

export function isTowerEntry(x, z) {
  return (
    x >= TOWER_ENTRY.minX &&
    x <= TOWER_ENTRY.maxX &&
    z >= TOWER_ENTRY.minZ &&
    z <= TOWER_ENTRY.maxZ
  );
}

export function shouldRearmTowerEntry(latched, x, z) {
  return latched && !isTowerEntry(x, z);
}

// Covers the full four-step catch-up distance at the fleet's current top speed,
// while still rejecting a respawn or teleport across the doorway.
const MAX_ENTRY_SEGMENT_LENGTH = 8;

export function crossedTowerEntry(x0, z0, x1, z1) {
  // Northbound wall crossing only, within the bounded approach. The endpoint may
  // be well inside the lobby at speed; segment length, not a z cutoff, rejects
  // teleport-like movement.
  if (
    Math.hypot(x1 - x0, z1 - z0) > MAX_ENTRY_SEGMENT_LENGTH ||
    z0 <= APEX_TOWER.doorZ ||
    z0 > TOWER_ENTRY.maxZ ||
    z1 > APEX_TOWER.doorZ
  ) {
    return false;
  }
  const t = (APEX_TOWER.doorZ - z0) / (z1 - z0);
  const x = x0 + (x1 - x0) * t;
  return x >= TOWER_ENTRY.minX && x <= TOWER_ENTRY.maxX;
}

export function getTowerSpawn(number) {
  const door = numberedDoor(number);
  return { x: door.x, z: APEX_TOWER.spawnZ, yaw: Math.PI };
}

// Seat the car far enough into the lobby that its rear probes clear the facade
// before door 1 starts closing. The fixed pose fits every current car body.
export function getTowerEntryPose() {
  return { x: APEX_TOWER_DOORS[0].x, z: APEX_TOWER.entryPoseZ, yaw: Math.PI };
}
