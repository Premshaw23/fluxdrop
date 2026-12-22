# FluxDrop Web

The Next.js 16 App Router client handles pairing, file selection, encryption, WebRTC transfers and local downloads. See the [user guide](../README.md) for sending and downloading a folder.

## Local setup

Start the [signaling server](../fluxdrop-server/README.md) and Redis first. From this directory, run the following commands.

```sh
npm ci
cp -n .env.example .env.local
npm run dev
```

Open [localhost:3000](http://localhost:3000) in two tabs. Check existing environment overrides if the app connects to a different server.

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SIGNALING_URL` | WebSocket endpoint, typically `ws://localhost:3001` locally and `wss://…` in production |
| `NEXT_PUBLIC_TURN_USERNAME` | Username for the configured TURN relay |
| `NEXT_PUBLIC_TURN_CREDENTIAL` | Credential for that relay |

Values prefixed with `NEXT_PUBLIC_` are visible to browsers. Keep private server credentials out of the web app. Set public values before building. For deployment, use `fluxdrop-web` as the project root and serve over HTTPS.

## Transfer and storage

- **Selection.** The sender reads large selections in batches and displays 24 files per page. Folder previews are skipped. Sender-side ZIP creation uses JSZip and is limited to 128 MiB and 1,000 files.
- **Transport.** The sender splits large manifests across messages and reads file contents in 60 KiB chunks. It pauses when the WebRTC buffer or the number of unacknowledged chunks reaches its threshold.
- **Receiving.** The receiver keeps up to 64 MiB of file data in memory across the batch. Files that exceed the remaining budget use the browser’s origin-private file system (OPFS). Large transfers need available browser storage and a secure context.
- **Recovery.** Keep both tabs open. The receiver finishes pending writes and reports the first gap in the active file. A lost final receipt can be reconciled without retransmitting a completed file. See [recovery details](RESUMABLE_TRANSFERS.md).
- **Saving.** Once a multi-file transfer finishes, **Download All as ZIP** appears above the list. The client streams an uncompressed ZIP64 archive through the browser save picker and preserves relative paths. Canceling the ZIP leaves the received files available in the tab.

### Troubleshooting downloads

| Symptom | What to do |
| --- | --- |
| Only one file appears | Use its **Download** button. The sender may have packed a folder into one ZIP. |
| Large ZIP saving is unavailable | Keep the tab open for individual downloads. For a new transfer, use desktop Chrome with a secure connection. Browsers without a save picker use a fallback capped at 128 MiB and 1,000 files. |
| The folder is still transferring | Wait for completion. The partial-download shortcut is limited to smaller batches. |
| Saving fails | Check disk space and destination permissions, then retry in the same tab. |

## Verification

```sh
npm test -- --run
npm run lint
npm run build
```

For an optional 5 GiB test, allow at least 5 GiB of free temporary disk space.

```sh
FLUXDROP_STRESS=1 npm test -- --run __tests__/transfer.test.ts
```

The stress test uses generated data, real encryption, looped-back frames and Node disk writes. For browser verification, transfer a nested folder between devices, interrupt the network midway, reconnect and compare the extracted paths and contents with the originals.
