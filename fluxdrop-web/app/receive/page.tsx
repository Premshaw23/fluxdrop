"use client";

import { Recovery } from "@/lib/transfer/Recovery";

import { useEffect, useRef, useState, useCallback } from "react";
import dynamic from "next/dynamic";
const QRScanner = dynamic(() => import("./QRScanner"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-40 flex items-center justify-center text-gray-400">
      Loading scanner…
    </div>
  ),
});

import { FilePages, PAGE_SIZE } from "@/components/FilePages";
import { ZIP_LIMIT, clearAbandonedFiles } from "@/lib/transfer/IncomingFile";

import { ArrowLeft, Download, Check, Wifi, Monitor } from "lucide-react";
import Link from "next/link";
import NearbyDevices from "@/components/NearbyDevices";
import { SignalingClient } from "@/lib/signaling/SignalingClient";
import UserIdentityDisplay from "@/components/UserIdentityDisplay";
import { useUserStore } from "@/lib/store";
import { RTCConnection } from "@/lib/webrtc/RTCConnection";
import {
  FileTransferReceiver,
  FileMetadata,
  TransferProgress,
  formatBytes,
  formatSpeed,
  formatTime,
} from "@/lib/transfer/FileTransfer";
import {
  generateECDHKeyPair,
  exportPublicKey,
  importPublicKey,
  deriveSharedSecret,
} from "@/lib/crypto/crypto";
import { useDiscovery } from "@/hooks/useDiscovery";
import QRScannerModal from "./QRScanner";

type Step = "enter-code" | "connecting" | "receiving" | "complete";

export default function ReceivePage() {
  // State management
  const [step, setStep] = useState<Step>("enter-code");
  const stepRef = useRef<Step>("enter-code");
  useEffect(() => {
    stepRef.current = step;
  }, [step]);

  const [code, setCode] = useState("");
  const [batchMetadata, setBatchMetadata] = useState<FileMetadata[]>([]);
  const [metadataList, setMetadataList] = useState<(FileMetadata | null)[]>([]);
  const [progressList, setProgressList] = useState<number[]>([]);
  const [speedList, setSpeedList] = useState<number[]>([]);
  const [timeRemainingList, setTimeRemainingList] = useState<number[]>([]);
  const [pageStart, setPageStart] = useState(0);
  const [receivedFiles, setReceivedFiles] = useState<(Blob | null)[]>([]);
  const [error, setError] = useState("");
  const [handshakeInProgress, setHandshakeInProgress] = useState(false);
  // Connection state
  const [resumeAvailable, setResumeAvailable] = useState(false);
  const recoveryRef = useRef<Recovery | null>(null);
  const [recoveryStatus, setRecoveryStatus] = useState("");
  const [connectionType, setConnectionType] = useState<string>("");
  const [connectionQuality, setConnectionQuality] = useState<string>("");
  const [isOffline, setIsOffline] = useState<boolean>(false);

  // ECDH state
  const ecdhKeyPairRef = useRef<{
    publicKey: CryptoKey;
    privateKey: CryptoKey;
  } | null>(null);
  const peerPublicKeyRef = useRef<CryptoKey | null>(null);
  const sharedSecretRef = useRef<CryptoKey | null>(null);

  // Refs
  const signalingRef = useRef<SignalingClient | null>(null);
  const rtcRef = useRef<RTCConnection | null>(null);
  const transferRef = useRef<FileTransferReceiver | null>(null);
  const fileIndexRef = useRef(0);
  const batchMetadataRef = useRef<FileMetadata[]>([]);

  // CRITICAL FIX: Track if transfer completed successfully
  const transferCompleteRef = useRef(false);
  const filesReadyForDownloadRef = useRef(false);

  // Track if component is mounted
  const isMountedRef = useRef(true);

  // Discovery State
  const [signalingClient, setSignalingClient] = useState<SignalingClient | null>(null);
  const { name, ensureName } = useUserStore();

  // Ensure we have a name
  useEffect(() => {
    ensureName();
  }, [ensureName]);

  // Initialize mounted state & Auto-connect for discovery
  useEffect(() => {
    isMountedRef.current = true;
    if (typeof window !== "undefined" && typeof navigator !== "undefined") {
      setIsOffline(!navigator.onLine);
    }

    // Auto-connect to signaling for discovery
    const signalingUrl = process.env.NEXT_PUBLIC_SIGNALING_URL || "ws://localhost:3001";
    const client = new SignalingClient(signalingUrl);

    client.connect().then(() => {
      if (isMountedRef.current) {
        setSignalingClient(client);
        signalingRef.current = client; // Keep ref for existing logic
      }
    }).catch(err => console.error("Auto-connect failed:", err));

    // Listen for Invites
    client.on('discovery:invite', (message) => {
      if (isMountedRef.current && stepRef.current === 'enter-code') {
        if (typeof message.code !== 'string') return;
        // Use a native confirm or custom UI. For MVp, native confirm.
        // "User X wants to send you files. Accept?"
        // Actually, lets just Auto-Join if it matches our expectation or show a toast?
        // Better: Auto-fill code and join.
        console.log(`📨 Received invite from ${String(message.senderName)} with code ${message.code}`);
        setCode(message.code);
        handleJoinSession(message.code);
      }
    });

    return () => {
      isMountedRef.current = false;
      // Don't disconnect here if we are transitioning to transfer? 
      // Actually existing logic handles disconnects.
      // We should probably leave it open.
    };
  }, []); // Run once

  // Online/offline listeners
  useEffect(() => {
    const handleOnline = () => {
      if (isMountedRef.current) setIsOffline(false);
    };
    const handleOffline = () => {
      if (isMountedRef.current) setIsOffline(true);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      recoveryRef.current?.dispose();
    };
  }, []);

  useEffect(() => {
    void clearAbandonedFiles().catch(() => {});
    return () => {
      transferRef.current?.reset();
      if (filesReadyForDownloadRef.current) {
        rtcRef.current?.close();
        signalingRef.current?.disconnect();
      }
      if (!filesReadyForDownloadRef.current) {
        if (signalingRef.current?.isConnected()) {
          signalingRef.current.send({ type: "session-cancel" });
        }
        rtcRef.current?.close();
        signalingRef.current?.disconnect();
      }
    };
  }, []);

  // CRITICAL FIX: Safe disconnect handler
  const handlePeerDisconnect = useCallback(() => {
    console.warn("[ReceivePage] Peer disconnected");
    if (!isMountedRef.current) return;

    // CRITICAL: If files are already received, just show warning
    if (
      transferCompleteRef.current ||
      filesReadyForDownloadRef.current ||
      stepRef.current === "complete"
    ) {
      setError(
        "Sender disconnected. Your files are safe and ready to download."
      );
      // Don't reset the page or clear files!
      return;
    }

    // Only reset if transfer was incomplete
    setError("Sender disconnected during transfer. Please try again.");
    recoveryRef.current?.dispose();
    setResumeAvailable(false);
  }, []);

  const handleResume = () => recoveryRef.current?.retryNow();

  // CONSOLIDATED: Single join session function
  const handleJoinSession = async (joinCode?: string) => {
    const sessionCode = joinCode || code;

    if (sessionCode.length !== 6) {
      setError("Please enter a 6-digit code");
      return;
    }

    recoveryRef.current?.dispose();
    recoveryRef.current = null;
    setResumeAvailable(false);
    transferRef.current?.reset();
    transferRef.current = null;
    rtcRef.current?.close();
    signalingRef.current?.disconnect();
    sharedSecretRef.current = null;
    // Reset state
    setStep("connecting");
    setError("");
    setHandshakeInProgress(true);
    setBatchMetadata([]);
    batchMetadataRef.current = [];
    setMetadataList([]);
    setProgressList([]);
    setSpeedList([]);
    setTimeRemainingList([]);
    setReceivedFiles([]);

    fileIndexRef.current = 0;
    transferCompleteRef.current = false;
    filesReadyForDownloadRef.current = false;

    try {
      const signalingUrl =
        process.env.NEXT_PUBLIC_SIGNALING_URL || "ws://localhost:3001";
      const signaling = new SignalingClient(signalingUrl);
      signalingRef.current = signaling;

      await signaling.connect();

      // Buffer at most one sender window while the key exchange finishes.
      const earlyFrames: ArrayBuffer[] = [];
      const rtc = new RTCConnection({
        onStateChange: (state) => {
          if (state === "failed" && !transferCompleteRef.current) {
            setError("Connection failed. Please try again.");
          }
        },
        onDataChannelOpen: () => { },
        onMessage: (data) => {
          if (rtcRef.current !== rtc) return;
          if (transferRef.current) void transferRef.current.handleMessage(data);
          else if (earlyFrames.length < 68) earlyFrames.push(data);
          else {
            rtc.close();
            setError("Transfer started before setup finished. Please reconnect.");
          }
        },
        onError: (err) => {
          // CRITICAL FIX: Don't show errors if transfer is complete
          if (transferCompleteRef.current || filesReadyForDownloadRef.current) {
            console.log(
              "[ReceivePage] Ignoring error after transfer complete:",
              err
            );
            return;
          }

          if (recoveryRef.current) recoveryRef.current.retry();
          else if (err.message === "Data channel error") {
            if (isMountedRef.current) {
              setError(
                "Connection lost. You may be able to resume the transfer."
              );
              setResumeAvailable(false);
            }
          } else {
            if (isMountedRef.current) setError(err.message);
          }
        },
      });
      rtcRef.current = rtc;

      await rtc.initialize("receiver");

      // Setup transfer receiver after handshake
      const setupTransferReceiver = () => {
        if (!sharedSecretRef.current) {
          console.error(
            "[ReceivePage] Cannot setup transfer: no shared secret"
          );
          return;
        }

        const transfer = new FileTransferReceiver();
        transfer.setDecryptionKey(sharedSecretRef.current);
        transferRef.current = transfer;
        if (signaling.hasPairing()) {
          recoveryRef.current = new Recovery(signaling, rtc, sharedSecretRef.current, {
            role: "receiver",
            checkpoint: () => transfer.checkpoint(),
          }, message => {
            if (!isMountedRef.current || transferCompleteRef.current) return;
            setRecoveryStatus(message);
            setResumeAvailable(!!message);
            setError("");
          });
        }

        // ✅ NEW: Setup callback to send binary data (for acks)
        transfer.setSendData((data) => {
          return rtcRef.current?.send(data) ?? false;
        });

        // Batch metadata handler
        transfer.onBatchMetadata = (batch) => {
          const files = batch.files;
          console.log("[ReceivePage] onBatchMetadata:", files);

          if (!files) return;

          setPageStart(0);
          setBatchMetadata(files);
          batchMetadataRef.current = files; // ✅ Sync ref
          setMetadataList(files.map(() => null));
          setProgressList(new Array(files.length).fill(0));
          setSpeedList(new Array(files.length).fill(0));
          setTimeRemainingList(new Array(files.length).fill(0));
          setReceivedFiles(new Array(files.length).fill(null));
          fileIndexRef.current = 0;
        };

        // Individual file metadata
        transfer.onMetadata = (meta: FileMetadata) => {
          setMetadataList((prev) => {
            const updated = [...prev];
            // Use fileIndex from metadata if available, otherwise find empty slot or use current ref
            let idx = meta.fileIndex !== undefined ? meta.fileIndex : -1;

            if (idx === -1) {
              idx = batchMetadataRef.current.findIndex(
                (m) =>
                  m.name === meta.name &&
                  m.size === meta.size &&
                  m.type === meta.type
              );
            }

            if (idx === -1) idx = updated.findIndex((m) => m === null);
            if (idx === -1) idx = fileIndexRef.current;

            if (idx >= 0 && idx < updated.length) {
              updated[idx] = meta;
            } else if (idx >= updated.length) {
              // Expand list if needed (shouldn't happen with batch metadata)
              updated[idx] = meta;
            }

            return updated;
          });
          setStep("receiving");
        };

        // Key fix in ReceivePage.tsx

        // In the setupTransferReceiver function, update the onProgress handler:

        // ✅ FIXED: Progress updates now use fileIndex from progress object
        transfer.onProgress = (prog: TransferProgress) => {
          // Use fileIndex from progress if available, otherwise fall back to fileIndexRef
          const idx =
            prog.fileIndex !== undefined
              ? prog.fileIndex
              : fileIndexRef.current;

          setProgressList((prev) => {
            const updated = [...prev];
            updated[idx] = prog.percentage;
            return updated;
          });

          setSpeedList((prev) => {
            const updated = [...prev];
            updated[idx] = prog.speed;
            return updated;
          });

          setTimeRemainingList((prev) => {
            const updated = [...prev];
            updated[idx] = prog.timeRemaining;
            return updated;
          });
        };

        // Also update the file complete handler to properly track the current file:
        transfer.onComplete = async (
          file: Blob,
          completedFileIndex: number
        ) => {
          console.log(
            `[ReceivePage] File ${completedFileIndex} complete, size: ${file.size}`
          );

          // ✅ FIX: Update fileIndexRef IMMEDIATELY
          fileIndexRef.current = completedFileIndex + 1;

          // Ensure metadata is set (especially if onMetadata was missed)
          setMetadataList((prev) => {
            const updated = [...prev];
            if (
              !updated[completedFileIndex] &&
              batchMetadataRef.current[completedFileIndex]
            ) {
              updated[completedFileIndex] = batchMetadataRef.current[completedFileIndex];
            }
            return updated;
          });

          // Add file to received files and check completion
          setReceivedFiles((prev) => {
            const updated = [...prev];
            updated[completedFileIndex] = file;

            const totalFiles = batchMetadataRef.current.length || 1;
            const receivedCount = updated.filter(Boolean).length;

            console.log(
              `[ReceivePage] Received ${receivedCount}/${totalFiles} files`
            );

            // CRITICAL FIX: Only mark as complete when ALL files received
            if (receivedCount >= totalFiles && totalFiles > 0) {
              console.log("[ReceivePage] All files received!");
              transferCompleteRef.current = true;
              filesReadyForDownloadRef.current = true;

              // Use setTimeout to ensure state updates are processed
              setTimeout(() => {
                if (isMountedRef.current) {
                  setResumeAvailable(false);
                  recoveryRef.current?.keepFinalReceipt();
                  setStep("complete");
                }
              }, 100);

              // Clear encryption keys
              ecdhKeyPairRef.current = null;
              peerPublicKeyRef.current = null;
              sharedSecretRef.current = null;
            } else {
              // Still receiving files - stay in receiving state
              console.log(
                `[ReceivePage] Still waiting for ${totalFiles - receivedCount
                } more files`
              );
            }

            return updated;
          });
          //   fileIndexRef.current++;
        };

        // Transfer error
        transfer.onError = (err) => {
          if (transferCompleteRef.current) return;
          recoveryRef.current?.dispose();
          if (isMountedRef.current) setError(err.message);
        };
        for (const frame of earlyFrames) void transfer.handleMessage(frame);
        earlyFrames.length = 0;
      };

      // Wait for shared secret with timeout
      let attempts = 0;
      const maxAttempts = 100; // 5 seconds
      const waitForSharedSecret = () => {
        if (rtcRef.current !== rtc || !isMountedRef.current) return;
        if (sharedSecretRef.current) {
          setHandshakeInProgress(false);
          setupTransferReceiver();
        } else if (attempts++ < maxAttempts) {
          setTimeout(waitForSharedSecret, 50);
        } else {
          setError("Handshake timeout. Please try again.");
          setStep("enter-code");
          setHandshakeInProgress(false);
        }
      };

      // Register signaling event handlers ONCE
      signaling.on("session-joined", async () => {
        console.log("[ReceivePage] Session joined");

        // Generate ECDH key pair
        const keyPair = await generateECDHKeyPair();
        ecdhKeyPairRef.current = keyPair;
        const exported = await exportPublicKey(keyPair.publicKey);
        const pubKeyB64 = btoa(
          String.fromCharCode(...new Uint8Array(exported))
        );
        signaling.sendPublicKey(pubKeyB64);

        setStep("receiving");
      });

      signaling.on("public-key", async (message) => {
        console.log("[ReceivePage] Received peer public key");
        if (typeof message.publicKey !== "string") return;
        const raw = Uint8Array.from(atob(message.publicKey), (c) =>
          c.charCodeAt(0)
        );
        const peerKey = await importPublicKey(raw.buffer);
        peerPublicKeyRef.current = peerKey;

        if (ecdhKeyPairRef.current) {
          sharedSecretRef.current = await deriveSharedSecret(
            ecdhKeyPairRef.current.privateKey,
            peerKey
          );
          console.log("[ReceivePage] Shared secret derived");
        }
      });

      signaling.on("offer", async (message) => {
        if (typeof message.sdp !== "string") return;
        await rtc.setRemoteDescription({ type: "offer", sdp: message.sdp });
        const answer = await rtc.createAnswer();
        signaling.sendAnswer(answer.sdp!);
      });

      signaling.on("ice-candidate", async (message) => {
        if (!message.candidate) return;
        await rtc.addIceCandidate(message.candidate);
      });

      // CRITICAL FIX: Better disconnect handling
      signaling.on("peer-disconnected", handlePeerDisconnect);
      signaling.on("session-cancel", handlePeerDisconnect);
      signaling.on("session-reset", handlePeerDisconnect);

      signaling.on("error", (message) => {
        if (!isMountedRef.current) return;

        // CRITICAL FIX: Don't reset if files are ready
        if (transferCompleteRef.current || filesReadyForDownloadRef.current) {
          setError(
            "Connection error, but your files are safe and ready to download."
          );
          return;
        }

        setError(
          typeof message.error === "string"
            ? message.error
            : "Session error. Please try again."
        );
        setStep("enter-code");
        setHandshakeInProgress(false);
      });

      // ICE candidate handler
      rtc.onIceCandidate = (candidate) => {
        signaling.sendIceCandidate(candidate);
      };

      // Start handshake polling
      waitForSharedSecret();

      // Join session
      signaling.joinSession(sessionCode);
    } catch (err) {
      if (!isMountedRef.current) return;

      if (transferCompleteRef.current || filesReadyForDownloadRef.current) {
        setError("Connection error, but your files are safe.");
        return;
      }

      setError(err instanceof Error ? err.message : "Failed to connect");
      setStep("enter-code");
      setHandshakeInProgress(false);
    }
  };

  // Download handler
  const handleDownload = (fileIndex: number) => {
    const file = receivedFiles[fileIndex];
    const meta = metadataList[fileIndex] || batchMetadata[fileIndex];

    if (!file || !meta) return;

    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url;
    a.download = meta.name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const handleDownloadIndividually = () => {
    const metadata = batchMetadata.length ? batchMetadata : metadataList;
    const files = receivedFiles
      .map((file, index) => ({ file, index }))
      .filter(({ file }) => Boolean(file));

    // Keep this synchronous so the browser treats every download as part of
    // the user's single click. This is the safe fallback when a large ZIP
    // cannot be streamed directly to disk.
    for (const { file, index } of files) {
      const meta = metadata[index];
      if (!file || !meta) continue;
      const url = URL.createObjectURL(file);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = meta.name;
      anchor.rel = "noopener";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    setExportStatus(`Started ${files.length.toLocaleString()} individual downloads.`);
  };

  const exportRef = useRef<AbortController | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState("");
  useEffect(() => () => exportRef.current?.abort(), []);

  const handleSaveFolder = async () => {
    const browser = window as Window & {
      showDirectoryPicker?: (options?: { mode?: "read" | "readwrite" }) => Promise<FileSystemDirectoryHandle>;
    };
    if (!browser.showDirectoryPicker) return false;

    const metadata = batchMetadata.length ? batchMetadata : metadataList;
    const directory = await browser.showDirectoryPicker({ mode: "readwrite" });
    const files = receivedFiles
      .map((file, index) => ({ file, index }))
      .filter(({ file }) => Boolean(file));

    for (let position = 0; position < files.length; position++) {
      const { file, index } = files[position];
      const meta = metadata[index];
      if (!file || !meta) continue;

      const path = (meta.relativePath || meta.name).replaceAll("\\", "/");
      const parts = path.split("/");
      if (parts.some(part => !part || part === "." || part === ".." || /[:\0]/.test(part))) {
        throw new Error("A filename cannot be saved safely.");
      }

      let parent = directory;
      for (const part of parts.slice(0, -1)) {
        parent = await parent.getDirectoryHandle(part, { create: true });
      }
      const handle = await parent.getFileHandle(parts[parts.length - 1], { create: true });
      const writable = await handle.createWritable();
      try {
        await writable.write(file);
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => {});
        throw error;
      }
      setExportStatus(`Saving ${(position + 1).toLocaleString()} of ${files.length.toLocaleString()} files…`);
    }
    setExportStatus(`Saved ${files.length.toLocaleString()} files with folder structure.`);
    return true;
  };

  const handleDownloadCompleted = async () => {
    if (exportRef.current) return;
    const count = receivedFiles.filter(Boolean).length;
    if (!count) return;
    if (count === 1) return handleDownload(receivedFiles.findIndex(Boolean));

    const controller = new AbortController();
    exportRef.current = controller;
    setExporting(true);
    setExportStatus("Preparing ZIP…");
    const filename = "fluxdrop-files.zip";
    try {
      const browser = window as Window & {
        showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
        showDirectoryPicker?: (options?: { mode?: "read" | "readwrite" }) => Promise<FileSystemDirectoryHandle>;
      };
      // Open the picker before any asynchronous work consumes the user gesture.
      const handle = browser.showSaveFilePicker
        ? await browser.showSaveFilePicker({ suggestedName: filename })
        : undefined;
      if (!handle && !canZip) {
        if (browser.showDirectoryPicker) {
          await handleSaveFolder();
        } else {
          handleDownloadIndividually();
        }
        return;
      }
      const { archiveStream } = await import("@/lib/transfer/archive");
      controller.signal.throwIfAborted();
      const stream = archiveStream(receivedFiles, batchMetadata.length ? batchMetadata : metadataList,
        n => setExportStatus(n === count ? "Finishing ZIP…" :
          `Packing ${n.toLocaleString()} of ${count.toLocaleString()} files…`), controller.signal);
      if (handle) {
        await stream.pipeTo(await handle.createWritable(), { signal: controller.signal });
        setExportStatus(`Saved ${count.toLocaleString()} files to ${handle.name}.`);
      } else {
        const blob = await new Response(stream).blob();
        controller.signal.throwIfAborted();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        setExportStatus("ZIP download started.");
      }
    } catch (error) {
      setExportStatus(controller.signal.aborted || (error instanceof Error && error.name === "AbortError")
        ? "ZIP canceled. Your files are still available."
        : "ZIP could not be saved. Check available space and permissions, then retry.");
    } finally {
      exportRef.current = null;
      setExporting(false);
    }
  };

  // Reset for new transfer
  const reset = () => {
    recoveryRef.current?.dispose();
    recoveryRef.current = null;
    setResumeAvailable(false);
    // CRITICAL FIX: Clean disconnect
    if (signalingRef.current?.isConnected()) {
      signalingRef.current.send({ type: "session-reset" });
    }

    rtcRef.current?.close();
    rtcRef.current = null;
    signalingRef.current?.disconnect();

    transferRef.current?.reset();
    setExportStatus("");
    // Reset all state
    setStep("enter-code");
    setBatchMetadata([]);
    setMetadataList([]);
    setProgressList([]);
    setSpeedList([]);
    setTimeRemainingList([]);
    setReceivedFiles([]);

    setError("");
    setHandshakeInProgress(false);
    fileIndexRef.current = 0;
    transferCompleteRef.current = false;
    filesReadyForDownloadRef.current = false;
  };

  const activeStart = Math.max(0, receivedFiles.filter(Boolean).length - 2);
  const canZip = receivedFiles.length <= 1000 && receivedFiles.reduce((sum, file) => sum + (file?.size ?? 0), 0) <= ZIP_LIMIT;

  return (
    <div className="min-h-screen bg-slate-50">
      <style jsx>{`
        @keyframes bounce-once {
          0%,
          100% {
            transform: translateY(0);
          }
          50% {
            transform: translateY(-10px);
          }
        }
        .animate-bounce-once {
          animation: bounce-once 0.6s ease-in-out;
        }
      `}</style>

      <header className="border-b border-slate-200 bg-white sticky top-0 z-20">
        <div className="container mx-auto px-4 py-4 flex items-center justify-between">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-slate-900 hover:text-blue-700 font-semibold transition-colors"
          >
            <ArrowLeft className="w-5 h-5" />
            <span>Back</span>
          </Link>
          {isOffline && (
            <span className="text-red-600 font-semibold text-sm animate-pulse flex items-center gap-1">
              <Wifi className="w-4 h-4" />
              Offline
            </span>
          )}
          <div className="hidden sm:block">
            <UserIdentityDisplay />
          </div>
        </div>
      </header>

      {handshakeInProgress && (
        <div className="flex flex-col items-center justify-center mt-8 animate-fade-in">
          <div className="relative w-16 h-16 mb-4">
            <div className="absolute inset-0 bg-blue-100 rounded-full animate-ping opacity-25"></div>
            <div className="relative w-16 h-16 bg-blue-50 rounded-full flex items-center justify-center border-2 border-blue-200">
              <div className="w-8 h-8 border-3 border-blue-200 border-t-blue-600 animate-spin rounded-full"></div>
            </div>
          </div>
          <p className="text-blue-700 font-bold text-lg">
            Establishing secure connection...
          </p>
          <p className="text-blue-400 text-sm">Almost there</p>
        </div>
      )}

      <main className="container mx-auto px-4 py-12 sm:py-16">
        <div className="max-w-2xl mx-auto">
          {error && (
            <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-xl text-red-700 shadow-sm animate-shake flex items-center gap-3">
              <div className="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center shrink-0">
                <span className="font-bold">!</span>
              </div>
              <div className="font-bold text-base flex-1">{error}</div>
            </div>
          )}

          {resumeAvailable && (
            <div className="mb-6 p-4 bg-amber-50 border border-amber-200 rounded-xl shadow-sm flex flex-col sm:flex-row items-center justify-between gap-4 animate-fade-in">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-amber-100 rounded-full flex items-center justify-center">
                  <Wifi className="w-5 h-5 text-amber-600" />
                </div>
                <p className="font-bold text-amber-900">{recoveryStatus}</p>
              </div>
              {!recoveryStatus.startsWith("Pairing expired") && <button
                onClick={handleResume}
                className="w-full sm:w-auto bg-amber-500 text-white px-6 py-2.5 rounded-xl hover:bg-amber-600 disabled:bg-amber-100 disabled:text-amber-300 transition-all font-bold shadow-md"
              >
                Retry now
              </button>}
              <button className="text-sm font-semibold underline" onClick={reset}>Cancel transfer</button>
            </div>
          )}

          {step === "enter-code" && (
            <div className="bg-white rounded-2xl shadow-sm p-6 sm:p-10 border border-slate-200 animate-fade-in">
              <div className="text-center mb-8">
                <div className="w-14 h-14 bg-blue-700 rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-sm shadow-blue-200">
                  <Download className="w-7 h-7 text-white" />
                </div>
                <div className="sm:hidden mb-6 flex justify-center">
                  <UserIdentityDisplay />
                </div>
                <h2 className="text-3xl font-semibold mb-2 text-slate-900 tracking-tight">
                  Receive Files
                </h2>
                <p className="text-blue-600/70 text-base">
                  Enter the 6-digit code or scan QR
                </p>
              </div>

              {/* Nearby Devices Section - Priority 1 for Visibility */}
              <NearbyDevices
                signaling={signalingClient}
                deviceName={name || "Receiver"}
                role="receiver"
                onPair={(device) => {
                  console.log("Device selected:", device);
                }}
              />

              <div className="relative my-8">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-blue-100"></div>
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-white px-4 text-blue-400 font-bold tracking-widest">Or Enter Connection Code</span>
                </div>
              </div>

              <div className="mb-6">
                <input
                  type="text"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                  placeholder="000000"
                  className="w-full text-4xl sm:text-5xl font-mono font-semibold text-center text-blue-600 tracking-[0.2em] p-4 sm:p-5 border-2 border-blue-100 rounded-2xl focus:border-blue-400 bg-blue-50/30 shadow-inner transition-all outline-none placeholder:text-blue-200"
                  autoFocus
                />
              </div>

              <ScanQrSection
                code={code}
                setCode={setCode}
                onConnect={handleJoinSession}
              />

              <button
                onClick={() => handleJoinSession()}
                disabled={code.length !== 6}
                className="w-full bg-blue-600 text-white py-4 px-6 rounded-2xl hover:bg-blue-700 disabled:bg-blue-100 disabled:text-blue-300 font-bold transition-all shadow-sm shadow-blue-100 mb-4 active:scale-[0.98] transform"
              >
                <Download className="w-5 h-5 mr-2 inline-block" />
                Connect & Start Receiving
              </button>
            </div>
          )}

          {step === "connecting" && (
            <div className="bg-white rounded-2xl shadow-sm p-8 text-center border border-gray-100">
              <div className="w-20 h-20 bg-blue-50 rounded-full flex items-center justify-center mx-auto mb-4 animate-pulse shadow-sm">
                <Download className="w-10 h-10 text-blue-500" />
              </div>
              <h2 className="text-3xl text-blue-500 font-bold mb-2">
                Connecting...
              </h2>
              <p className="text-slate-800">Establishing secure connection</p>
            </div>
          )}

          {step === "receiving" && metadataList.length > 0 && (
            <div className="bg-white rounded-2xl shadow-sm p-4 sm:p-10 border border-slate-200 animate-fade-in">
              <div className="text-center mb-8">
                <div className="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mx-auto mb-3 animate-pulse">
                  <Download className="w-8 h-8 text-blue-600" />
                </div>
                <h2 className="text-2xl sm:text-3xl text-slate-900 font-semibold mb-2 tracking-tight">
                  Receiving Files
                </h2>
                <p className="text-sm text-blue-600 font-medium">
                  {receivedFiles.filter(Boolean).length} of{" "}
                  {batchMetadata.length || metadataList.length} complete
                </p>
                <p className="mt-2 text-sm text-slate-600">
                  Keep both tabs open. Large files use temporary storage on this device.
                  Download them before leaving this page.
                </p>
              </div>

              <ul className="space-y-3">
                {metadataList.slice(activeStart, activeStart + PAGE_SIZE).map((meta, offset) => {
                  const idx = activeStart + offset;
                  if (!meta) return null;

                  const isComplete = receivedFiles[idx] !== null;
                  const isActive = !isComplete && progressList[idx] > 0;
                  const isPending = !isComplete && progressList[idx] === 0;

                  return (
                    <li
                      key={meta.name + idx}
                      className={`rounded-2xl p-4 border transition-all shadow-sm ${isComplete
                        ? "bg-green-50/40 border-green-100"
                        : isActive
                          ? "bg-blue-50 border-blue-200 ring-2 ring-blue-100"
                          : "bg-white border-blue-50"
                        }`}
                    >
                      <div className="flex justify-between items-start mb-2">
                        <div className="flex items-center gap-2 flex-1 min-w-0">
                          {isComplete && (
                            <Check className="w-5 h-5 text-green-600 shrink-0" />
                          )}
                          {isActive && (
                            <div className="w-5 h-5 shrink-0">
                              <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-blue-500"></div>
                            </div>
                          )}
                          <span
                            className={`font-semibold break-all ${isComplete
                              ? "text-green-700"
                              : isActive
                                ? "text-blue-600"
                                : "text-gray-500"
                              }`}
                          >
                            {meta.relativePath || meta.name}
                          </span>
                        </div>
                        <span className="text-xs sm:text-sm text-gray-600 ml-2 shrink-0">
                          {formatBytes(meta.size)}
                        </span>
                      </div>

                      {!isComplete && (
                        <>
                          <div className="w-full h-3 bg-blue-100/50 rounded-full overflow-hidden mb-2 shadow-inner">
                            <div
                              className={`h-full transition-all duration-500 rounded-full ${isActive ? "bg-blue-600 shadow-sm" : "bg-blue-200"
                                }`}
                              style={{ width: `${progressList[idx] || 0}%` }}
                            />
                          </div>

                          <div className="flex justify-between items-center text-[10px] font-bold uppercase tracking-wider text-blue-400 mt-1">
                            <span className={isActive ? "text-blue-600" : ""}>
                              {isActive
                                ? `${Math.round(progressList[idx] || 0)}%`
                                : isPending
                                  ? "Waiting in queue..."
                                  : "0%"}
                            </span>

                            {isActive && (
                              <div className="flex items-center gap-3">
                                <span className="bg-blue-100 text-blue-700 px-2 py-0.5 rounded-md">
                                  {formatSpeed(speedList[idx] || 0)}
                                </span>
                                {timeRemainingList[idx] > 0 && (
                                  <span className="text-blue-500">
                                    {formatTime(timeRemainingList[idx])} remaining
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </>
                      )}

                      {isComplete && (
                        <div className="flex items-center justify-between mt-2">
                          <div className="text-xs text-green-600 font-medium">
                            ✓ Complete
                          </div>
                          <button
                            onClick={() => handleDownload(idx)}
                            className="bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded text-xs font-semibold transition-colors flex items-center gap-1"
                            aria-label={`Download ${meta.relativePath || meta.name}`}
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Download</span>
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>

              {/* Overall Progress */}
              <div className="mt-10 pt-6 border-t border-blue-100">
                <div className="flex justify-between text-xs font-bold uppercase tracking-widest text-slate-900 mb-3">
                  <span>Overall Session Progress</span>
                  <span className="bg-blue-600 text-white px-3 py-1 rounded-full text-[10px]">
                    {receivedFiles.filter(Boolean).length} /{" "}
                    {batchMetadata.length || metadataList.length} Files
                  </span>
                </div>
                <div className="w-full h-4 bg-blue-100 rounded-full overflow-hidden shadow-inner p-1">
                  <div
                    className="h-full bg-gradient-to-r from-blue-500 via-blue-500 to-blue-600 rounded-full shadow-sm transition-all duration-700 relative"
                    style={{
                      width: `${(receivedFiles.filter(Boolean).length /
                        (batchMetadata.length || metadataList.length || 1)) *
                        100
                        }%`,
                    }}
                  >
                    <div className="absolute inset-0 bg-white/20 animate-pulse"></div>
                  </div>
                </div>
              </div>

              {/* Download completed files button */}
              {canZip && receivedFiles.filter(Boolean).length > 0 && (
                <div className="mt-8">
                  <button
                    onClick={handleDownloadCompleted}
                    disabled={exporting}
                    className="w-full bg-blue-600 text-white py-4 rounded-2xl hover:bg-blue-700 font-bold transition-all shadow-sm shadow-blue-200 flex items-center justify-center gap-2 active:scale-[0.98] transform"
                  >
                    <Download className="w-5 h-5" />
                    Download {receivedFiles.filter(Boolean).length} Completed {receivedFiles.filter(Boolean).length !== 1 ? "Files" : "File"}
                  </button>
                  <p className="text-[10px] text-center text-blue-400 mt-3 font-bold uppercase tracking-widest">
                    {exportStatus || "Live download available during transfer"}
                  </p>
                </div>
              )}
            </div>
          )}

          {step === "complete" && (
            <div className="bg-white rounded-2xl shadow-sm p-4 sm:p-8 border border-gray-100">
              <div className="text-center mb-6">
                <div className="w-20 h-20 bg-green-50 rounded-full flex items-center justify-center mx-auto mb-4 shadow-sm animate-bounce-once">
                  <Check className="w-10 h-10 text-green-600" />
                </div>
                <h2 className="text-2xl sm:text-3xl text-blue-500 font-bold mb-2">
                  Transfer Complete!
                </h2>
                <p className="text-gray-600">
                  {receivedFiles.filter(Boolean).length} of{" "}
                  {batchMetadata.length || metadataList.length}{" "}
                  {receivedFiles.filter(Boolean).length === 1
                    ? "file"
                    : "files"}{" "}
                  ready to download
                </p>
              </div>

              {receivedFiles.length > 1 && (
                <div className="mb-6 text-center">
                  <button
                    onClick={handleDownloadCompleted}
                    disabled={exporting}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-4 font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                  >
                    <Download className="size-5" aria-hidden />
                    {exporting ? "Saving ZIP…" : "Download All as ZIP"}
                  </button>
                  <p role="status" className="mt-2 text-sm text-slate-600">
                    {exportStatus || "Includes every page and preserves folders. Keep this tab open until saving finishes."}
                  </p>
                  {exporting && <button className="mt-2 text-sm underline" onClick={() => exportRef.current?.abort()}>Cancel ZIP</button>}
                </div>
              )}

              <div className="bg-green-50 rounded-lg p-3 sm:p-4 mb-6 border border-green-100">
                <div className="mb-3 pb-3 border-b border-green-200">
                  <p className="text-sm font-semibold text-green-800">
                    Received Files:
                  </p>
                </div>
                <FilePages count={receivedFiles.length} start={pageStart} change={setPageStart} />
                <ul className="space-y-2 max-h-96 overflow-y-auto">
                  {(batchMetadata.length > 0
                    ? batchMetadata
                    : metadataList
                  ).slice(pageStart, pageStart + PAGE_SIZE).map((meta, offset) => {
                    const idx = pageStart + offset;
                    if (!meta) return null;
                    const file = receivedFiles[idx];
                    const isReceived = file !== null;

                    return (
                      <li
                        key={idx}
                        className={`flex justify-between items-center gap-2 p-2 rounded transition-colors ${isReceived ? "hover:bg-green-100/50" : "bg-yellow-50"
                          }`}
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          {isReceived ? (
                            <Check className="w-4 h-4 text-green-600 shrink-0" />
                          ) : (
                            <div className="w-4 h-4 shrink-0">
                              <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-yellow-500"></div>
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <span
                              className={`font-semibold block truncate ${isReceived ? "text-gray-900" : "text-yellow-700"
                                }`}
                            >
                              {meta.relativePath || meta.name}
                            </span>
                            <span className="text-xs text-gray-600">
                              {formatBytes(meta.size)}
                            </span>
                          </div>
                        </div>
                        {isReceived ? (
                          <button
                            onClick={() => handleDownload(idx)}
                            className="bg-blue-500 text-white px-3 py-2 rounded hover:bg-blue-600 flex items-center gap-1 transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400 shrink-0"
                            aria-label={`Download ${meta.relativePath || meta.name}`}
                          >
                            <Download className="w-4 h-4" />
                            <span className="hidden sm:inline text-sm">
                              Download
                            </span>
                          </button>
                        ) : (
                          <span className="text-xs text-yellow-600 shrink-0 px-2">
                            {progressList[idx] > 0
                              ? `${Math.round(progressList[idx])}%`
                              : "Pending"}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>

              {/* Overall progress bar if not all files received */}
              {receivedFiles.filter(Boolean).length <
                (batchMetadata.length || metadataList.length) && (
                  <div className="mb-6 p-4 bg-blue-50 border border-blue-100 rounded-xl">
                    <div className="flex justify-between text-sm text-blue-800 mb-2">
                      <span className="font-bold">Transfer in progress...</span>
                      <span className="font-mono">
                        {receivedFiles.filter(Boolean).length} /{" "}
                        {batchMetadata.length || metadataList.length}
                      </span>
                    </div>
                    <div className="w-full h-3 bg-blue-100 rounded-full overflow-hidden shadow-inner">
                      <div
                        className="h-full bg-blue-600 transition-all duration-500 rounded-full shadow-sm"
                        style={{
                          width: `${(receivedFiles.filter(Boolean).length /
                            (batchMetadata.length || metadataList.length)) *
                            100
                            }%`,
                        }}
                      />
                    </div>
                  </div>
                )}

              <div className="space-y-4">
                <button
                  disabled={exporting}
                  onClick={reset}
                  className="w-full bg-white border-2 border-blue-100 py-4 rounded-xl hover:bg-blue-50 hover:border-blue-200 font-bold text-blue-700 transition-all active:scale-[0.98] transform"
                >
                  Receive More Files
                </button>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

function ScanQrSection({
  code,
  setCode,
  onConnect,
}: {
  code: string;
  setCode: (c: string) => void;
  onConnect: (scannedCode: string) => void;
}) {
  const [showScanner, setShowScanner] = useState(false);

  const handleResult = useCallback(
    (text: string) => {
      const match = text.match(/code=([A-Z0-9]{6})/i);
      const found = match ? match[1] : text.match(/[A-Z0-9]{6}/i)?.[0];

      if (found) {
        const scanned = found.toUpperCase();
        setCode(scanned);
        setShowScanner(false);
        if (scanned.length === 6) {
          onConnect(scanned);
        }
      }
    },
    [setCode, onConnect]
  );

  return (
    <div className="w-full mb-4">
      <button
        type="button"
        className="w-full px-4 py-3 bg-blue-100 text-blue-700 rounded-lg hover:bg-blue-200 font-semibold mb-4"
        onClick={() => setShowScanner((v) => !v)}
      >
        {showScanner ? "Close Scanner" : "Scan QR Code"}
      </button>

      {showScanner && (
        <>
          <QRScannerModal onResult={handleResult} onClose={() => setShowScanner(false)} />
          <p className="text-xs text-gray-500 mt-2 text-center">
            Point camera at QR code
          </p>
        </>
      )}
    </div>
  );
}
