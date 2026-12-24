/**
 * lineService/contacts/batch.ts — プロフィール・連絡先: 連絡先バッチ取得。
 *
 * lineService/contacts.ts から挙動を変えずに切り出したもの。
 */

import type { LineProfile } from "@vyline/types";
import { AuthService } from "../../../auth/mod.js";
import {
  vylineGetProfiles,
  vylineProfileNeedsRefresh,
  vylinePutProfiles,
} from "../../../storage/vylineCache.js";
import { log, mapWithConcurrency, requireClient, withTimeout } from "../runtime.js";
import { lineProfileFromVyline, mapContactV3Like } from "./shared.js";
import type { ContactV3Like } from "./shared.js";
import {
  CONTACT_BATCH_CHUNK,
  CONTACT_BATCH_CONCURRENCY,
  CONTACT_INDIVIDUAL_TIMEOUT_MS,
  CONTACT_RPC_TIMEOUT_MS,
  contactProfileCache,
} from "./cache.js";
import { resolveUserContactV3Like } from "./contactProfile.js";

export async function fetchContactsBatch(
  accountId: string,
  mids: string[],
): Promise<Map<string, LineProfile>> {
  // Refresh token before making contact requests to ensure it's valid
  await AuthService.tryRefreshToken(accountId);

  const unique = [...new Set(mids.filter((m) => m.startsWith("u")))];
  const out = new Map<string, LineProfile>();
  if (unique.length === 0) return out;

  const cached = await vylineGetProfiles(accountId, unique);
  const needRpc: string[] = [];
  for (const mid of unique) {
    const c = cached.get(mid);
    if (c && !vylineProfileNeedsRefresh(c)) {
      out.set(mid, lineProfileFromVyline(c));
    } else if (c) {
      // stale でも名前があるなら先に載せる（RPC 失敗時のフォールバック）
      out.set(mid, lineProfileFromVyline(c));
      needRpc.push(mid);
    } else {
      needRpc.push(mid);
    }
  }

  if (needRpc.length === 0) return out;

  const client = requireClient(accountId);
  const CHUNK = Math.max(4, Math.min(CONTACT_BATCH_CHUNK, 20));
  const CONCURRENCY = Math.max(1, Math.min(CONTACT_BATCH_CONCURRENCY, 8));
  const toPut: Array<{
    mid: string;
    displayName: string;
    thumbnailUrl?: string;
    statusMessage?: string;
  }> = [];

  const recordMapped = (mapped: LineProfile): void => {
    if (!mapped.mid) return;
    out.set(mapped.mid, mapped);
    const put: {
      mid: string;
      displayName: string;
      thumbnailUrl?: string;
      statusMessage?: string;
    } = { mid: mapped.mid, displayName: mapped.displayName };
    if (mapped.thumbnailUrl) put.thumbnailUrl = mapped.thumbnailUrl;
    if (mapped.statusMessage) put.statusMessage = mapped.statusMessage;
    toPut.push(put);
    contactProfileCache.set(`${accountId}:${mapped.mid}`, mapped);
  };

  const chunks: string[][] = [];
  for (let i = 0; i < needRpc.length; i += CHUNK) chunks.push(needRpc.slice(i, i + CHUNK));

  // チャンク RPC は互いに独立なので並列に投げる（逐次だとキャッシュが冷えた初回ブートストラップで数十秒待つ）。
  // 失敗したチャンクの個別フォールバックは同じタスク列の末尾へ積む: 空いたレーンが他チャンクの終了を
  // 待たず即拾い（全部のチャンク完了を待つと 8s タイムアウト分だけ表示が遅れる）、かつ同時実行数は
  // レーン数に制限されたまま（ワーカー内で即実行すると chunk 倍に膨らむ）。push はレーンのループ内で
  // 起きるので、そのレーン自身が続けて拾い、積まれたタスクが取り残されることはない。
  type RpcTask = { kind: "chunk"; mids: string[] } | { kind: "single"; mid: string };
  const tasks: RpcTask[] = chunks.map((mids) => ({ kind: "chunk", mids }));

  const runChunk = async (chunk: string[]): Promise<void> => {
    let chunkOk = false;
    try {
      const res = await withTimeout(
        client.base.relation.getContactsV3({ mids: chunk }),
        CONTACT_RPC_TIMEOUT_MS,
        "getContactsV3.batch",
      );
      for (const raw of res.responses ?? []) {
        const mapped = mapContactV3Like(
          raw as ContactV3Like,
          String((raw as ContactV3Like).targetUserMid ?? ""),
        );
        if (!mapped.mid) continue;
        chunkOk = true;
        recordMapped(mapped);
      }
    } catch (err) {
      log.debug(
        {
          accountId,
          chunk: chunk.length,
          err: err instanceof Error ? err.message : String(err),
        },
        "fetchContactsBatch chunk failed — trying individual",
      );
    }

    if (!chunkOk) {
      for (const mid of chunk) {
        if (!out.has(mid)) tasks.push({ kind: "single", mid });
      }
    }
  };

  const runIndividual = async (mid: string): Promise<void> => {
    // キャッシュから既に取得済みならスキップ
    if (out.has(mid)) return;
    try {
      const raw = await withTimeout(
        client.base.relation.getContactsV3({ mids: [mid] }),
        CONTACT_INDIVIDUAL_TIMEOUT_MS,
        "getContactsV3.individual",
      );
      const first = raw.responses?.[0] as ContactV3Like | undefined;
      if (first?.targetUserMid) {
        const mapped = mapContactV3Like(first, String(first.targetUserMid));
        if (mapped.mid) recordMapped(mapped);
      }
    } catch {
      /* individual also failed — leave as MID */
    }
  };

  // 空きレーンは即終了せず、実行中のチャンクがフォールバックを積む可能性がある間は待機する
  // （チャンク数よりレーンが多い/早く終わる場合に個別取得の並列度を落とさないため）
  let nextTask = 0;
  let chunksInFlight = 0;
  const wakeups: Array<() => void> = [];
  const broadcast = (): void => {
    const pending = wakeups.splice(0);
    for (const wake of pending) wake();
  };
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (;;) {
        if (nextTask < tasks.length) {
          const task = tasks[nextTask++]!;
          if (task.kind === "chunk") {
            chunksInFlight++;
            await runChunk(task.mids);
            chunksInFlight--;
            broadcast();
          } else {
            await runIndividual(task.mid);
          }
        } else if (chunksInFlight > 0) {
          await new Promise<void>((resolve) => wakeups.push(resolve));
        } else {
          return;
        }
      }
    }),
  );

  // getContactsV3 は有効メンバーでも 0 応答で落とすことがある（Desktop 差分）
  // → getContactsV2 / getTargetProfiles / getContact の連鎖で解決する
  const stillMissing = needRpc.filter((mid) => {
    const p = out.get(mid);
    return !p || !p.displayName || /^[ucr][0-9a-f]{32}$/i.test(p.displayName);
  });
  await mapWithConcurrency(stillMissing, CONCURRENCY, async (mid) => {
    try {
      const raw = await withTimeout(
        resolveUserContactV3Like(client, mid, { skipV3: true }),
        CONTACT_INDIVIDUAL_TIMEOUT_MS,
        "contactsFallback",
      );
      if (!raw?.targetUserMid) return;
      const mapped = mapContactV3Like(raw, mid);
      if (!mapped.mid || !mapped.displayName) return;
      recordMapped(mapped);
    } catch {
      /* fallback also failed — leave as MID */
    }
  });

  if (toPut.length) void vylinePutProfiles(accountId, toPut);
  return out;
}

/** 起動用: VylineCache 全体 */
