# APEX NIGHTS publication

The user expects requested game changes made in this workspace to reach the public Cloudflare Worker in the same Qoder session. Cloudflare-managed publication is the agreed workflow; there is no local watcher or Git CI publisher.

## Source and output

- Authoritative static source: `index.html`, `admin.html`, `styles.css`, `src/`, and `vendor/`.
- Publication output: `dist/`. Publish the playable game at `/` and keep the owner dashboard at `/admin.html`.
- Worker source: `worker/`; shared portable server modules: `functions/`; reviewed schema changes: `migrations/`.
- Never publish archives, screenshots, logs, `.tools/`, `.work/`, `.publish/`, `release/`, office files, or other workspace-only artifacts.
- The legacy `.APEX NIGHTS.qoder.site` descriptor is not deployment input and must never be hand-edited.

## Required verification and publication

After requested website/game changes, run all applicable checks before publishing:

```bash
node --test tests/*.test.js
node node_modules/vitest/vitest.mjs run worker-tests
node scripts/build.mjs
node scripts/build.mjs --check
```

Also run `node --check` on changed browser and Function JavaScript. Use any compatible Node.js installation; if `node` is absent from PATH, locate an existing runtime rather than assuming this machine's paths. This workspace currently has one at `C:\Users\VICTUS\AppData\Local\Apex Nights\runtime\node.exe`.

Use Wrangler and the existing `wrangler.jsonc` to publish validated changes to `https://apex-nights-racing.apex-nights.workers.dev/`. For schema changes, apply and verify the reviewed D1 migration first. Build the static output, deploy the Worker with its D1 and Durable Object bindings and static assets, then verify `/`, `/admin.html`, `/api/health`, `/api/status`, and affected browser behavior. Report the live URL. Do not stop at a local build when the user requested a public-site change. Do not commit or push unless the user explicitly asks.

## Account progress contract

- `player_saves` stores one career payload per authenticated player. Identity comes only from the validated server session.
- `GET /api/save` reads it; `POST /api/save` creates or revision-checks a write. A stale revision returns `save_conflict` with the current row.
- Device graphics, audio, and control settings stay in local storage and must never be sent as career progress.
- Local saves are account-scoped. The unowned legacy key may be claimed once, then must never be imported by another account.
- Progress sync is local-first and debounced. Select the newest valid `updatedAt` save; preserve local settings; retry offline writes; reconcile revision conflicts without erasing newer progress.
- `functions/saves.mjs` is the server allowlist and bound check. When adding a career field or car, update its validation and tests in the same change.
- Apply schema changes only through reviewed Cloudflare D1 migration tools. Never run raw DDL/DML from the Worker or expose database credentials to the browser.
- Account deletion must remove the player's save row together with related account data.
