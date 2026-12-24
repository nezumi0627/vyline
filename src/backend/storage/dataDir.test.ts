import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { defaultBaseDir } from "./dataDir.js";

const REPO_ROOT = join(import.meta.dir, "../../..");
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vyline-layout-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(path: string, content = "") {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

test("以前の場所にデータがあれば使い続け、無ければリポジトリ直下を使う", () => {
  const old = join(root, "Vyline", "backend");
  expect(defaultBaseDir(root)).toBe(root);
  mkdirSync(join(old, "data"), { recursive: true });
  mkdirSync(join(root, "data", "plugins"), { recursive: true });
  expect(defaultBaseDir(root)).toBe(root);
  put("Vyline/backend/data/tokens.json");
  expect(defaultBaseDir(root)).toBe(old);
});

test("storage だけが以前の場所に残っていても使い続ける", () => {
  put("Vyline/backend/storage/saved-media/images/a.jpg");
  expect(defaultBaseDir(root)).toBe(join(root, "Vyline", "backend"));
});

test("vyl も同じ場所を見て、以前の構成の checkout も扱える", () => {
  const env = { ...process.env };
  delete env.VYLINE_DATA_DIR;
  delete env.VYLINE_STORAGE_DIR;
  const doctor = () =>
    Bun.spawnSync([process.execPath, join(REPO_ROOT, "packages/cli/src/index.ts"), "doctor"], {
      cwd: root,
      env,
    }).stdout.toString();

  put("package.json", '{"name":"vyline"}');
  put("src/backend/index.ts");
  expect(doctor()).toContain(`Data directory: ${join(root, "data")} `);
  put("Vyline/backend/src/.DS_Store");
  expect(doctor()).toContain(`Data directory: ${join(root, "data")} `);
  put("Vyline/backend/data/tokens.json");
  expect(doctor()).toContain(`Data directory: ${join(root, "Vyline", "backend", "data")} `);

  rmSync(join(root, "src"), { recursive: true });
  rmSync(join(root, "Vyline"), { recursive: true });
  put("Vyline/backend/src/index.ts");
  expect(doctor()).toContain(`Repository root: ${root}`);
  expect(doctor()).toContain(`Data directory: ${join(root, "Vyline", "backend", "data")} `);
});
