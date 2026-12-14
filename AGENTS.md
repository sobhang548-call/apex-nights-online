# APEX NIGHTS publication

The user expects requested game changes made in this workspace to reach the public Railway deployment in the same session. GitHub `main` is the source connected to Railway; there is no separate Worker or Render publication step.

## Source and output

- Authoritative static source: `index.html`, `admin.html`, `styles.css`, `src/`, and `vendor/`.
- Publication output: `dist/`. Publish the playable game at `/` and keep the owner dashboard at `/admin.html`.
- Runtime server: `server/index.mjs`, launched by Railway with `npm start`.
- Never publish archives, screenshots, logs, `.tools/`, `.work/`, `.publish/`, `release/`, office files, or other workspace-only artifacts.
- The legacy `.APEX NIGHTS.qoder.site` descriptor is not deployment input and must never be hand-edited.

## Required verification and publication

After requested website/game changes, run these checks before publishing:

```bash
npm test
node --check server/index.mjs
node --check src/auth-open.js
npm run build
npm run build:check
```

Commit and push validated changes to `origin main`, then verify `https://apex-nights-online-production.up.railway.app/`, `/admin.html`, `/api/health`, `/api/status`, and affected APIs. Railway injects `HCAPTCHA_SITE_KEY` into public HTML; `HCAPTCHA_SECRET` enables server verification. RealtimeKit remains vendored temporarily for voice.

## Account progress contract

- `player_saves` stores one career payload per authenticated player. Identity comes only from the validated server session.
- `GET /api/save` reads it; `POST /api/save` creates or revision-checks a write. A stale revision returns `save_conflict` with the current row.
- Device graphics, audio, and control settings stay in local storage and must never be sent as career progress.
- Local saves are account-scoped. The unowned legacy key may be claimed once, then must never be imported by another account.
- Progress sync is local-first and debounced. Select the newest valid `updatedAt` save; preserve local settings; retry offline writes; reconcile revision conflicts without erasing newer progress.
- Account deletion must remove the player's save row together with related account data.
