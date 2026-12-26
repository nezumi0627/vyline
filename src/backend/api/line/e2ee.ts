/**
 * api/line/e2ee.ts — BFF (/api/line) ルート: E2EE ピア鍵・自己鍵ステータス
 *
 * api/line.ts が lineRouter にまとめる。
 */

import {
  requireClient,
  getPeerKeyStatusForAccount,
  acceptPeerKeyChangeForAccount,
  getSelfKeyStatusForAccount,
  recheckSelfKeyForAccount,
} from "../../service/lineService.js";
import { handleError } from "./shared.js";
import {
  Account,
  createRoute,
  createRouter,
  errors,
  jsonBody,
  okWith,
  optional,
  param,
  required,
  success,
  z,
  type Result,
} from "../openapi.js";

type Recheck = Result<typeof recheckSelfKeyForAccount>;

export const e2eeRouter = createRouter()
  // ─── GET /line/:accountId/e2ee/peer-key/:mid ───────
  // 相手の TOFU ピン留め公開鍵＋最新の鍵変更記録 (H2)。受信側で検出した
  // 鍵変更の警告バナー表示に使う。LINE RPC は行わず storage のみ読む。
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/e2ee/peer-key/{mid}",
      operationId: "getPeerKeyStatus",
      summary: "相手の TOFU ピン留め公開鍵＋最新の鍵変更記録",
      description:
        "Vyline 拡張 (H2)。受信側で検出した鍵変更の警告バナー表示に使う。LINE RPC は行わず storage のみ読む。",
      tags: ["messages"],
      request: { params: Account.extend({ mid: param("相手 MID") }) },
      responses: {
        200: okWith<Result<typeof getPeerKeyStatusForAccount>>("ピン＋鍵変更記録"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const mid = c.req.param("mid");
      try {
        const status = await getPeerKeyStatusForAccount(accountId, mid);
        return success(c, { ...status });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/e2ee/peer-key/accept ───────
  // ユーザー確認後の新鍵受け入れ。{ mid, expectedNewFingerprint? }
  // expectedNewFingerprint 付きの場合はサーバから改めて negotiate し、
  // 確認したフィンガープリントと一致する場合のみピンを更新する。
  // 省略した場合は記録済みの変更を確認済みにするだけ。
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/e2ee/peer-key/accept",
      operationId: "acceptPeerKeyChange",
      summary: "ユーザー確認後の相手新鍵受け入れ",
      description:
        "Vyline 拡張 (H2)。expectedNewFingerprint 付きの場合はサーバから改めて negotiate し、確認したフィンガープリントと一致する場合のみピンを更新する。省略した場合は記録済みの変更を確認済みにするだけ。",
      tags: ["messages"],
      request: {
        params: Account,
        body: jsonBody({ mid: required(), expectedNewFingerprint: optional(z.string()) }),
      },
      responses: {
        200: okWith<Result<typeof acceptPeerKeyChangeForAccount>>("ピン＋鍵変更記録"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const status = await acceptPeerKeyChangeForAccount(
          accountId,
          body.mid,
          body.expectedNewFingerprint,
        );
        return success(c, { ...status });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/e2ee/self-key ─────
  // #541 の E2EE 自己鍵イベントの現在状態。イベントはログイン時に発火するため
  // リスナーで拾えない場合があり、ここで保存鍵とサーバ鍵を再照合して補う。
  // 未ログインは 401。
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/e2ee/self-key",
      operationId: "getSelfKeyStatus",
      summary: "E2EE 自己鍵の照合状態を取得",
      description:
        "Vyline 拡張。#541 の e2ee:keyMismatch / e2ee:keyUnverified の現在状態。保存鍵とサーバ登録鍵を再照合する。",
      tags: ["misc"],
      request: { params: Account },
      responses: {
        200: okWith<Result<typeof getSelfKeyStatusForAccount>>("自己鍵の照合状態"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const client = requireClient(accountId);
        const status = await getSelfKeyStatusForAccount(client, accountId);
        return success(c, { ...status });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/e2ee/self-key/recheck ────
  // 自己鍵の再確認（ダイアログの [鍵の状態を再確認する]）。
  // 新規鍵の登録はしないためスマホ公式のレターシーリングを壊さない。
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/e2ee/self-key/recheck",
      operationId: "recheckSelfKey",
      summary: "E2EE 自己鍵の再確認",
      description:
        "Vyline 拡張。ensureValidE2EEIdentity を再実行し（新規登録しない）、照合状態を返す。",
      tags: ["misc"],
      request: { params: Account },
      responses: {
        200: okWith<Pick<Recheck, "identity"> & Recheck["status"]>("再確認結果と照合状態"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const client = requireClient(accountId);
        const { identity, status } = await recheckSelfKeyForAccount(client, accountId);
        return success(c, { identity, ...status });
      } catch (err) {
        return handleError(err, c);
      }
    },
  );
