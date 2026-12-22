# Resuming an interrupted FluxDrop transfer

## Current implementation

Deploy the server and both clients together. Recovery covers an established encrypted transfer in two open tabs on the same signaling server process. The server issues separate in-memory credentials, reserves both roles and gives disconnected peers 30 minutes to return. Redis tracks expiry. Server restarts and tab reloads do not retain the pairing.

Recovery.ts rebuilds the channel using an encrypted offer and answer with an attempt number. The answer carries the checkpoint. The original file list and per-transfer encryption key remain in memory. The receiver drains pending writes and reports the first gap. Later verified chunks may be replayed and are deduplicated. An unfinished manifest restarts from page one. A completed file is skipped even if its receipt was lost.

The sections below describe the target design. Durable restart, manifest digests, sparse range exchange, ICE restart before channel replacement and tiny-file batching remain future work.

## Recovery contract

Start with network interruptions while both tabs remain open. Preserve verified writes, skip completed files and repeat any uncertain work safely. A page reload, lost filesystem permission or evicted storage requires a separate recovery path. Never turn a retry into an implicit reset.

The receiver is authoritative. A send call only queues data. The final receipt means the receiver has assembled the file, checked its size and successfully finished its storage operation. This is independent of whether a user has downloaded a copy.

## State ownership

| Owner | Keep across a transport change |
| --- | --- |
| Signaling service | Random transfer ID, paired roles, independent resume credential verifiers, expiry, active connection generation and routing information |
| Sender | Original File references, immutable ordered manifest, transfer identity, current generation and confirmed progress |
| Receiver | Manifest, completed prefix, active file writer, verified chunk ranges and completion receipts |
| React | Current status, file count, byte totals, retry deadline and visible rows |

For a folder, freeze the original order. Identify each file by its manifest index and normalized relative path. Reject duplicate or unsafe paths. Include byte length, modification time and chunk size. Compute a stable manifest digest over ordered, length-delimited entries incrementally. A manifest digest identifies the list, not the file contents. Avoid a full-folder read on selection.

## Connection lifetime

1. Keep the short pairing code for initial use only. After pairing, issue independent random credentials to each role over secure signaling. Hold them in memory for same-tab reconnect. Never put them in URLs or logs. Require the original role credential to reattach. Keep filenames, file contents and encryption keys off the signaling service.
2. Separate code expiry from paired lifetime. Example policy: five minutes to pair, a heartbeat every 20 seconds while active, and a 30-minute offline grace period. Refresh the active lease as long as the pair is healthy. The waiting peer alone cannot renew the absent peer forever. Expire canceled or completed transfers after a short receipt window.
3. On signaling loss, continue if the data channel progresses. Reattach signaling independently. Only detach a socket if it still owns the current role generation. An old socket's delayed close cannot invalidate its replacement. Keep live sockets in process memory and use sticky routing or cross-instance forwarding if the server scales out.
4. On transport loss, pause reads and timeout monitors. Let queued verified writes settle. Keep the original transfer objects. Allow a brief transient disconnect to heal. If needed, the sender initiates ICE restart and exchanges a fresh offer, answer and candidates. If the channel closed, rebuild the peer connection and channel. Tag negotiation messages with an attempt ID and ignore stale traffic.
5. Use a single reconnect coordinator per tab. Wait for connectivity, then retry with jittered exponential backoff capped at 30 seconds. Bound each signaling, negotiation and checkpoint wait. Manual Retry wakes the coordinator. Cancel aborts it. After repeated failures display the failed stage and a retry action instead of a permanent spinner.

## Reconciliation on an ordered channel

Negotiate protocol support during initial pairing. Re-establish encrypted communication and verify continuity with the original peer before accepting progress. Use established authenticated channel and key confirmation mechanisms. Bind resume control messages to transfer ID, manifest digest, generation and role. Reject replayed generations, invalid ranges and mismatched peers. Never fall back to plaintext.

| Message | Meaning |
| --- | --- |
| RESUME_QUERY | Sender requests the current checkpoint for this transfer and manifest. |
| RESUME_STATE | Receiver returns completed prefix length, active file index, next contiguous chunk and optional verified ranges beyond a gap. |
| RESUME_ACCEPT | Sender confirms the exact snapshot and generation. |
| DATA | Sender sends missing chunks at their original indices, then continues normally. |
| FILE_COMMITTED | Receiver has finished the file and can return the same receipt if asked again. |
| TRANSFER_COMMITTED | All files are present. Retain the final receipt briefly in case the last acknowledgment is lost. |

Serialize reconciliation behind pending writes. Invalidate old input before taking the snapshot. If metadata was interrupted, finish the missing manifest pages first. Never replay the normal initialization path over an existing writer. With sequential files, completedCount is also the next zero-based file index. At a file boundary the active writer may be absent. If completedCount equals totalFiles, return the final receipt.

Use half-open chunk ranges. If files 1–649 are complete and file 650 has chunks [0,120) and [122,125), send 120 and 121, skip 122–124 and continue at 125. For a contiguous prefix of 120 chunks at 61,440 bytes each, the next offset is 7,372,800 bytes. Validate the final partial chunk separately. Empty files require a completion receipt but no data frames.

Before resuming, clear old in-flight accounting, retry timers and queued sends. Restore acknowledged bytes from the checkpoint. Gate every asynchronous read, write and callback by its generation. Keep one sender loop. A duplicate verified chunk gets an acknowledgment without a second write or progress increment. Commit file completion before sending its receipt. Losing that receipt must never truncate a completed file.

## Large folders and persistence

For 93,541 entries, never copy or filter the whole list per chunk. Store counters and mutable per-file state outside React, publish a small visible snapshot at most ten times per second and page the manifest. Keep checkpoint size proportional to gaps in the current file. For many tiny files, use bounded batches of records with file IDs and individual commit status to avoid a full network round trip per file. With concurrent files, extend the completed prefix with sparse completed ranges.

Same-tab recovery can retain the open writer and in-memory files. For reload recovery, persist all resumable bytes, including small files, in origin-private storage or a user-selected destination. In a worker, flush writes before recording durable offsets in IndexedDB. Alternatively close immutable segments before committing their index. A pending writable stream is not a crash checkpoint. Recover only committed segments, validate stored lengths and integrity, and resend uncertain ranges. Make cleanup respect unexpired checkpoints and active tabs. Explain retention and provide Delete.

After a sender reload, request access to the original folder again if needed. Validate paths, lengths and saved content digests for previously transferred portions before mixing old and new data. Restart changed files individually with consent. If identity or data is unavailable, explain the limitation and offer a fresh transfer.

## Implementation and verification

- Server: change session.ts, index.ts and types/message.ts together. Test late socket closure, wrong role, grace expiry and a healthy transfer exceeding five minutes.
- Transport: coordinate SignalingClient.ts and RTCConnection.ts. Test signaling-only failure, Wi-Fi changes, offline periods, simultaneous retries, failed negotiation and cancellation.
- Transfer: separate pause, resume and discard in FileTransfer.ts and IncomingFile.ts. Test loss during a disk write, a missing middle chunk, an empty file, the last partial chunk and lost final receipts.
- UI: route both pages through the same coordinator. Expose waiting, reconnecting, checking progress, transferring and actionable failure states.
- Acceptance: interrupt a real two-browser folder transfer after 649 files and midway through the next one. Verify every output path and byte digest, no repeated completed payloads, no duplicate progress, bounded memory and no silent restart. Repeat after changing networks and after the pairing code expires.
