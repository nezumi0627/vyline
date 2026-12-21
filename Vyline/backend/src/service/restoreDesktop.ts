/**
 * service/restoreDesktop.ts
 *
 * source/desktop と backend/data の dump を再取り込みし、
 * できるだけ Desktop 由来の状態を Vyline に復元する。
 *
 * 鍵ダンプの扱い（M3）:
 * - import に成功したら、data 配下のダンプは上書き消去（シュレッド）する。
 *   鍵は SQLite（protocol_kv）へ取り込み済みのため、ダンプを残す必要はない。
 * - source/desktop 配下のダンプは調査用証跡のため自動削除しない。残す場合
 *   は 0600 に締める。もう一度 restore するには再抽出が必要。
 * - 抽出ツール自体（protocol サブモジュール）は本リポジトリ外のため、
 *   書き込み時の 0600 化は別途 protocol 側の対応が必要。
 */

import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import {
  type DesktopProfile,
  ensureValidE2EEIdentity,
  importDesktopE2EEKeys,
  loadDesktopE2EEKeyDump,
  loadSbcBackupKeyDumps,
  mergeDesktopE2EEKeyDumps,
  seedSelfPublicKeyCache,
  detectInstalledDesktop,
} from "@vyline/protocol";
import { childLogger } from "../logger.js";
import { getClient } from "../line/clientManager.js";
import { decryptRetryPoisoned } from "./lineService/e2ee.js";
import { refreshVylineProfile } from "../vyline/profileBridge.js";
import { accountFile } from "../storage/accountDirs.js";
import { writeJsonAtomic } from "../storage/safeFile.js";
import { shredFile } from "../storage/secureDelete.js";
import { getDataDir } from "../storage/dataDir.js";

const log = childLogger("service:restore-desktop");

/**
 * import 成功後にダンプを自動削除してよいか。source/desktop 配下は
 * 調査用証跡のため対象外とし、data 配下（抽出ツールの既定の置き場）のみ
 * 削除する。パスがどちらにも当てはまらない場合は削除しない。
 */
export function isDesktopKeysDumpRemovable(keysPath: string): boolean {
  const segments = keysPath.split(sep);
  if (segments.includes("source")) return false;
  const dataRoots = [
    getDataDir(),
    join(process.cwd(), "data"),
    join(process.cwd(), "Vyline", "backend", "data"),
  ];
  return dataRoots.some((root) => keysPath === root || keysPath.startsWith(`${root}${sep}`));
}

/** 既存ダンプの権限を 0600 に締める（残置する場合の露出を減らす）。 */
function tightenDumpPermissions(keysPath: string): void {
  if (process.platform === "win32") return;
  try {
    chmodSync(keysPath, 0o600);
  } catch (err) {
    log.debug({ keysPath, err }, "could not tighten desktop keys dump permissions");
  }
}

function vylineProfileCachePath(accountId: string): string {
  // Desktop profileはアカウント固有。共通ファイルだと複数アカウントの
  // 復元順序によって別アカウントのUA/ヘッダーが混ざる。
  return accountFile(accountId, "desktop-profile.json");
}

function resolveDesktopKeysPath(): string | null {
  const candidates = [
    join(process.cwd(), "source", "desktop", "e2ee", "desktop-e2ee-keys.json"),
    join(process.cwd(), "Vyline", "backend", "data", "desktop-e2ee-keys.json"),
    join(process.cwd(), "data", "desktop-e2ee-keys.json"),
    join(getDataDir(), "desktop-e2ee-keys.json"),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return candidates[0] ?? null;
}

function resolveSourceProfilePath(): string | null {
  const candidates = [
    join(process.cwd(), "source", "desktop", "profile", "cachedProfile.present.json"),
    join(process.cwd(), "source", "desktop", "profile", "cachedProfile.json"),
    join(process.cwd(), "source", "desktop", "profile", "fallbackProfile.json"),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

function resolveSbcKeysDirs(): string[] {
  return [
    join(process.cwd(), "Vyline", "data", "sbc-extract"),
    join(process.cwd(), "data", "sbc-extract"),
    join(getDataDir(), "sbc-extract"),
  ];
}

/** Desktop dump + SBC 復元鍵をマージしたダンプを読み込む（方式は従来通り storage import） */
function loadMergedKeyDump(): {
  desktopPath: string | null;
  sbcMerged: { files: number; keys: number } | null;
  dump: ReturnType<typeof loadDesktopE2EEKeyDump>;
} {
  const desktopPath = resolveDesktopKeysPath();
  const desktop = desktopPath ? loadDesktopE2EEKeyDump(desktopPath) : null;
  let sbcDump: ReturnType<typeof loadDesktopE2EEKeyDump> = null;
  let sbcFiles = 0;
  for (const dir of resolveSbcKeysDirs()) {
    const found = loadSbcBackupKeyDumps(dir);
    if (found) {
      sbcFiles += 1;
      sbcDump = sbcDump ? mergeDesktopE2EEKeyDumps(sbcDump, found) : found;
    }
  }
  if (!desktop) {
    return {
      desktopPath,
      sbcMerged: sbcDump ? { files: sbcFiles, keys: sbcDump.keys.length } : null,
      dump: sbcDump,
    };
  }
  if (!sbcDump) return { desktopPath, sbcMerged: null, dump: desktop };
  const merged = mergeDesktopE2EEKeyDumps(desktop, sbcDump);
  return {
    desktopPath,
    sbcMerged: {
      files: sbcFiles,
      keys: Math.max(0, merged.keys.length - desktop.keys.length),
    },
    dump: merged,
  };
}

function loadSourceProfile(): { path: string; profile: DesktopProfile } | null {
  const path = resolveSourceProfilePath();
  if (!path) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<DesktopProfile>;
    if (!parsed?.identity || !parsed?.defaultHeaders || !parsed?.source) return null;
    return { path, profile: parsed as DesktopProfile };
  } catch (err) {
    log.warn({ path, err }, "failed to parse source desktop profile");
    return null;
  }
}

export async function getRestoreStatus(accountId: string) {
  const client = getClient(accountId);
  if (!client) throw new Error("not logged in");

  const keysPath = resolveDesktopKeysPath();
  const mergedInfo = keysPath ? loadMergedKeyDump() : null;
  const dump = mergedInfo?.dump ?? null;
  const desktop = detectInstalledDesktop();
  const sourceProfile = loadSourceProfile();

  let mid: string | null = null;
  let serverKeyIds: number[] = [];
  let matched = 0;
  try {
    await client.base.talk.getProfile();
    mid = client.base.profile?.mid ?? null;
    const serverKeys = await client.base.talk.getE2EEPublicKeys();
    serverKeyIds = serverKeys.map((k: { keyId?: number; 2?: number }) => Number(k.keyId ?? k[2]));
    for (const keyId of serverKeyIds) {
      const raw = await client.base.storage.get(`e2eeKeys:${keyId}`);
      if (raw && typeof raw === "string") matched += 1;
    }
  } catch (err) {
    log.warn({ accountId, err }, "restore status probe failed");
  }

  return {
    accountId,
    mid,
    desktopInstalled: Boolean(desktop?.version),
    desktopVersion: desktop?.version ?? null,
    sourceDesktopDumpDir: join(process.cwd(), "source", "desktop"),
    keysFile: keysPath,
    keysFileExists: Boolean(keysPath && existsSync(keysPath)),
    dumpKeyCount: dump?.keys?.length ?? 0,
    dumpExtractedAt: dump?.extractedAt ?? null,
    sbcMerged: mergedInfo?.sbcMerged ?? null,
    sourceProfilePath: sourceProfile?.path ?? null,
    sourceProfileExists: Boolean(sourceProfile),
    serverKeyCount: serverKeyIds.length,
    localMatchedServerKeys: matched,
  };
}

export async function restoreFromDesktop(accountId: string) {
  const client = getClient(accountId);
  if (!client) throw new Error("not logged in");

  const keysPath = resolveDesktopKeysPath();
  if (!keysPath || !existsSync(keysPath)) {
    throw new Error(
      "desktop-e2ee-keys.json が見つかりません。source/desktop/e2ee/ か Vyline/backend/data/ に dump を置いてください。",
    );
  }
  // 残置する場合の露出を減らす。import 成功後の削除は後段で行う。
  tightenDumpPermissions(keysPath);

  // Desktop dump + SBC 復元鍵 (sbc-keys-*.json) をマージして import
  const merged = loadMergedKeyDump();
  const dump = merged.dump;
  if (!dump?.keys?.length) {
    throw new Error("desktop-e2ee-keys.json に有効な鍵がありません");
  }

  const restoredProfile = loadSourceProfile();
  let restoredProfileCachePath: string | null = null;
  if (restoredProfile) {
    restoredProfileCachePath = vylineProfileCachePath(accountId);
    await writeJsonAtomic(restoredProfileCachePath, restoredProfile.profile);
  }

  // Desktop プロファイル再スキャン（UA / X-Line-Application）
  let profileRefresh: unknown = null;
  try {
    profileRefresh = await refreshVylineProfile();
  } catch (err) {
    log.warn({ err }, "vyline profile refresh failed (continuing)");
  }

  const imported = await importDesktopE2EEKeys(client, dump);
  if (imported.imported > 0) {
    // 取り込んだ鍵で復号できるようになるため、復号リトライのポイズンを消す。
    // 消さないと TTL（10分）が切れるまで、復元後も未復号のままになる。
    decryptRetryPoisoned.clearAccount(accountId);
  }
  const seeded = await seedSelfPublicKeyCache(client);
  const identity = await ensureValidE2EEIdentity(client, { forceNewSenderKey: false });

  // import 成功（＝鍵が SQLite へ取り込み済み＋identity 検証済み）の場合のみ、
  // data 配下のダンプを上書き消去する。失敗時は再試行のため残す。
  // source/desktop 配下の証跡は削除しない。
  let keysFileRemoved = false;
  if (isDesktopKeysDumpRemovable(keysPath)) {
    keysFileRemoved = shredFile(keysPath);
    if (!keysFileRemoved) {
      log.warn({ keysPath }, "desktop keys dump import succeeded but shred failed; file remains");
    }
  }

  log.info(
    {
      accountId,
      imported: imported.imported,
      skipped: imported.skipped,
      seeded,
      identity,
      keysFileRemoved,
    },
    "desktop restore completed",
  );

  return {
    keysPath,
    keysFileRemoved,
    imported: imported.imported,
    skipped: imported.skipped,
    keyIds: imported.keyIds,
    sbcMerged: merged.sbcMerged,
    totalKeys: dump.keys.length,
    seededPublicKeys: seeded,
    identity,
    restoredProfilePath: restoredProfile?.path ?? null,
    restoredProfileCachePath,
    profileRefresh,
    hint: "チャットを開き直すと、復元できた履歴が復号表示されます。まだ失敗する分は鍵世代が dump に無い可能性があります。",
  };
}
