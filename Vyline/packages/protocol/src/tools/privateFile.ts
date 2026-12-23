/**
 * 秘密鍵ダンプ等、平文の鍵素材を含むファイルの扱い。
 *
 * E2EE レビュー M3: 抽出ツールが書き出す鍵ダンプは既定のパーミッション
 * (umask 次第で 0644) で残り、import 後も放置されていた。鍵素材を含む
 * ファイルは 0600 で書き、既存ファイルも 0600 に締める。生スキャン出力
 * (`e2ee-selfchain-raw-*.txt`) はパース後に削除する。
 *
 * Windows では chmod に ACL 保証がないため best-effort とし、ユーザーの
 * プロファイル ACL に頼る (src/protocol/fileStorage.ts と同じ方針)。
 * 書き込み時の mode: 0o600 指定は Windows でも無害のため常に行う。
 */

import { chmodSync, rmSync, writeFileSync } from "node:fs";

export const PRIVATE_FILE_MODE = 0o600;

/** 0600 で書き、既存ファイルがある場合も 0600 に締める。 */
export function writePrivateFile(path: string, data: string): void {
  writeFileSync(path, data, { encoding: "utf8", mode: PRIVATE_FILE_MODE });
  tightenExistingFile(path);
}

/** 既存ファイルを 0600 に締める。無ければ何もしない。失敗は best-effort で無視する。 */
export function tightenExistingFile(path: string): void {
  if (process.platform === "win32") return;
  try {
    chmodSync(path, PRIVATE_FILE_MODE);
  } catch {
    // best-effort: 権限が変えられなくても呼び出し側の処理は続ける。
  }
}

/** ファイルを削除する。無ければ何もしない。失敗は best-effort で無視する。 */
export function removeFileBestEffort(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // best-effort: 削除できなくても呼び出し側の処理は続ける。
  }
}
