import { expect, test } from "bun:test";
import { zipEntries, zipEntryReader } from "./zip.js";

const LARGE = "0123456789".repeat(300_000);
const FILES = { "日本語/メモ.txt": "こんにちは", "empty.txt": "", "large.txt": LARGE };

async function readAll(bytes: Uint8Array<ArrayBuffer>): Promise<Record<string, string>> {
  const zip = new Blob([bytes]);
  const read = zipEntryReader(zip);
  const files: Record<string, string> = {};
  for await (const entry of zipEntries(zip)) {
    files[entry.name] = Buffer.concat(await Array.fromAsync(read(entry))).toString();
  }
  return files;
}

test.each(["deflate", "store"] as const)("reads entries written with %s", async (compress) => {
  const zip = await new Bun.Archive(FILES, { format: "zip", compress }).bytes();
  expect(await readAll(zip)).toEqual(FILES);
  // 先頭に余分なデータが付いていても読める
  expect(await readAll(new Uint8Array([...new Uint8Array(100), ...zip]))).toEqual(FILES);
});

test("reads ZIP64 sizes and positions", async () => {
  const zip = Uint8Array.fromBase64(
    "UEsDBC0AAAgAAAAAIVpqujfP//////////8FABQAYS50eHQBABAABQAAAAAAAAAFAAAAAAAAAHppcDY0UEsBAhQALQAACAAAAAAhWmq6N8///////////wUAFAAAAAAAAAAAAAAAAAAAAGEudHh0AQAQAAUAAAAAAAAABQAAAAAAAABQSwYGLAAAAAAAAAAtAC0AAAAAAAAAAAABAAAAAAAAAAEAAAAAAAAARwAAAAAAAAA8AAAAAAAAAFBLBgcAAAAAgwAAAAAAAAABAAAAUEsFBgAAAAD///////////////8AAA==",
  );
  expect(await readAll(zip)).toEqual({ "a.txt": "zip64" });
});

test("stops when an entry is larger or smaller than the directory says", async () => {
  for (const content of ["small", LARGE]) {
    const zip = await new Bun.Archive({ "a.txt": content }, { format: "zip" }).bytes();
    const view = new DataView(zip.buffer, zip.byteOffset);
    const sizeAt = view.getUint32(zip.length - 6, true) + 24;
    for (const size of [content.length - 1, content.length + 1]) {
      view.setUint32(sizeAt, size, true);
      await expect(readAll(zip)).rejects.toThrow("invalid zip archive");
    }
  }
});

test("stops when the content does not match its CRC", async () => {
  for (const content of ["small", LARGE]) {
    const zip = await new Bun.Archive(
      { "a.txt": content },
      { format: "zip", compress: "store" },
    ).bytes();
    const at = Buffer.from(zip.buffer, zip.byteOffset).indexOf(content);
    zip[at + content.length - 1]! ^= 1;
    await expect(readAll(zip)).rejects.toThrow("invalid zip archive");
  }
});

test("rejects archives that are cut off", async () => {
  const zip = await new Bun.Archive(FILES, { format: "zip" }).bytes();
  for (const length of [0, 21, zip.length >> 1, zip.length - 1]) {
    await expect(readAll(zip.slice(0, length))).rejects.toThrow("invalid zip archive");
  }
});
