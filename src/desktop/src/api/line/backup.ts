/**
 * api/line/backup.ts — api.line の iOS/Android バックアップ・VylineBackup。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import type { InferRequestType, InferResponseType } from "hono/client";
import { encodeParams, rpc, rpcJson, uploadBinary } from "../http.js";
import type { backupRouter } from "../../../../backend/api/line/backup.js";

const line = rpc<typeof backupRouter>("/line")[":accountId"];
const { backup, restore } = line;
const chunked = restore["android-backup"].chunked;
const upload = chunked[":uploadId"];

async function uploadAndroidBackup(
  accountId: string,
  file: File,
  includeMedia = false,
  onProgress?: (uploadedBytes: number, totalBytes: number) => void,
) {
  const init = await rpcJson(
    chunked.$post({
      param: encodeParams({ accountId }),
      json: { sourceName: file.name || "naver_line", includeMedia, expectedBytes: file.size },
    }),
  );
  if (!init.ok) {
    throw new Error(init.error);
  }

  const chunkSize = Math.min(768 * 1024, Math.max(64 * 1024, Number(init.chunkSize)));
  let index = 0;
  for (let offset = 0; offset < file.size; offset += chunkSize, index += 1) {
    const end = Math.min(file.size, offset + chunkSize);
    const chunk = file.slice(offset, end);
    let lastError: unknown = null;
    let uploaded = false;
    for (let attempt = 1; attempt <= 3 && !uploaded; attempt += 1) {
      try {
        const response = await uploadBinary<
          InferResponseType<(typeof upload.chunks)[":index"]["$post"]>
        >(
          `/line/${encodeURIComponent(accountId)}/restore/android-backup/chunked/${encodeURIComponent(init.uploadId)}/chunks/${index}`,
          chunk,
        );
        if (!response.ok) {
          throw new Error(response.error ?? `chunk ${index} の送信に失敗しました`);
        }
        onProgress?.(response.receivedBytes ?? end, file.size);
        uploaded = true;
      } catch (error) {
        lastError = error;
        if (attempt < 3) {
          await new Promise((resolve) => window.setTimeout(resolve, attempt * 250));
        }
      }
    }
    if (!uploaded) {
      throw lastError instanceof Error
        ? lastError
        : new Error(`chunk ${index} の送信に失敗しました`);
    }
  }

  return rpcJson(
    upload.complete.$post({ param: encodeParams({ accountId, uploadId: init.uploadId }) }),
  );
}

export const lineBackup = {
  /** iOS 暗号化バックアップのデバイス一覧を取得 */
  listIosBackups: (accountId: string) =>
    rpcJson(line["ios-backups"].$get({ param: encodeParams({ accountId }) })),

  /** iOS 暗号化バックアップからの履歴復元を開始 */
  startIosBackupRestore: (accountId: string, udid: string, password: string) =>
    rpcJson(
      restore["ios-backup"].$post({ param: encodeParams({ accountId }), json: { udid, password } }),
    ),

  /** iOS バックアップ復元セッションのステータス取得 */
  getIosBackupSession: (accountId: string, sessionId: string) =>
    rpcJson(
      restore["ios-backup"][":sessionId"].$get({ param: encodeParams({ accountId, sessionId }) }),
    ),

  /** Android naver_line DB / LEINs ZIP から履歴復元を開始 */
  startAndroidBackupRestore: uploadAndroidBackup,

  /** Android DB 復元セッションのステータス取得 */
  getAndroidBackupSession: (accountId: string, sessionId: string) =>
    rpcJson(
      restore["android-backup"][":sessionId"].$get({
        param: encodeParams({ accountId, sessionId }),
      }),
    ),

  /** VylineBackup: チャット一覧 + メッセージ件数（選択 UI 用） */
  backupChats: (accountId: string) =>
    rpcJson(backup.chats.$get({ param: encodeParams({ accountId }) })),

  backupCreate: (accountId: string, json: InferRequestType<typeof backup.create.$post>["json"]) =>
    rpcJson(backup.create.$post({ param: encodeParams({ accountId }), json })),

  backupList: (accountId: string) =>
    rpcJson(backup.list.$get({ param: encodeParams({ accountId }) })),

  backupRestore: (accountId: string, json: InferRequestType<typeof backup.restore.$post>["json"]) =>
    rpcJson(backup.restore.$post({ param: encodeParams({ accountId }), json })),

  backupDelete: (accountId: string, backupId: string) =>
    rpcJson(backup[":backupId"].$delete({ param: encodeParams({ accountId, backupId }) })),

  /** チャット内容・アナウンスのタイミング付き詳細ログ（メディア対応） */
  messageLog: (accountId: string, limit?: number) =>
    rpcJson(
      line.log.$get({
        param: encodeParams({ accountId }),
        query: { limit: limit ? String(limit) : undefined },
      }),
    ),
};
