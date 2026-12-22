# FluxDrop

![FluxDrop](fluxdrop-web/public/og-image.png)

Share files and folders between browsers without creating an account or installing an app. FluxDrop uses WebRTC to transfer encrypted file contents. The signaling server pairs devices and helps them reconnect.

## Send a folder and save it as one ZIP

1. Open [FluxDrop](https://fluxdrop.app) on both devices.
2. On the sender, choose **Send files → Select Folder**. Leave **Pack as ZIP Archive** unchecked for large folders. Choose **Send Now**.
3. On the receiver, choose **Receive files** and enter the six-digit code or scan the QR code.
4. Keep both tabs open. When **Transfer Complete** appears, choose **Download All as ZIP** above the file list. In desktop Chrome, choose where to save the archive and wait for confirmation.

**Transfer Complete means the browser has received the files.** Save them before refreshing, closing the tab, or choosing **Receive More Files**. For a single file, use its **Download** button.

### Which ZIP option should I use?

| Option | When to use it | Limits |
| --- | --- | --- |
| Direct transfer | Large files and folders, including projects with thousands of files | Depends on browser storage, free disk space and network conditions |
| Pack as ZIP Archive | Create one archive on the sender before transfer | Up to 128 MiB and 1,000 files |
| Download All as ZIP | Save a completed multi-file transfer, including every page and nested folder | Streams ZIP64 to disk with a supported save picker. The in-memory fallback allows up to 128 MiB and 1,000 files |

For large ZIP downloads, use desktop Chrome on the receiving device from the start. The archive stores files without compression, so allow space for both the received data and the saved ZIP. Individual downloads remain available.

## If the connection drops

Keep both original tabs open. FluxDrop tries to reconnect automatically. **Retry now** requests another attempt. The receiver reports its first missing chunk so the sender can skip completed files and continue the interrupted file.

The initial pairing code lasts five minutes. Active paired sessions renew automatically. A disconnected device has a 30-minute window to rejoin the same signaling server process. Refreshing a tab, restarting the server or canceling a transfer loses the pairing.

## Run locally

Use a recent Node.js release with npm and a running Redis instance. Development was tested with Node.js 26. From the repository root, open two terminals. Copy each environment template only on first setup.

**Terminal 1 — signaling server**

```sh
cd fluxdrop-server
npm ci
cp -n .env.example .env
npm run dev
```

The template expects Redis at `redis://localhost:6379`. If using a hosted instance, set `REDIS_URL` in the server environment before starting.

**Terminal 2 — web app**

```sh
cd fluxdrop-web
npm ci
cp -n .env.example .env.local
npm run dev
```

Open [localhost:3000](http://localhost:3000) in two tabs. Use `ws://localhost:3001` for local signaling. For separate devices, configure a reachable HTTPS site and WSS endpoint.

## Architecture and deployment

The Next.js 16 client uses Web Crypto to derive a shared key with ECDH and encrypt file chunks with AES-256-GCM. The browsers rely on the signaling server to relay public keys correctly. WebRTC can use a TURN relay when a direct route is unavailable. The signaling server and Redis do not store file contents.

Deploy the client and server together for compatible recovery messages. Configure the web origin in `ALLOWED_ORIGINS` and the public signaling URL in `NEXT_PUBLIC_SIGNALING_URL`. Keep Redis credentials on the server.

- [Web client setup, storage and tests](fluxdrop-web/README.md)
- [Signaling server setup and session lifecycle](fluxdrop-server/README.md)
- [Transfer recovery design and current implementation](fluxdrop-web/RESUMABLE_TRANSFERS.md)
- [Architecture](fluxdrop-web/ARCHITECTURE.md) · [WebSocket protocol](fluxdrop-web/API.md) · [Security model](fluxdrop-web/SECURITY.md)
