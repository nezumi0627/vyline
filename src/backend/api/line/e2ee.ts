/**
 * api/line/e2ee.ts — BFF (/api/line) ルート: E2EE ピア鍵・自己鍵ステータス
 *
 * api/line.ts が lineRouter にまとめる。
 */

import { Hono } from "hono";
import {
  requireClient,
  getPeerKeyStatusForAccount,
  acceptPeerKeyChangeForAccount,
  getSelfKeyStatusForAccount,
  recheckSelfKeyForAccount,
} from "../../service/lineService.js";
import { jsonBody } from "../jsonBody.js";
import { handleError } from "./shared.js";

// 画面から送る値の型
type PeerKeyAccept = { mid: string; expectedNewFingerprint?: string | undefined };

export const e2eeRouter = new Hono()
  // ─── GET /line/:accountId/e2ee/peer-key/:mid ───────
  // 相手の TOFU ピン留め公開鍵＋最新の鍵変更記録 (H2)。受信側で検出した
  // 鍵変更の警告バナー表示に使う。LINE RPC は行わず storage のみ読む。
  .get("/:accountId/e2ee/peer-key/:mid", async (c) => {
    const accountId = c.req.param("accountId");
    const mid = c.req.param("mid");
    try {
      const status = await getPeerKeyStatusForAccount(accountId, mid);
      return c.json({ ok: true, ...status });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/e2ee/peer-key/accept ───────
  // ユーザー確認後の新鍵受け入れ。{ mid, expectedNewFingerprint? }
  // expectedNewFingerprint 付きの場合はサーバから改めて negotiate し、
  // 確認したフィンガープリントと一致する場合のみピンを更新する。
  // 省略した場合は記録済みの変更を確認済みにするだけ。
  .post("/:accountId/e2ee/peer-key/accept", jsonBody<PeerKeyAccept>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      mid?: string;
      expectedNewFingerprint?: string;
    }>();
    if (!body.mid) {
      return c.json({ ok: false, error: "mid required" }, 400);
    }
    try {
      const status = await acceptPeerKeyChangeForAccount(
        accountId,
        body.mid,
        body.expectedNewFingerprint,
      );
      return c.json({ ok: true, ...status });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/e2ee/self-key ─────
  // #541 の E2EE 自己鍵イベントの現在状態。イベントはログイン時に発火するため
  // リスナーで拾えない場合があり、ここで保存鍵とサーバ鍵を再照合して補う。
  // 未ログインは 401。
  .get("/:accountId/e2ee/self-key", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const client = requireClient(accountId);
      const status = await getSelfKeyStatusForAccount(client, accountId);
      return c.json({ ok: true, ...status });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/e2ee/self-key/recheck ────
  // 自己鍵の再確認（ダイアログの [鍵の状態を再確認する]）。
  // 新規鍵の登録はしないためスマホ公式のレターシーリングを壊さない。
  .post("/:accountId/e2ee/self-key/recheck", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const client = requireClient(accountId);
      const { identity, status } = await recheckSelfKeyForAccount(client, accountId);
      return c.json({ ok: true, identity, ...status });
    } catch (err) {
      return handleError(err, c);
    }
  });
