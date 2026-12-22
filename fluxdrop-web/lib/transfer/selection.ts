export const yieldToBrowser = () => new Promise<void>(resolve => setTimeout(resolve, 0));

// DataTransfer items must be captured synchronously during the drop event.
export async function readDrop(data: DataTransfer, report: (count: number) => void) {
  if (!data.items?.length) return data.files;
  const files: File[] = [];
  const pending: FileSystemEntry[] = [];
  for (const item of Array.from(data.items)) {
    const entry = item.webkitGetAsEntry?.();
    if (entry) pending.push(entry);
    else {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  while (pending.length) {
    const entries = pending.splice(-16);
    const results = await Promise.all(entries.map(async entry => {
      if (entry.isDirectory) {
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        while (true) {
          const page = await new Promise<FileSystemEntry[]>((resolve, reject) =>
            reader.readEntries(resolve, reject));
          if (!page.length) break;
          for (const child of page) pending.push(child);
        }
      } else if (entry.isFile) {
        const file = await new Promise<File>((resolve, reject) =>
          (entry as FileSystemFileEntry).file(resolve, reject));
        const path = entry.fullPath.replace(/^\//, "");
        if (path !== file.name) Object.defineProperty(file, "webkitRelativePath", { value: path });
        return file;
      }
    }));
    for (const file of results) if (file) files.push(file);
    if (files.length % 256 < 16) {
      report(files.length);
      await yieldToBrowser();
    }
  }
  return files;
}
