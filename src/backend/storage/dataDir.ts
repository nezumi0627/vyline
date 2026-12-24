import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");
/** フォルダを組み替える前の data の場所。 */
export const OLD_DATA_DIR = join(REPO_ROOT, "Vyline", "backend", "data");

const hasFiles = (dir: string) => existsSync(dir) && readdirSync(dir).length > 0;
const hasData = (base: string) => hasFiles(join(base, "data")) || hasFiles(join(base, "storage"));

/**
 * data と storage を置くフォルダ。以前の場所 (`Vyline/backend`) にデータがあれば、移さずに使い続ける。
 * vyl (packages/cli) と packages/protocol の persist.ts にも同じ判定がある。
 */
export function defaultBaseDir(root: string): string {
  const old = join(root, "Vyline", "backend");
  return hasData(old) ? old : root;
}

const DEFAULT_BASE_DIR = defaultBaseDir(REPO_ROOT);
export const DEFAULT_STORAGE_DIR = join(DEFAULT_BASE_DIR, "storage");
/** 以前の場所を使っていて、ルートの data にも DB がある。 */
export const HAS_UNUSED_DATA =
  DEFAULT_BASE_DIR !== REPO_ROOT && existsSync(join(REPO_ROOT, "data", "vyline.sqlite"));

/** Backend の永続データディレクトリ。`VYLINE_DATA_DIR` で上書きできる。 */
export function getDataDir(): string {
  return process.env.VYLINE_DATA_DIR ?? join(DEFAULT_BASE_DIR, "data");
}
