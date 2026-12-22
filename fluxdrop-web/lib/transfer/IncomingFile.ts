// Keep a small batch in RAM. Larger transfers use origin-private temporary files.
export const MEMORY_LIMIT = 64 * 1024 ** 2;
export const ZIP_LIMIT = 128 * 1024 ** 2;

// A tab can close before React runs cleanup. Only remove leftovers when
// no other tab holds the corresponding file open for transfer or download.
export async function clearAbandonedFiles() {
  if (!navigator.storage?.getDirectory || !navigator.locks) return;
  const root = await navigator.storage.getDirectory();
  const directory = await root.getDirectoryHandle("fluxdrop", { create: true });
  const entries = directory as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> };
  if (!entries.keys) return;
  for await (const name of entries.keys()) {
    if (!name.startsWith("transfer-")) continue;
    await navigator.locks.request(name, { ifAvailable: true }, async lock => {
      if (lock) await directory.removeEntry(name).catch(() => {});
    });
  }
}

export class IncomingFile {
  private parts = new Map<number, ArrayBuffer>();
  private directory?: FileSystemDirectoryHandle;
  private handle?: FileSystemFileHandle;
  private release?: () => void;
  private writer?: FileSystemWritableFileStream;

  constructor(private size: number, private stride: number) {}

  async openDisk() {
    if (!navigator.storage?.getDirectory) {
      throw new Error("Large transfers need browser file storage. Use a recent browser over HTTPS.");
    }
    const { quota, usage } = await navigator.storage.estimate?.() ?? {};
    if (quota !== undefined && usage !== undefined && quota - usage < this.size) {
      throw new Error("Not enough browser storage. Free up space and try again.");
    }
    const root = await navigator.storage.getDirectory();
    this.directory = await root.getDirectoryHandle("fluxdrop", { create: true });
    const name = "transfer-" + crypto.randomUUID();
    if (navigator.locks) {
      await new Promise<void>((resolve, reject) => {
        void navigator.locks.request(name, () => new Promise<void>(release => {
          this.release = release;
          resolve();
        })).catch(reject);
      });
    }
    this.handle = await this.directory.getFileHandle(name, { create: true });
    this.writer = await this.handle.createWritable();
  }

  async write(index: number, bytes: ArrayBuffer) {
    const position = index * this.stride;
    if (!Number.isSafeInteger(index) || index < 0 || position >= this.size ||
        bytes.byteLength !== Math.min(this.stride, this.size - position)) {
      throw new Error("Unexpected file chunk size or position.");
    }
    if (this.writer) {
      await this.writer.write({ type: "write", position, data: bytes });
    } else {
      this.parts.set(index, bytes);
    }
  }

  async finish(type: string) {
    if (this.writer && this.handle) {
      await this.writer.close();
      this.writer = undefined;
      return this.handle.getFile();
    }
    const blob = new Blob(Array.from({ length: this.parts.size }, (_, i) => this.parts.get(i)!), { type });
    this.parts.clear();
    return blob;
  }

  async dispose() {
    this.parts.clear();
    await this.writer?.abort().catch(() => {});
    if (this.handle) await this.directory?.removeEntry(this.handle.name).catch(() => {});
    this.release?.();
  }
}
