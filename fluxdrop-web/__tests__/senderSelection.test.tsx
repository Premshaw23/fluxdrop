import { fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import SendPage from "@/app/send/page";

vi.mock("@/lib/signaling/SignalingClient", () => ({
  SignalingClient: class {
    connect() { return new Promise<void>(() => {}); }
    disconnect() {}
  },
}));

it.each(["image/tiff", "video/mp4", "application/zip"])(
  "selects a 3.17 GiB %s without reading or previewing it",
  type => {
    const { container } = render(<SendPage />);
    const file = new File([], "large-file", { type });
    const read = vi.fn(() => { throw new Error("Unexpected file read"); });
    Object.defineProperties(file, {
      size: { value: Math.round(3.17 * 1024 ** 3) },
      slice: { value: read },
      arrayBuffer: { value: read },
      stream: { value: read },
    });
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [file] } });
    expect(screen.getByText("3.17 GB")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Send Now/ })).toBeEnabled();
    expect(screen.queryByAltText(file.name)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  }
);

it("pages a 3.17 GiB folder without mounting thousands of previews", async () => {
  const { container } = render(<SendPage />);
  const input = container.querySelector<HTMLInputElement>("input[webkitdirectory]")!;
  const files = Array.from({ length: 5000 }, (_, i) => ({
    name: "image.jpg", type: "image/jpeg", size: 680752,
    webkitRelativePath: `photos/${i}/image.jpg`,
  }));
  fireEvent.change(input, { target: { files } });
  expect(await screen.findByText("5000 files selected")).toBeInTheDocument();
  expect(screen.getAllByLabelText("Remove file")).toHaveLength(24);
  expect(screen.queryByAltText("image.jpg")).toBeNull();
  fireEvent.click(screen.getByText("Next"));
  expect(screen.getByText("25–48 of 5000")).toBeInTheDocument();
});

it("reads every directory page on drop, including entries after the first 100", async () => {
  const { readDrop } = await import("@/lib/transfer/selection");
  const entries = Array.from({ length: 127 }, (_, i) => ({
    isFile: true,
    fullPath: "/photos/" + i,
    file: (done: (file: File) => void) => done(new File([], String(i))),
  }));
  const folder = {
    isDirectory: true,
    createReader: () => ({
      readEntries: (done: (page: typeof entries) => void) => done(entries.splice(0, 100)),
    }),
  };
  const data = { items: [{ webkitGetAsEntry: () => folder }] } as unknown as DataTransfer;
  const result = await readDrop(data, () => {});
  expect(result.length).toBe(127);
  expect(Array.from(result, file => file.webkitRelativePath)).toContain("photos/126");
});
