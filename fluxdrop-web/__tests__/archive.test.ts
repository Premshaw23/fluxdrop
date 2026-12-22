// @vitest-environment node
import { expect, it } from "vitest";
import JSZip from "jszip";
import { archiveStream } from "../lib/transfer/archive";

it("keeps folder paths, duplicate names, empty files and bytes across disk blocks", async () => {
  const large = new Uint8Array(2 ** 20 + 5).fill(42);
  const files = [new Blob([large]), new Blob(), new Blob(["last"])];
  const names = ["a/data.bin", "b/data.bin", "a/data.bin"];
  const stream = archiveStream(files, names.map(relativePath => ({ name: "data.bin", relativePath })),
    () => {}, new AbortController().signal);
  const zip = await JSZip.loadAsync(await new Response(stream).arrayBuffer(), { checkCRC32: true });
  expect(Object.keys(zip.files)).toEqual(["a/data.bin", "b/data.bin", "a/data (2).bin"]);
  expect((await zip.files["a/data.bin"].async("uint8array")).length).toBe(large.length);
  expect(await zip.files["a/data (2).bin"].async("string")).toBe("last");
});

it("rejects paths outside the archive", async () => {
  const stream = archiveStream([new Blob()], [{ name: "../outside" }], () => {}, new AbortController().signal);
  await expect(new Response(stream).blob()).rejects.toThrow();
});
