// @vitest-environment node
import { it, expect, vi, afterEach } from "vitest";
import { open, mkdtemp, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileTransferSender, FileTransferReceiver, CHUNK_SIZE } from "../lib/transfer/FileTransfer";

afterEach(() => vi.unstubAllGlobals());

function pair() {
  vi.stubGlobal("window", { crypto });
  const receiver = new FileTransferReceiver();
  const sender = new FileTransferSender(data => {
    void receiver.handleMessage(data instanceof ArrayBuffer ? data : data.buffer as ArrayBuffer);
    return true;
  }, () => 0);
  receiver.setSendData(data => {
    sender.handleMessage(data instanceof ArrayBuffer ? data : data.buffer as ArrayBuffer);
    return true;
  });
  return { sender, receiver };
}

it("reports unavailable large-file storage to both peers", async () => {
  const { sender, receiver } = pair();
  const errors: string[] = [];
  sender.onError = receiver.onError = error => errors.push(error.message);
  const file = { name: "large", size: 5 * 1024 ** 3, slice: () => new Blob([new Uint8Array(CHUNK_SIZE)]) } as File;
  await sender.startBatchTransfer([file]);
  await vi.waitFor(() => expect(errors).toHaveLength(2));
  expect(errors.join(" ")).toContain("storage");
});

// The opt-in run needs 5 GiB free. Substitute Node disk I/O for the browser
// file handle and loop back RTC frames, keeping real encryption and ACKs.
it("streams encrypted slices to disk in order before confirming success", async () => {
  const size = process.env.FLUXDROP_STRESS ? 5 * 1024 ** 3 : 65 * 1024 ** 2 + 13;
  const dir = await mkdtemp(join(tmpdir(), "fluxdrop-"));
  const path = join(dir, "received");
  const disk = await open(path, "wx+");
  let written = 0;
  let closed = false;
  const writer = {
    async write({ position, data }: { position: number; data: ArrayBuffer }) {
      if (position !== written || new Uint8Array(data)[0] !== (position / CHUNK_SIZE) % 256)
        throw new Error("Unexpected data or offset");
      written += (await disk.write(new Uint8Array(data), 0, data.byteLength, position)).bytesWritten;
    },
    async close() { await disk.sync(); closed = true; },
    async abort() {},
  };
  const directory = {
    getFileHandle: () => ({
      createWritable: () => writer,
      getFile: async () => ({ size: (await disk.stat()).size }),
    }),
    removeEntry: async () => {},
  };
  vi.stubGlobal("navigator", { onLine: true, storage: {
    estimate: () => ({}),
    getDirectory: () => ({ getDirectoryHandle: () => directory }),
  } });
  const { sender, receiver } = pair();
  const file = {
    name: "generated.bin", size, type: "application/octet-stream",
    slice(start: number, end: number) {
      if (end - start > CHUNK_SIZE) throw new Error("Oversized read");
      return new Blob([new Uint8Array(Math.min(size, end) - start).fill(start / CHUNK_SIZE)]);
    },
  } as File;
  try {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    sender.setEncryptionKey(key);
    receiver.setDecryptionKey(key);
    const done = new Promise<void>((resolve, reject) => {
      sender.onError = receiver.onError = reject;
      sender.onComplete = () => closed ? resolve() : reject(new Error("Early completion"));
    });
    await Promise.all([sender.startBatchTransfer([file]), done]);
    expect(written).toBe(size);
  } finally {
    sender.cancel();
    receiver.reset();
    await disk.close();
    await unlink(path);
    await rmdir(dir);
  }
}, 240_000);

it("stops reading after one unacknowledged window and exits on cancellation", async () => {
  vi.stubGlobal("window", { crypto });
  let reads = 0;
  const file = {
    name: "slow.bin", size: 5 * 1024 ** 3,
    slice() {
      reads++;
      return new Blob([new Uint8Array(CHUNK_SIZE)]);
    },
  } as File;
  const sender = new FileTransferSender(() => true, () => 0);
  const sending = sender.startBatchTransfer([file]);
  try {
    await vi.waitFor(() => expect(reads).toBe(64));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(reads).toBe(64);
  } finally {
    sender.cancel();
    await sending;
  }
});

it("delivers small and empty files in the same batch", async () => {
  const { sender, receiver } = pair();
  const outputs: Blob[] = [];
  receiver.onComplete = blob => outputs.push(blob);
  const done = new Promise<void>((resolve, reject) => {
    sender.onComplete = resolve;
    sender.onError = receiver.onError = reject;
  });
  try {
    await sender.startBatchTransfer([new File([], "empty"), new File(["hello"], "small")]);
    await done;
    expect(await Promise.all(outputs.map(blob => blob.text()))).toEqual(["", "hello"]);
  } finally {
    sender.cancel();
    receiver.reset();
  }
});

it("keeps a large folder manifest within the RTC frame limit", async () => {
  vi.stubGlobal("window", { crypto });
  const receiver = new FileTransferReceiver();
  const frames: number[] = [];
  let count = 0;
  const sender = new FileTransferSender(data => {
    frames.push(data.byteLength);
    void receiver.handleMessage(data instanceof ArrayBuffer ? data : data.buffer as ArrayBuffer);
    return true;
  }, () => 0);
  receiver.onBatchMetadata = batch => {
    count = batch.files.length;
    sender.cancel();
  };
  const files = Array.from({ length: 5000 }, (_, i) => new File([], "folder/file-" + i));
  await sender.startBatchTransfer(files);
  expect(count).toBe(files.length);
  expect(frames.length).toBeGreaterThan(1);
  expect(Math.max(...frames)).toBeLessThan(65536);
  receiver.reset();
});

it("resumes at the receiver's first unwritten chunk and reconciles a lost final receipt", async () => {
  vi.stubGlobal("window", { crypto });
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const contents = new Uint8Array(CHUNK_SIZE * 4 + 37);
  contents.forEach((_, i) => { contents[i] = i % 251; });
  const files = [new File(["first"], "a"), new File([contents], "b")];
  const receiver = new FileTransferReceiver();
  receiver.setDecryptionKey(key);
  const saved: Blob[] = [];
  const frames: number[][] = [];
  let attempt = 0;
  const wire = (data: ArrayBuffer | Uint8Array) => data instanceof ArrayBuffer ? data : data.buffer as ArrayBuffer;
  const makeSender = () => {
    const sender = new FileTransferSender(data => {
      const frame = wire(data);
      const length = new DataView(frame).getUint32(0, true);
      const header = JSON.parse(new TextDecoder().decode(frame.slice(4, length + 4)));
      if (header.type === "chunk" && attempt) frames.push([header.fileIndex, header.chunkIndex]);
      if (!attempt && header.fileIndex === 1 && header.chunkIndex === 2) {
        sender.cancel();
        return false;
      }
      void receiver.handleMessage(frame);
      return true;
    }, () => 0);
    sender.setEncryptionKey(key);
    receiver.setSendData(data => {
      if (!attempt) sender.handleMessage(wire(data));
      return true;
    });
    return sender;
  };
  receiver.onComplete = file => saved.push(file);
  let sender = makeSender();
  try {
    await sender.startBatchTransfer(files);
    await vi.waitFor(() => expect(sender.getSentChunkBitmap()).toEqual([true, true, false, false, false]));
    const point = await receiver.checkpoint();
    expect(point).toMatchObject({ fileIndex: 1, active: true, nextChunk: 2 });
    attempt++;
    sender = makeSender();
    await sender.resume(files, point);
    const last = await receiver.checkpoint();
    expect(last.fileIndex).toBe(2);
    sender.cancel();
    sender = makeSender();
    sender.onComplete = vi.fn();
    await sender.resume(files, last);
    expect(sender.onComplete).toHaveBeenCalledOnce();
    expect(frames).toEqual([[1, 2], [1, 3], [1, 4]]);
    expect(saved).toHaveLength(2);
    expect(Buffer.from(await saved[1].arrayBuffer()).equals(Buffer.from(contents))).toBe(true);
  } finally {
    sender.cancel();
    receiver.reset();
  }
});

it("discards incomplete manifest pages before replay", async () => {
  vi.stubGlobal("window", { crypto });
  const receiver = new FileTransferReceiver();
  const files = Array.from({ length: 1200 }, (_, i) => new File([], "file-" + i));
  const sender = new FileTransferSender(data => {
    void receiver.handleMessage(data instanceof ArrayBuffer ? data : data.buffer as ArrayBuffer);
    sender.cancel();
    return true;
  }, () => 0);
  await sender.startBatchTransfer(files);
  const point = await receiver.checkpoint();
  expect(point.manifestReady).toBe(false);
  const next = new FileTransferSender(data => {
    void receiver.handleMessage(data instanceof ArrayBuffer ? data : data.buffer as ArrayBuffer);
    return true;
  }, () => 0);
  let count = 0;
  receiver.onBatchMetadata = batch => { count = batch.files.length; next.cancel(); };
  await next.resume(files, point);
  expect(count).toBe(files.length);
  receiver.reset();
});
