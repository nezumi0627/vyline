// production build の chunk サイズ表 (raw / gzip) を出す。
// docs/performance.md の「初期 chunk の gzip サイズを前回値と比較する」ための道具。
// Usage: bun run build && bun run perf:bundle [distDir]
import { readdir, readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { extname, join } from "node:path";

const distDir = process.argv[2] ?? "src/desktop/dist";
const assetsDir = join(distDir, "assets");
const names = (await readdir(assetsDir)).filter((n) => [".js", ".css"].includes(extname(n)));
// index.html が直接参照する ＝ 初期ロード対象。それ以外は遅延 chunk。
const html = await readFile(join(distDir, "index.html"), "utf8").catch(() => "");
const initialNames = new Set([...html.matchAll(/assets\/([\w.-]+\.(?:js|css))/g)].map((m) => m[1]));
const rows: { name: string; raw: number; gzip: number; initial: boolean }[] = [];
let totalRaw = 0;
let totalGzip = 0;
let initialRaw = 0;
let initialGzip = 0;
for (const name of names) {
  const buf = await readFile(join(assetsDir, name));
  const gzip = gzipSync(buf).length;
  const initial = initialNames.has(name);
  rows.push({ name, raw: buf.length, gzip, initial });
  totalRaw += buf.length;
  totalGzip += gzip;
  if (initial) {
    initialRaw += buf.length;
    initialGzip += gzip;
  }
}
rows.sort((a, b) => b.gzip - a.gzip);
const kb = (n: number) => `${(n / 1024).toFixed(2)} kB`;
for (const row of rows)
  console.log(
    `${row.name}\traw ${kb(row.raw)}\tgzip ${kb(row.gzip)}${row.initial ? "\tinitial" : ""}`,
  );
console.log(`INITIAL\traw ${kb(initialRaw)}\tgzip ${kb(initialGzip)}`);
console.log(`TOTAL\traw ${kb(totalRaw)}\tgzip ${kb(totalGzip)}`);
