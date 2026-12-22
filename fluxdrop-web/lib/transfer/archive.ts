import { makeZip } from "client-zip";
import type { FileMetadata } from "./FileTransfer";

type Paths = Pick<FileMetadata, "name" | "relativePath">;

export function archiveStream(
  files: readonly (Blob | null)[],
  metadata: readonly (Paths | null)[],
  progress: (count: number) => void,
  signal: AbortSignal,
) {
  async function* entries() {
    const used = new Set<string>();
    let count = 0;
    let last = performance.now();
    for (const [index, input] of files.entries()) {
      if (!input) continue;
      signal.throwIfAborted();
      const meta = metadata[index];
      const path = (meta?.relativePath || meta?.name || "").replaceAll("\\", "/");
      if (path.split("/").some(part => !part || part === "." || part === ".." || /[:\0]/.test(part))) {
        throw new Error("A filename cannot be saved safely in the archive.");
      }
      let name = path;
      let suffix = 2;
      const dot = path.lastIndexOf(".");
      const end = dot > path.lastIndexOf("/") + 1 ? dot : path.length;
      while (used.has(name)) name = path.slice(0, end) + " (" + suffix++ + ")" + path.slice(end);
      used.add(name);
      yield { name, input };
      count++;
      if (performance.now() - last >= 200) {
        progress(count);
        await new Promise(resolve => setTimeout(resolve, 0));
        last = performance.now();
      }
    }
    progress(count);
  }

  // Coalesce tiny ZIP headers and directory records into bounded disk writes.
  let block = new Uint8Array(1024 * 1024);
  let offset = 0;
  return makeZip(entries()).pipeThrough(new TransformStream<Uint8Array, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      for (let i = 0; i < chunk.length;) {
        const size = Math.min(block.length - offset, chunk.length - i);
        block.set(chunk.subarray(i, i + size), offset);
        i += size;
        offset += size;
        if (offset === block.length) {
          controller.enqueue(block);
          block = new Uint8Array(block.length);
          offset = 0;
        }
      }
    },
    flush(controller) {
      if (offset) controller.enqueue(block.subarray(0, offset));
    },
  }));
}
