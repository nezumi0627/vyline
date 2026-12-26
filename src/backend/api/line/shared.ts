import type { Context } from "hono";
import { isPeerKeyChangedError, type PeerKeyChangedError } from "@vyline-dev/protocol";
import {
  SquareDisabledError,
  SquareRoomUnavailableError,
  SquareThreadNotJoinedError,
} from "../../service/squareFeatureGate.js";
import {
  CallNotAllowedError,
  NotLoggedInError,
  ChatLockedError,
} from "../../service/lineService.js";
import { LiffNotLoggedInError } from "../../service/liffFeatures.js";
import { markSessionReauthRequired } from "../../line/clientManager.js";
import {
  extractLineErrorDetails,
  isLineSessionInvalidError,
  SESSION_REAUTH_MESSAGE,
} from "../../line/sessionErrors.js";
import type { ErrorResponse } from "../openapi.js";
import { childLogger } from "../../logger.js";
import { PlainSendConfirmRequiredError } from "../../service/lineService/e2ee.js";
import { getToken } from "../../storage/tokenStore.js";

const log = childLogger("bff:line");

type LiffError = { statusCode: number | string; statusMessage: string };

export function isLiffError(res: unknown): LiffError | null {
  if (!res || typeof res !== "object" || !("statusCode" in res) || !("statusMessage" in res)) {
    return null;
  }
  const error = res as LiffError;
  const code = error.statusCode;
  if (typeof code === "number" && code >= 400) return error;
  if (typeof code === "string" && /^(4|5)\d\d$/.test(code)) return error;
  return null;
}

export function handleError(
  err: unknown,
  c: Context<any, any, any>,
): ErrorResponse | Promise<ErrorResponse> {
  if (err instanceof PlainSendConfirmRequiredError) {
    // fail-closed: 平文フォールバックには呼び出し側の明示確認が必要。
    // フロントは reason 別の文言で確認し、OK なら allowPlain: true で再送する。
    return c.json(
      {
        ok: false,
        error: "plain send requires confirmation",
        code: err.code,
        reason: err.reason,
        plainSendRequiresConfirmation: true,
      },
      409,
    );
  }
  if (err instanceof SquareDisabledError) {
    return c.json({ ok: false, error: "OpenChat Beta is disabled", code: err.code }, 403);
  }
  if (err instanceof SquareRoomUnavailableError) {
    return c.json({ ok: false, error: "OpenChat room is not joined", code: err.code }, 404);
  }
  if (err instanceof SquareThreadNotJoinedError) {
    return c.json({ ok: false, error: "Join the thread before sending", code: err.code }, 409);
  }
  if (err && typeof err === "object" && "code" in err) {
    const code = String((err as { code?: unknown }).code ?? "");
    if (code === "PROTECTED_CONTACT_DELETE") {
      return c.json({ ok: false, error: "この友だちは保護対象のため削除できません", code }, 403);
    }
    if (code === "E2EE_PEER_KEY_INVALID") {
      return c.json(
        { ok: false, error: "相手の暗号化鍵が不正なため、送信しませんでした。", code },
        409,
      );
    }
  }
  if (
    err instanceof NotLoggedInError ||
    err instanceof LiffNotLoggedInError ||
    (err instanceof Error && (err.name === "NotLoggedInError" || err.message === "not logged in"))
  ) {
    const accountId = c.req?.param?.("accountId");
    if (!accountId) {
      return c.json({ ok: false, error: "not logged in" }, 401);
    }
    return (async () => {
      const saved = await getToken(accountId).catch(() => undefined);
      if (saved?.reauthRequired) {
        c.header?.("Cache-Control", "private, no-store");
        return c.json({ ok: false, code: "REAUTH_REQUIRED", error: SESSION_REAUTH_MESSAGE }, 401);
      }
      return c.json({ ok: false, error: "not logged in" }, 401);
    })();
  }
  if (isLineSessionInvalidError(err)) {
    return (async () => {
      const accountId = c.req?.param?.("accountId");
      if (accountId) {
        await markSessionReauthRequired(accountId, err);
      }
      c.header?.("Cache-Control", "private, no-store");
      return c.json({ ok: false, code: "REAUTH_REQUIRED", error: SESSION_REAUTH_MESSAGE }, 401);
    })();
  }
  if (err instanceof CallNotAllowedError) {
    return c.json({ ok: false, error: err.message }, 403);
  }
  if (err instanceof ChatLockedError) {
    return c.json({ ok: false, error: err.message, code: err.code }, 423);
  }
  if (isPeerKeyChangedError(err)) {
    // TOFU ピンと違う相手公開鍵 — 送信を止めた合図。平文フォールバックはしない。
    // フロントはこの 409 を受けて鍵変更ダイアログを出し、ユーザー確認後に
    // accept エンドポイントで新鍵を受け入れてから再送信する。
    const changed = err as PeerKeyChangedError;
    return c.json(
      {
        ok: false,
        error: "相手の暗号化鍵が変わりました。新しい鍵を確認してから送信してください。",
        code: "E2EE_PEER_KEY_CHANGED",
        peerKeyChange: {
          mid: changed.mid,
          oldKeyId: changed.oldKeyId,
          newKeyId: changed.newKeyId,
          oldFingerprint: changed.oldFingerprint,
          newFingerprint: changed.newFingerprint,
        },
      },
      409,
    );
  }
  const message = err instanceof Error ? err.message : String(err);
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  if (code === "INVALID_STATE" || message.includes("INVALID_STATE")) {
    return c.json(
      {
        ok: false,
        error: "通話を開始できません。相手が通話に対応していない可能性があります。",
        code: "INVALID_STATE",
      },
      400,
    );
  }
  if (code === "CREATE_GROUP_BANNED" || message.includes("CREATE_GROUP_BANNED")) {
    log.warn({ err: message }, "create group permanently banned");
    return c.json(
      {
        ok: false,
        error: "グループ作成はLINE側で制限されています。",
        code: "CREATE_GROUP_BANNED",
        createGroupBanned: true,
      },
      403,
    );
  }
  if (
    code === "MESSAGE_NOT_DESTRUCTIBLE" ||
    message.toUpperCase().includes("MESSAGE_NOT_DESTRUCTIBLE")
  ) {
    return c.json(
      {
        ok: false,
        error: "MESSAGE_NOT_DESTRUCTIBLE: message too old",
        code: "MESSAGE_NOT_DESTRUCTIBLE",
      },
      400,
    );
  }
  if (
    code === "MESSAGE_ALREADY_REVOKED" ||
    message.toUpperCase().includes("MESSAGE_ALREADY_REVOKED")
  ) {
    return c.json(
      {
        ok: false,
        error: "このメッセージはすでに送信取り消し済みです。もう一度取り消すことはできません。",
        code: "MESSAGE_ALREADY_REVOKED",
      },
      400,
    );
  }
  const details = extractLineErrorDetails(err);
  // LINE が送りすぎ・規約違反として止めた。フロントは再送ボタンを出さない。
  if (/ABUSE_BLOCK|EXCESSIVE_ACCESS/.test(`${details.code} ${message}`)) {
    log.warn({ err: message }, "line api restricted");
    return c.json(
      { ok: false, error: "LINE側で操作が制限されています。", deliveryStatus: "restricted" },
      403,
    );
  }
  const isTimeout =
    message.includes("timed out") ||
    message.includes("Timeout") ||
    (err instanceof Error && err.name === "TimeoutError");
  if (isTimeout) {
    log.debug({ err: message }, "line api timeout");
    // タイムアウトは「送れたかどうか不明」を意味する。フロントが即「失敗」と
    // 決めず履歴で結果確認できるよう、配信状態も併せて返す。
    return c.json({ ok: false, error: "timeout", timedOut: true, deliveryStatus: "unknown" }, 504);
  }
  const isNetwork = /connection|connect|ECONN|ENET|ETIMEDOUT|Unable to connect/i.test(message);
  if (isNetwork) {
    log.warn({ err }, "line api network error");
    // 接続リセット等も送信系では「届いたかどうか不明」であり得る（リクエストが
    // LINE に届いた後に切れた場合）。タイムアウトと同じく deliveryStatus を
    // 付け、フロントが即「失敗」と決めず履歴確認へ回せるようにする。
    return c.json(
      { ok: false, error: "upstream service unavailable", deliveryStatus: "unknown" },
      502,
    );
  }
  log.error(
    {
      err,
      lineCode: details.code || undefined,
      lineReason: details.reason || undefined,
    },
    "line api error",
  );
  return c.json({ ok: false, error: "internal server error" }, 500);
}
