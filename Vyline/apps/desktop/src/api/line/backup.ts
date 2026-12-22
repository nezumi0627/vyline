/**
 * api/line/backup.ts — api.line の iOS/Android バックアップ・VylineBackup。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import { request, uploadAndroidBackupChunked } from "../http.js";

export const lineBackup = {
  /** iOS 暗号化バックアップのデバイス一覧を取得 */
  listIosBackups: (accountId: string) =>
    request<{
      ok: boolean;
      devices?: Array<{
        udid: string;
        name: string;
        iOSVersion: string;
        deviceType: string;
        encrypted: boolean;
        passcodeSet: boolean;
      }>;
      error?: string;
    }>("GET", `/line/${accountId}/ios-backups`),

  /** iOS 暗号化バックアップからの履歴復元を開始 */
  startIosBackupRestore: (accountId: string, udid: string, password: string) =>
    request<{
      ok: boolean;
      sessionId?: string;
      error?: string;
    }>("POST", `/line/${accountId}/restore/ios-backup`, { udid, password }),

  /** iOS バックアップ復元セッションのステータス取得 */
  getIosBackupSession: (accountId: string, sessionId: string) =>
    request<{
      ok: boolean;
      session?: {
        id: string;
        status: "pending" | "running" | "completed" | "failed";
        progress: {
          stage: string;
          current: number;
          total: number;
          message: string;
          file?: string;
        } | null;
        result: {
          deviceId: string;
          backupDate: string;
          restoredAt: string;
          extracted: { lineFiles: number; databases: number };
          parsed: { chats: number; totalMessages: number };
          restoredChatMids: string[];
          media: { restored: number; skipped: number };
        } | null;
        error: string | null;
        startedAt: number;
        completedAt: number | null;
      } | null;
      error?: string;
    }>("GET", `/line/${accountId}/restore/ios-backup/${encodeURIComponent(sessionId)}`),

  /** Android naver_line DB / LEINs ZIP から履歴復元を開始 */
  startAndroidBackupRestore: (
    accountId: string,
    file: File,
    includeMedia = false,
    onProgress?: (uploadedBytes: number, totalBytes: number) => void,
  ) => uploadAndroidBackupChunked(accountId, file, includeMedia, onProgress),

  /** Android DB 復元セッションのステータス取得 */
  getAndroidBackupSession: (accountId: string, sessionId: string) =>
    request<{
      ok: boolean;
      session?: {
        id: string;
        accountId: string;
        sourceName: string;
        includeMedia: boolean;
        status: "pending" | "running" | "completed" | "failed";
        progress: {
          stage: string;
          current: number;
          total: number;
          message: string;
          file?: string;
        } | null;
        result: {
          sourceName: string;
          sourceKind: "sqlite" | "zip";
          databaseVersion: number;
          restoredAt: string;
          parsed: {
            chats: number;
            totalMessages: number;
            reactions: number;
            unsupportedReactions: number;
          };
          restoredChatMids: string[];
          merged: {
            importedChats: number;
            skippedChats: number;
            importedMessages: number;
            skippedMessages: number;
          };
          media: { restored: number; skipped: number };
        } | null;
        error: string | null;
        startedAt: number;
        completedAt: number | null;
      } | null;
      error?: string;
    }>("GET", `/line/${accountId}/restore/android-backup/${encodeURIComponent(sessionId)}`),

  /** VylineBackup: チャット一覧 + メッセージ件数（選択 UI 用） */
  backupChats: (accountId: string) =>
    request<{
      ok: boolean;
      data?: Array<{ mid: string; name: string; messageCount: number }>;
      error?: string;
    }>("GET", `/line/${accountId}/backup/chats`),

  backupCreate: (accountId: string, opts: { chatMids?: string[]; includeMedia?: boolean }) =>
    request<{
      ok: boolean;
      summary?: {
        id: string;
        createdAt: string;
        accountId: string;
        chatCount: number;
        messageCount: number;
        mediaCount: number;
        includeMedia: boolean;
        sizeBytes: number;
      };
      error?: string;
    }>("POST", `/line/${accountId}/backup/create`, opts),

  backupList: (accountId: string) =>
    request<{
      ok: boolean;
      data?: Array<{
        id: string;
        createdAt: string;
        accountId: string;
        chatCount: number;
        messageCount: number;
        mediaCount: number;
        includeMedia: boolean;
        sizeBytes: number;
      }>;
      error?: string;
    }>("GET", `/line/${accountId}/backup/list`),

  backupRestore: (
    accountId: string,
    opts: { backupId: string; chatMids?: string[]; includeMedia?: boolean },
  ) =>
    request<{
      ok: boolean;
      restoredChats?: number;
      restoredMessages?: number;
      restoredMedia?: number;
      error?: string;
    }>("POST", `/line/${accountId}/backup/restore`, opts),

  backupDelete: (accountId: string, backupId: string) =>
    request<{ ok: boolean; error?: string }>(
      "DELETE",
      `/line/${accountId}/backup/${encodeURIComponent(backupId)}`,
    ),

  /** チャット内容・アナウンスのタイミング付き詳細ログ（メディア対応） */
  messageLog: (accountId: string, limit?: number) =>
    request<{
      ok: boolean;
      data?: Array<{
        ts: string;
        tsMillis: number;
        accountId: string;
        kind: "message" | "announcement";
        direction: "in" | "out";
        chatMid: string;
        chatName?: string;
        senderMid: string;
        senderName?: string;
        contentType: string;
        text?: string | null;
        media?: {
          contentType: string;
          mediaId?: string;
          attachmentName?: string;
          durationMillis?: number;
          fileSize?: number;
          stickerId?: string;
          packageId?: string;
        };
        locKey?: string;
      }>;
      error?: string;
    }>("GET", `/line/${accountId}/log${limit ? `?limit=${limit}` : ""}`),
};
