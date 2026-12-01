#!/usr/bin/env node
// production build の chunk サイズ表 (raw / gzip) を出す。
// docs/performance.md の「初期 chunk の gzip サイズを前回値と比較する」ための道具。
// Usage: bun run build && bun run perf:bundle [distDir]
import { readdir, readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { extname, join } from "node:path";

const distDir = process.argv[2] ?? "dist";
const assetsDir = join(distDir, "assets");
const names = (await readdir(assetsDir)).filter((n) => [".js", ".css"].includes(extname(n)));
const rows = [];
let totalRaw = 0;
let totalGzip = 0;
for (const name of names) {
  const buf = await readFile(join(assetsDir, name));
  const gzip = gzipSync(buf).length;
  rows.push({ name, raw: buf.length, gzip });
  totalRaw += buf.length;
  totalGzip += gzip;
}
rows.sort((a, b) => b.gzip - a.gzip);
const kb = (n) => `${(n / 1024).toFixed(2)} kB`;
for (const row of rows) console.log(`${row.name}\traw ${kb(row.raw)}\tgzip ${kb(row.gzip)}`);
console.log(`TOTAL\traw ${kb(totalRaw)}\tgzip ${kb(totalGzip)}`);
