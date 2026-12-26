import { cp, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildServiceWorker } from "./service-worker.ts";
import tailwind from "./tailwind.ts";

const root = join(import.meta.dir, "..");
const outdir = join(root, "dist");

await rm(outdir, { recursive: true, force: true });
const { outputs } = await Bun.build({
  entrypoints: [join(root, "index.html")],
  outdir,
  publicPath: "/",
  naming: { chunk: "assets/[name]-[hash].[ext]", asset: "assets/[name]-[hash].[ext]" },
  splitting: true,
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [tailwind],
});
await cp(join(root, "public"), outdir, { recursive: true });
await Bun.write(join(outdir, "sw.js"), await buildServiceWorker());
console.log(`${outputs.length} files -> ${outdir}`);
