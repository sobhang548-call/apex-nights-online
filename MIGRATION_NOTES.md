# Cloudflare removal migration notes

## User request
Remove Cloudflare completely and move the game backend to another platform at no cost, with online multiplayer working.

## Verified hosting facts
- Render free web services support inbound WebSockets.
- Render free web services spin down after 15 minutes without inbound HTTP/WebSocket traffic and take about one minute to wake.
- Render free web services have ephemeral filesystems; local SQLite/files are lost on restart/redeploy/spin-down.
- Render free Postgres is free but expires after 30 days, so it is not suitable as permanent career storage without a paid upgrade.
- Render static sites are free.
- Netlify free hosting is suitable for static files, but it is not the existing authoritative WebSocket backend.

## Official sources
- https://render.com/docs/free
- https://render.com/docs/websocket
- https://www.netlify.com/pricing/

## Repository findings
- `worker/room.mjs` is the current authoritative Cloudflare Durable Object multiplayer implementation.
- `worker/rooms.mjs` proxies authenticated room HTTP/WebSocket routes through the Durable Object binding.
- `server.ps1` is only an old local relay with simplified `hello/start/state/leave` messages; it is not a production replacement for the current room protocol, auth, saves, or race validation.
- `src/online.js` and `src/online-lobby.js` use the current `/api/rooms` and `/api/rooms/:code/live` protocol.
- `src/portal-api.js` currently points at a Cloudflare workers.dev URL and uses same-origin credentials.

## Migration implication
A proper Cloudflare-free deployment needs a Node WebSocket/HTTP service (for example Render Free Web Service) that ports the current room protocol and persistence/auth behavior, plus a static host (Render Static Site or Netlify). Do not claim multiplayer is working by deploying `server.ps1` alone.

## Current implementation
`server/index.mjs` now provides a same-origin Node HTTP/WebSocket service. It serves `dist/`, removes Turnstile from the main game flow, implements no-Turnstile account sessions, save revision handling, room creation/joining, lobby readiness, free-roam transition, race start/state/finish/results, and health/status endpoints. Room and account data are currently in memory, so a free Render restart can lose active rooms and sessions; persistent career storage is the next deployment-hardening step.
