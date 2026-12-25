/**
 * storage/secureDelete.ts — 秘密を含むファイルの上書き消去（シュレッド）
 *
 * 秘密鍵ダンプ等の平文ファイルを削除する際、unlink だけではディスク上に
 * 内容が残る。可能な範囲でランダムバイトで上書きしてから unlink する。
 * 上書きはベストエフォート（失敗しても unlink は試みる）。SSD の
 * ウェアレベリング等により完全な消去は保証できないため、主防御は
 * 0600 パーミッションと早期削除である。
 */

import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  openSync,
  unlinkSync,
  writeSync,
} from "node:fs";

const MAX_SHRED_BYTES = 64 * 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;

/** 上書きしてから削除する。削除できたら true（上書き成否は問わない）。 */
export function shredFile(path: string, passes = 1): boolean {
  try {
    if (!existsSync(path)) return false;
    try {
      const fd = openSync(path, "r+");
      try {
        const bytesToOverwrite = Math.min(fstatSync(fd).size, MAX_SHRED_BYTES);
        const chunk = randomBytes(CHUNK_BYTES);
        for (let pass = 0; pass < Math.max(1, passes); pass++) {
          let offset = 0;
          while (offset < bytesToOverwrite) {
            const length = Math.min(CHUNK_BYTES, bytesToOverwrite - offset);
            writeSync(fd, chunk, 0, length, offset);
            offset += length;
          }
        }
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch {
      /* 上書き失敗時は unlink のみ試みる */
    }
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}
