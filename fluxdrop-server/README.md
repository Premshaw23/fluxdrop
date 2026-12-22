# FluxDrop Signaling Server

This Node.js and TypeScript service uses WebSockets for device discovery, pairing and WebRTC negotiation. Redis stores temporary code reservations and session metadata. File contents travel over WebRTC.

## Local setup

Start Redis, then run these commands from `fluxdrop-server`.

```sh
npm ci
cp -n .env.example .env
npm run dev
```

| Variable | Configuration |
| --- | --- |
| `PORT` | Defaults to `3001` |
| `ALLOWED_ORIGINS` | Comma-separated web origins without spaces. Defaults to `http://localhost:3000` |
| `REDIS_URL` | Required server-only connection URL. The template uses `redis://localhost:6379` |

Check [the local health endpoint](http://localhost:3001/health) and start the [web client](../fluxdrop-web/README.md).

## Pairing and reconnects

1. An unused six-digit pairing code expires after five minutes.
2. Once paired, the server reserves both roles and renews the session while both devices remain connected.
3. A socket disconnect starts a 30-minute grace period. The returning browser presents its original role credential. A new browser cannot reclaim the role with the pairing code alone.
4. The server forwards encrypted recovery messages. The receiver determines the checkpoint. Explicit cancellation ends the session.

Live sockets and reattachment credentials reside in the signaling process. Redis alone cannot restore a session after a process restart. Run one signaling instance for this implementation and avoid restarting it during active transfers.

## Test and deploy

```sh
npm test -- --run
npm run build
npm start
```

Use `fluxdrop-server` as the service root. The production command runs the compiled files in `dist`. Configure Redis, expose a secure WebSocket endpoint and allow the exact frontend origin. Deploy the matching client with that endpoint in `NEXT_PUBLIC_SIGNALING_URL`.

[Recovery design](../fluxdrop-web/RESUMABLE_TRANSFERS.md) · [Redis integration](REDIS.md)
