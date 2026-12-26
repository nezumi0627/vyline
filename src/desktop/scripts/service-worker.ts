import { join } from "node:path";

/** `/sw.js` を作る。URL が変わると登録済みの Service Worker を更新できないので、名前にハッシュを付けない。 */
export async function buildServiceWorker(): Promise<Blob> {
  const { outputs } = await Bun.build({
    entrypoints: [join(import.meta.dir, "../sw/sw.ts")],
    // classic script として登録しているので、import・export を残さない
    format: "iife",
    minify: true,
  });
  return outputs[0]!;
}
