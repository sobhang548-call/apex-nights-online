# Railway migration notes

## Approved deployment

APEX NIGHTS now uses Railway as the primary and only active hosting platform. GitHub `main` is connected to Railway, which runs the Node HTTP/WebSocket server with `npm start` and serves the built static game from `dist/`.

Public URL: https://apex-nights-online-production.up.railway.app/

The migration removed the former Worker/D1/Wrangler and Render deployment artifacts. Account, save, metrics, leaderboard, and multiplayer routes are implemented by `server/index.mjs` and `server/persistence.mjs`. Railway's filesystem is used for the current lightweight persistence implementation; back up or move this data before scaling to multiple instances.

## Authentication

Cloudflare Turnstile was replaced with optional hCaptcha. The public page contains an hCaptcha slot whose site key is injected at runtime from `HCAPTCHA_SITE_KEY`. If `HCAPTCHA_SECRET` is not configured, the game remains usable without a challenge; when it is configured, registration, login, and owner-claim requests require server verification through hCaptcha.

Cloudflare Web Analytics was removed. The current browser error reporting and game APIs are same-origin Railway routes.

## Temporary voice exception

The vendored RealtimeKit browser package remains in `vendor/realtimekit/` temporarily because it supplies the game's voice functionality. Its package metadata may contain the upstream vendor name; this is not an active hosting or analytics dependency. It can be replaced in a later voice migration.
