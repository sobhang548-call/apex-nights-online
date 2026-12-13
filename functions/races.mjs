// Authoritative server-side race metadata. Keep this portable and limited to
// fields the Worker may trust; tests enforce parity with the game catalogue.
export const RACES = Object.freeze([
  Object.freeze({ id: 'dockside', name: 'DOCKSIDE SPRINT', laps: 1, gateCount: 6, requires: null }),
  Object.freeze({ id: 'sunset', name: 'SUNSET STRIP', laps: 1, gateCount: 5, requires: 'dockside' }),
  Object.freeze({ id: 'downtown', name: 'DOWNTOWN DASH', laps: 2, gateCount: 4, requires: 'dockside' }),
  Object.freeze({ id: 'neon', name: 'NEON MILE', laps: 1, gateCount: 5, requires: 'downtown' }),
  Object.freeze({ id: 'harbor', name: 'HARBOR GP', laps: 2, gateCount: 4, requires: 'neon' }),
  Object.freeze({ id: 'industrial', name: 'INDUSTRIAL LOOP', laps: 2, gateCount: 4, requires: 'neon' }),
  Object.freeze({ id: 'coast', name: 'COAST RUN', laps: 1, gateCount: 5, requires: 'industrial' }),
  Object.freeze({ id: 'zenith', name: 'ZENITH RUN', laps: 1, gateCount: 4, requires: 'coast' }),
  Object.freeze({ id: 'midtown', name: 'MIDTOWN MAYHEM', laps: 3, gateCount: 4, requires: 'coast' }),
  Object.freeze({ id: 'ring', name: 'RING OF FIRE', laps: 1, gateCount: 5, requires: 'midtown' }),
  Object.freeze({ id: 'king', name: 'KING OF THE CITY', laps: 2, gateCount: 7, requires: 'ring' }),
  Object.freeze({ id: 'legend', name: 'CITY LEGEND', laps: 2, gateCount: 4, requires: 'king' }),
]);

export const RACE_IDS = Object.freeze(RACES.map((race) => race.id));
const RACE_ID_SET = new Set(RACE_IDS);
export const RACE_BY_ID = Object.freeze(Object.assign(
  Object.create(null),
  Object.fromEntries(RACES.map((race) => [race.id, race])),
));

export function isRaceId(value) {
  return RACE_ID_SET.has(value);
}

export function getRace(value) {
  return isRaceId(value) ? RACE_BY_ID[value] : null;
}
