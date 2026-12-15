# APEX NIGHTS code guide

This guide describes the boundaries between the main parts of the game. The cleanup pass is intentionally behavior-preserving: gameplay rules, HTTP endpoints, WebSocket packets, save keys, and generated publication output remain compatible.

## Browser startup

`index.html` provides the game shell and UI containers. `src/main.js` is the browser bootstrap. It waits for the authenticated portal session, prepares the account-scoped save, restores cloud progress, creates the Three.js renderer and world, creates the focused systems, and finally starts the animation loop and DOM event handlers.

The normal construction order is:

1. Authentication and save restoration.
2. Renderer, camera, sky, weather, and generated `World`.
3. Vehicle, `PhysicsWorld`, `Traffic`, HUD, map, navigation, and input.
4. `Game`, which coordinates the systems and owns mode transitions.
5. Optional garage, dealer, local multiplayer, online lobby, and leaderboard integrations.
6. Shader warm-up, loading-screen completion, and the frame loop.

## Game coordinator versus focused systems

`src/game/game.js` is the coordinator. It decides whether the session is in menu, free roam, race, parkour, split screen, lobby, pause, or results mode, and calls the appropriate systems in a stable order each update.

The coordinator should not become the place for every implementation detail. The focused boundaries are:

- `src/game/race.js`: course construction, checkpoints, laps, rivals, split races, and online race integration.
- `src/game/traffic.js`: ambient vehicle pooling, routing, rendering helpers, and traffic collision support.
- `src/physics.js`: nearby movable street props on a fixed simulation step.
- `src/world/city.js`: generated city geometry, roads, landmarks, tower interiors, ambience, and world collision queries.
- `src/car/vehicle.js`: player and rival vehicle dynamics, damage, fuel, and vehicle presentation.
- `src/ui/hud.js`: DOM/SVG/canvas presentation only. It receives state and renders it; it does not own gameplay rules.
- `src/online.js`: room transport, packet validation, sequencing, reconnection, and remote-state buffering.

## Saves and cloud progress

`src/storage.js` is the local-first save boundary. It creates new career data, normalizes older saves, keeps saves scoped to the authenticated player, and writes to `localStorage`. Existing save keys and fields must remain compatible so player progress is not lost.

`src/cloud-save.js` synchronizes the local save with the server through the authenticated portal request helper. Local storage remains the immediate gameplay source of truth; cloud restoration and flushes are coordinated around session start/end and save writes. Do not replace the local save with an unrelated schema without a migration.

`src/save-contract.js` contains timestamp/version contract helpers used by save synchronization. Changes to those fields affect conflict resolution and should be covered by storage and cloud-save tests.

## HTTP, WebSocket, server, and persistence

Browser API requests pass through `src/portal-api.js` and the authenticated session layer. Online rooms use `src/online.js` over HTTP plus WebSocket. The transport validates packet shape and sequence before exposing messages to the game.

`server/index.mjs` owns the HTTP server, static-file delivery, authentication/session routes, room WebSocket protocol, leaderboard endpoints, owner dashboard APIs, metrics, and scheduled jobs. `server/persistence.mjs` owns SQLite schema creation, migrations, account data, activity metrics, saves, leaderboard records, and persistence queries. Keep request validation and response compatibility in `index.mjs`; keep durable data rules and SQL in `persistence.mjs`.

The owner dashboard uses the same server APIs but is a separate browser entry point in `admin.html` and `src/admin.js`. It must never expose another player's private data to normal players; owner-only routes enforce that boundary server-side.

## Build and publication

Source files are developed under `src/`, `server/`, `scripts/`, and `tests/`. `scripts/build.mjs` creates the publication-ready `dist/` tree and synchronizes the files served publicly. `dist/` is generated output, not the primary place for manual edits. After source or HTML changes, run the build before checking the generated publication diff.

Third-party and minified libraries are deliberately excluded from formatting and cleanup. In particular, do not reformat `vendor/**`, `dist/vendor/**`, or the Three.js minified files.

## Verification commands

From the repository root:

```bash
node --check server/index.mjs
node --check src/main.js
node --check src/game/game.js
node --check src/game/race.js
node --check src/physics.js
npm test
npm run build
npm run build:check
git diff --check
```

`npm test` runs the regression suite in `tests/`. A successful build should be followed by `npm run build:check`, which verifies generated publication output. For a release, inspect `git diff --stat`, review the changed-file list, commit source plus generated output together, push `main`, and check the live `/api/health`, `/`, and `/admin.html` routes.
