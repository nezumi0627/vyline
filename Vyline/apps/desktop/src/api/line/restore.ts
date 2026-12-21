/**
 * api/line/restore.ts — api.line の デスクトップ復元・自己鍵。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import { request } from "../http.js";

export const lineRestore = {
  /** Desktop E2EE 鍵などから復元 */
  restoreFromDesktop: (accountId: string) =>
    request<{
      ok: boolean;
      error?: string;
      imported?: number;
      skipped?: number;
      keyIds?: number[];
      seededPublicKeys?: number;
      hint?: string;
      identity?: { ok?: boolean; reason?: string; matchedKeyIds?: number[] };
    }>("POST", `/line/${accountId}/restore/desktop`),

  getRestoreStatus: (accountId: string) =>
    request<{
      ok: boolean;
      mid?: string | null;
      desktopInstalled?: boolean;
      desktopVersion?: string | null;
      keysFile?: string | null;
      keysFileExists?: boolean;
      dumpKeyCount?: number;
      dumpExtractedAt?: string | null;
      serverKeyCount?: number;
      localMatchedServerKeys?: number;
      error?: string;
    }>("GET", `/line/${accountId}/restore/status`),

  /** E2EE 自己鍵の照合状態 (#541)。mismatch は自分の鍵がサーバと不一致。 */
  getSelfKeyStatus: (accountId: string) =>
    request<{
      ok: boolean;
      mismatches?: Array<{ keyId: number | string; reason: string }>;
      unverified?: Array<{ keyId: number | string; reason: string; at: number }>;
      serverKeyIds?: number[] | null;
      matchedKeyIds?: Array<number | string>;
      error?: string;
    }>("GET", `/line/${accountId}/e2ee/self-key`),

  /** E2EE 自己鍵の再確認。送信鍵の選び直しを行い、照合状態を返す（新規登録しない）。 */
  recheckSelfKey: (accountId: string) =>
    request<{
      ok: boolean;
      identity?: {
        ok?: boolean;
        repaired?: boolean;
        keyId?: number | null;
        matchedKeyIds?: number[];
        serverLatestKeyId?: number | null;
        reason?: string;
      };
      mismatches?: Array<{ keyId: number | string; reason: string }>;
      unverified?: Array<{ keyId: number | string; reason: string; at: number }>;
      serverKeyIds?: number[] | null;
      matchedKeyIds?: Array<number | string>;
      error?: string;
    }>("POST", `/line/${accountId}/e2ee/self-key/recheck`),

  /** Windows LINE Desktop の EDB/WAL 履歴をメモリ上で確認・復元 */
  getDesktopHistoryOptions: (accountId: string) =>
    request<{
      ok: boolean;
      supported?: boolean;
      databases?: Array<{
        id: string;
        sizeBytes: number;
        modifiedAt: string;
        walSizeBytes: number;
      }>;
      error?: string;
    }>("GET", `/line/${accountId}/restore/desktop/history`),
  restoreDesktopHistory: (
    accountId: string,
    databaseId: string,
    acceptedMemoryScan: boolean,
    confirmedSameAccount: boolean,
  ) =>
    request<{
      ok: boolean;
      importedChats?: number;
      importedMessages?: number;
      oldestCreatedTimeMs?: number | null;
      newestCreatedTimeMs?: number | null;
      wal?: {
        validFrames: number;
        committedFrames: number;
        transactions: number;
        updatedPages: number;
      };
      hint?: string;
      code?: string;
      stage?: string;
      error?: string;
    }>("POST", `/line/${accountId}/restore/desktop/history`, {
      databaseId,
      acceptedMemoryScan,
      confirmedSameAccount,
    }),
};
