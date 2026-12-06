/**
 * lineService/opQuarantine.ts — poison operation の退避（sync カーソル停滞の回避）。
 *
 * fetchOps は処理失敗時にカーソルを進めない（ロス防止）設計だが、恒久的に失敗する
 * operation が 1 つあるとカーソルが永遠に進まず同期全体が停止する。本モジュールは
 * operation 単位の連続失敗を数え、閾値に達した op を退避 (quarantine) して残りの
 * 処理とカーソル前進を許可する。退避した op はアカウントデータ dir の
 * ops-quarantine.jsonl に追記され、後から調査できる（記録はメタデータのみで、
 * op 本体は残らないため、そのままでは再処理できない）。
 *
 * 状態は揮発（in-memory）: プロセス再起動後は閾値分だけ再試行されてから再退避される。
 * サーバー側の状態が変わって復活した op はその再試行で自然に回復する。
 */

import { appendFile, mkdir } from "node:fs/promises";
import { childLogger } from "../../logger.js";
import { accountDir, accountFile, ensureAccount } from "../../storage/accountDirs.js";
import { KeyedSet, TtlCache } from "./cache.js";

const log = childLogger("service:line");

/** 閾値の設定値をパースする。非数値・NaN は既定の 5、1 未満は 1 へクランプする */
export function parseOpsPoisonThreshold(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (!trimmed) return 5;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? Math.max(1, Math.trunc(parsed)) : 5;
}

/** 同一 op の連続失敗がこの回数に達したら退避する */
export const OPS_POISON_THRESHOLD = parseOpsPoisonThreshold(
  process.env.VYLINE_OPS_POISON_THRESHOLD,
);

export type TrackedOperation = {
  type?: string | number;
  param1?: string;
  param2?: string;
  param3?: string;
  message?: unknown;
  revision?: number | bigint;
};

/** `${accountId}:` プレフィックスで cache registry の sweepAccountKeys に乗る */
const failureCounts = new TtlCache<number>({ ttlMs: null, maxSize: 4_096 });
const quarantinedKeys = new KeyedSet();

/**
 * re-fetch されてきた同一 op を識別する安定キー。
 * revision が主キー。欠ける場合は type + params + message id の複合で区別する
 * （message 本文は含めない）。
 */
export function opKeyOf(op: TrackedOperation): string {
  const revision = op.revision != null ? String(op.revision) : "";
  const messageId =
    op.message !== null && typeof op.message === "object"
      ? String((op.message as Record<string, unknown>).id ?? "")
      : "";
  return [
    revision,
    String(op.type ?? ""),
    op.param1 ?? "",
    op.param2 ?? "",
    op.param3 ?? "",
    messageId,
  ].join("|");
}

export function isOpQuarantined(accountId: string, opKey: string): boolean {
  return quarantinedKeys.has(`${accountId}:${opKey}`);
}

/** 成功した op の失敗カウンタをリセットする（連続失敗のみを数えるため） */
export function noteOpSuccess(accountId: string, opKey: string): void {
  failureCounts.delete(`${accountId}:${opKey}`);
}

export type OpFailureVerdict = { attempts: number; quarantined: boolean };

/**
 * op の失敗を記録する。連続失敗が閾値に達したら退避し、ops-quarantine.jsonl に
 * 永続記録する。記録の書き込みに失敗した場合は退避しない（quarantined は false）。
 * 返り値の quarantined が true なら呼び出し側は op を捨てて
 * バッチを続行してよい（カーソルが進む）。false なら従来どおり throw して
 * カーソル commit を止める。
 */
export async function noteOpFailure(
  accountId: string,
  opKey: string,
  op: TrackedOperation,
  err: unknown,
): Promise<OpFailureVerdict> {
  const key = `${accountId}:${opKey}`;
  const attempts = (failureCounts.get(key) ?? 0) + 1;
  failureCounts.set(key, attempts);
  if (attempts < OPS_POISON_THRESHOLD) return { attempts, quarantined: false };
  if (!quarantinedKeys.has(key)) {
    const recorded = await writeQuarantineRecord(accountId, opKey, op, err, attempts);
    if (!recorded) {
      // 記録できていない op を退避すると、カーソル前進で二度と取得できず
      // 調査記録も残らない。退避せず false を返して呼び出し側に throw させ、
      // カーソルを止める（次のバッチで記録ごと再試行される）。
      return { attempts, quarantined: false };
    }
    quarantinedKeys.add(key);
  }
  return { attempts, quarantined: true };
}

async function writeQuarantineRecord(
  accountId: string,
  opKey: string,
  op: TrackedOperation,
  err: unknown,
  attempts: number,
): Promise<boolean> {
  try {
    ensureAccount(accountId);
    await mkdir(accountDir(accountId), { recursive: true });
    const raw =
      op.message !== null && typeof op.message === "object"
        ? (op.message as Record<string, unknown>)
        : undefined;
    const entry = {
      at: new Date().toISOString(),
      accountId,
      opKey,
      opType: String(op.type ?? ""),
      revision: op.revision != null ? String(op.revision) : null,
      param1: op.param1 ?? null,
      param2: op.param2 ?? null,
      param3: op.param3 ?? null,
      messageId: raw?.id != null ? String(raw.id) : null,
      contentType: raw?.contentType != null ? String(raw.contentType) : null,
      attempts,
      error: {
        name: err instanceof Error ? err.name : "Error",
        message: err instanceof Error ? err.message : String(err),
      },
    };
    await appendFile(
      accountFile(accountId, "ops-quarantine.jsonl"),
      `${JSON.stringify(entry)}\n`,
      "utf8",
    );
    return true;
  } catch (writeErr) {
    // 書き込み失敗は呼び出し側に返す。記録の無い退避は op の喪失になるため、
    // 呼び出し側は退避を取りやめてカーソルを止める。
    log.error({ accountId, err: writeErr }, "ops quarantine record write failed");
    return false;
  }
}
