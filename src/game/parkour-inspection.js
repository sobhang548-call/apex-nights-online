// Renderer-free inspection-bay state. The game supplies the bay bounds and the
// completion callback; this module keeps timing/reset behavior testable.
export const PARKOUR_INSPECTION_SECONDS = 1.5;
export const PARKOUR_INSPECTION_MAX_SPEED_KMH = 7;

export function createParkourInspectionState() {
  return { courseId: null, held: 0, phase: "idle" };
}

export function updateParkourInspection(
  state,
  bay,
  position,
  speedKmh,
  dt,
  requiredSeconds = PARKOUR_INSPECTION_SECONDS,
) {
  if (!state || !bay || !position || !Number.isFinite(dt) || dt < 0)
    return { state, status: "idle", completed: false };
  const inside =
    position.x >= bay.minX &&
    position.x <= bay.maxX &&
    position.z >= bay.minZ &&
    position.z <= bay.maxZ;
  const stopped = Math.abs(speedKmh || 0) <= PARKOUR_INSPECTION_MAX_SPEED_KMH;

  if (state.courseId !== bay.courseId) {
    state.courseId = bay.courseId;
    state.held = 0;
    state.phase = "idle";
  }
  if (!inside) {
    state.held = 0;
    state.phase = "idle";
    return { state, status: "idle", completed: false };
  }
  if (state.phase === "complete")
    return { state, status: "complete", completed: false };
  if (!stopped) {
    state.held = Math.max(0, state.held - dt * 2);
    state.phase = "waiting";
    return { state, status: "waiting", completed: false };
  }

  state.held = Math.min(requiredSeconds, state.held + dt);
  if (state.held >= requiredSeconds) {
    state.phase = "complete";
    return { state, status: "complete", completed: true };
  }
  state.phase = "checking";
  return {
    state,
    status: "checking",
    completed: false,
    progress: state.held / requiredSeconds,
  };
}
