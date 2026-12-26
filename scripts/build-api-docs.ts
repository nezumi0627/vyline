/**
 * scripts/build-api-docs.ts — GitHub Pages 用 API ドキュメント生成
 *
 * 出力先: <outdir>/
 *   index.html     Swagger UI（2 spec 切替）
 *   openapi.json   画面用 API (BFF) の仕様
 *   openapi.yaml   公開 REST API (/v1) の仕様
 *
 * どちらもルートの定義から作る (src/backend/api/spec.ts)。サーバーは起動しない。
 */

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const outDir = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "dist-api-docs");

// ルーターは読み込むだけで保存用のフォルダーを作るので、一時フォルダーに向ける。
const temp = await mkdtemp(join(tmpdir(), "vyline-api-docs-"));
for (const name of ["DATA", "STORAGE", "LOG", "CDN_CACHE", "ICON_CACHE"])
  process.env[`VYLINE_${name}_DIR`] = join(temp, name);
const { bffSpec, publicSpecYaml } = await import("../src/backend/api/spec.js");

await mkdir(outDir, { recursive: true });
await Bun.write(join(outDir, "openapi.json"), JSON.stringify(bffSpec(), null, 2));
await Bun.write(join(outDir, "openapi.yaml"), publicSpecYaml());
await Bun.write(
  join(outDir, "index.html"),
  `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <title>Vyline API Docs</title>
    <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
    <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js" crossorigin></script>
    <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-standalone-preset.js" crossorigin></script>
  </head>
  <body>
    <div id="swagger"></div>
    <script>
      window.onload = () =>
        SwaggerUIBundle({
          urls: [
            { name: "Public API (/v1)", url: "openapi.yaml" },
            { name: "BFF API (/api)", url: "openapi.json" },
          ],
          "urls.primaryName": "Public API (/v1)",
          dom_id: "#swagger",
          deepLinking: true,
          presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
          plugins: [SwaggerUIBundle.plugins.DownloadUrl],
          layout: "StandaloneLayout",
        });
    </script>
  </body>
</html>
`,
);
await rm(temp, { recursive: true, force: true });
console.log(`API docs generated at ${outDir}`);
