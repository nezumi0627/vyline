/**
 * api/debug.ts
 *
 * 開発時のみ有効なデバッグエンドポイント
 *
 * GET /debug/tokens   — 保存済みトークンの状態一覧（秘密値・パスは返さない）
 * GET /debug/accounts — アクティブアカウント一覧
 * GET /debug/health   — ヘルスチェック
 */

import { detectInstalledDesktop, ensureValidE2EEIdentity } from "@vyline-dev/protocol";
import { childLogger } from "../logger.js";
import { loadTokens } from "../storage/tokenStore.js";
import { listAccounts, getClient } from "../line/clientManager.js";
import {
  getVylineProfile,
  getVylineUpdater,
  refreshVylineProfile,
} from "../vyline/profileBridge.js";
import {
  Account,
  AccountChat,
  createRoute,
  createRouter,
  errors,
  fail,
  flag,
  integer,
  json,
  object,
  ok,
  success,
  typed,
  z,
} from "./openapi.js";

const log = childLogger("api:debug");

// 画面が使うルートだけをつなげて、型を画面と共有する。ほかのルートの型は protocol まで広がる。
export const debugRouter = createRouter()
  .openapi(
    createRoute({
      method: "get",
      path: "/health",
      operationId: "getDebugHealth",
      summary: "起動時間とメモリ・CPU の使用量",
      tags: ["debug"],
      responses: {
        200: ok("使用量", {
          uptime: z.number(),
          memory: z.object({
            rssBytes: z.number(),
            heapUsedBytes: z.number(),
            externalBytes: z.number(),
            arrayBuffersBytes: z.number(),
          }),
          cpu: z.object({ userSeconds: z.number(), systemSeconds: z.number() }),
        }),
        ...errors,
      },
    }),
    (c) => {
      const memory = process.memoryUsage();
      const cpu = process.cpuUsage();
      return success(c, {
        uptime: process.uptime(),
        memory: {
          rssBytes: memory.rss,
          heapUsedBytes: memory.heapUsed,
          externalBytes: memory.external,
          arrayBuffersBytes: memory.arrayBuffers,
        },
        cpu: {
          userSeconds: cpu.user / 1_000_000,
          systemSeconds: cpu.system / 1_000_000,
        },
      });
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/tokens",
      operationId: "listSavedTokens",
      summary: "保存済みの認証トークンの有無",
      description: "トークンの値は返さない。",
      tags: ["debug"],
      responses: {
        200: ok("アカウントごとの有無", {
          tokens: z.record(
            z.string(),
            z.object({ hasAuthToken: z.boolean(), savedAt: z.string() }),
          ),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const tokens = await loadTokens();
      // トークンの一部や保存先パスも、ログ・ブラウザ履歴・遠隔デバッグ経由で
      // 漏れると攻撃材料になるため返さない。診断に必要な存在フラグだけ残す。
      const safe = Object.fromEntries(
        Object.entries(tokens).map(([id, entry]) => [
          id,
          {
            hasAuthToken: Boolean(entry.authToken),
            savedAt: entry.savedAt,
          },
        ]),
      );
      log.debug("debug/tokens requested");
      return success(c, { tokens: safe });
    },
  );

/**
 * POST /debug/e2ee/repair/:accountId
 * Desktop 抽出鍵の取り込み + 自己 E2EE 鍵とサーバ登録鍵の整合。
 */
debugRouter.openapi(
  createRoute({
    method: "post",
    path: "/e2ee/repair/{accountId}",
    operationId: "repairE2EE",
    summary: "自分の E2EE 鍵をサーバーの鍵とそろえる",
    tags: ["debug"],
    request: {
      params: Account,
      query: object({ force: flag("新しい送信鍵を作る", ["1", "true"]) }),
    },
    responses: { 200: json("鍵の状態", z.looseObject({})), ...errors },
  }),
  async (c) => {
    const { accountId } = c.req.valid("param");
    const client = getClient(accountId);
    if (!client) return fail(c, 401, "not logged in");
    const { force } = c.req.valid("query");
    try {
      const status = await ensureValidE2EEIdentity(client, {
        forceNewSenderKey: force,
      });
      log.info({ accountId, force, ...status }, "E2EE identity repair");
      return c.json({ ...status }, 200);
    } catch (err) {
      log.error({ accountId, err }, "E2EE identity repair failed");
      return fail(c, 500, "internal server error");
    }
  },
);

/**
 * GET /debug/e2ee/status/:accountId
 * ローカルに持つ自己鍵 keyId とサーバ鍵の一覧。
 */
debugRouter.openapi(
  createRoute({
    method: "get",
    path: "/e2ee/status/{accountId}",
    operationId: "getE2EEStatus",
    summary: "手元の E2EE 鍵とサーバーの鍵を比べる",
    tags: ["debug"],
    request: { params: Account },
    responses: { 200: json("鍵の状態", z.looseObject({})), ...errors },
  }),
  async (c) => {
    const { accountId } = c.req.valid("param");
    const client = getClient(accountId);
    if (!client) return fail(c, 401, "not logged in");
    try {
      await client.base.talk.getProfile();
      const mid = client.base.profile?.mid;
      const serverKeys = await client.base.talk.getE2EEPublicKeys();
      const local: Array<{ keyId: number; match: boolean }> = [];
      for (const sk of serverKeys) {
        const keyId = Number(sk.keyId ?? (sk as { 2?: number })[2]);
        const pub = sk.keyData ?? (sk as { 4?: string | Uint8Array })[4];
        const serverPub =
          pub == null
            ? Buffer.alloc(0)
            : typeof pub === "string"
              ? Buffer.from(pub)
              : Buffer.from(pub);
        const raw = await client.base.storage.get(`e2eeKeys:${keyId}`);
        let match = false;
        if (raw && typeof raw === "string") {
          try {
            const localKey = JSON.parse(raw) as { privKey: string };
            match = client.base.e2ee.verifyE2EEKeyPair(
              Buffer.from(localKey.privKey, "base64"),
              serverPub,
            );
          } catch {
            match = false;
          }
        }
        local.push({ keyId, match });
      }
      return success(c, {
        mid,
        serverKeyIds: serverKeys.map((k) => Number(k.keyId ?? (k as { 2?: number })[2])),
        serverLatestKeyId:
          serverKeys.length > 0
            ? Math.max(...serverKeys.map((k) => Number(k.keyId ?? (k as { 2?: number })[2])))
            : null,
        local,
        midKey: mid
          ? await (async () => {
              const raw = await client.base.storage.get(`e2eeKeys:${mid}`);
              if (!raw || typeof raw !== "string") return null;
              try {
                const k = JSON.parse(raw) as { keyId: number };
                return { keyId: k.keyId };
              } catch {
                return null;
              }
            })()
          : null,
      });
    } catch (err) {
      log.error({ accountId, err }, "E2EE status failed");
      return fail(c, 500, "internal server error");
    }
  },
);

debugRouter.openapi(
  createRoute({
    method: "get",
    path: "/accounts",
    operationId: "listActiveAccounts",
    summary: "ログイン中のアカウント",
    tags: ["debug"],
    responses: { 200: ok("アカウント ID の一覧", { active: z.array(z.string()) }), ...errors },
  }),
  (c) => {
    const active = listAccounts();
    return success(c, { active });
  },
);

/**
 * GET /debug/decrypt-test/:accountId/:chatMid?limit=50
 *
 * E2EE 復号テスト。
 * - 直近メッセージを取得
 * - 各メッセージで decryptE2EEMessage を試行
 * - 失敗しても継続し、統計とサンプルを返す
 */
debugRouter.openapi(
  createRoute({
    method: "get",
    path: "/decrypt-test/{accountId}/{chatMid}",
    operationId: "testDecrypt",
    summary: "最近のメッセージを復号できるか確かめる",
    tags: ["debug"],
    request: { params: AccountChat, query: object({ limit: integer(50, "件数 (1〜200)") }) },
    responses: { 200: json("件数と一部の結果", z.looseObject({})), ...errors },
  }),
  async (c) => {
    const { accountId, chatMid } = c.req.valid("param");
    const client = getClient(accountId);
    if (!client) return fail(c, 401, "not logged in");

    const limit = Math.min(Math.max(1, c.req.valid("query").limit), 200);

    try {
      const boxes = await client.base.talk.getMessageBoxes({
        messageBoxListRequest: {},
      });
      const box = boxes.messageBoxes.find((b) => b.id === chatMid);
      if (!box) {
        return success(c, {
          accountId,
          chatMid,
          limit,
          error: "message box not found",
          stats: { total: 0, e2ee: 0, decrypted: 0, failed: 0, plain: 0 },
          samples: [],
        });
      }

      const rawMessages = await client.base.talk.getPreviousMessagesV2WithRequest({
        request: {
          messageBoxId: box.id,
          endMessageId: box.lastDeliveredMessageId,
          messagesCount: limit,
        },
      });

      try {
        await ensureValidE2EEIdentity(client);
      } catch {
        /* ignore */
      }
      try {
        const { prepareGroupKeysForMessages, ensureGroupKeyById, groupKeyIdFromMessage } =
          await import("@vyline-dev/protocol");
        await prepareGroupKeysForMessages(client, chatMid, rawMessages as unknown[]);
        for (const msg of rawMessages) {
          const gk = groupKeyIdFromMessage(msg);
          if (gk != null) {
            await ensureGroupKeyById(client, chatMid, gk).catch(() => undefined);
          }
        }
      } catch (err) {
        log.warn({ err }, "decrypt-test group key prepare failed");
      }

      let e2ee = 0;
      let decrypted = 0;
      let failed = 0;
      let plain = 0;

      const samples: Array<{
        id: string;
        contentType: string;
        e2ee: boolean;
        decryptOk: boolean;
        textPreview: string | null;
        error?: string;
      }> = [];

      for (const msg of rawMessages) {
        const isE2EE = Boolean(msg.contentMetadata?.e2eeVersion);
        const senderKeyId = msg.chunks?.[3]
          ? Buffer.from(typeof msg.chunks[3] === "string" ? msg.chunks[3] : msg.chunks[3]).reduce(
              (acc, b) => acc * 256 + b,
              0,
            )
          : null;
        const receiverKeyId = msg.chunks?.[4]
          ? Buffer.from(typeof msg.chunks[4] === "string" ? msg.chunks[4] : msg.chunks[4]).reduce(
              (acc, b) => acc * 256 + b,
              0,
            )
          : null;
        let decryptOk = true;
        let current = msg;
        let decryptError: string | undefined;

        if (isE2EE) {
          e2ee += 1;
          try {
            msg.contentMetadata = msg.contentMetadata ?? {};
            if (!msg.chunks) throw new Error("missing chunks for e2ee message");
            current = await client.base.e2ee.decryptE2EEMessage(msg);
            decrypted += 1;
          } catch (err) {
            decryptOk = false;
            failed += 1;
            decryptError = "decrypt failed";
            log.debug(
              { accountId, chatMid, messageId: String(msg.id), err },
              "decrypt-test item failed",
            );
          }
        } else {
          plain += 1;
        }

        if (samples.length < 30) {
          const sample: {
            id: string;
            contentType: string;
            e2ee: boolean;
            senderKeyId: number | null;
            receiverKeyId: number | null;
            decryptOk: boolean;
            textPreview: string | null;
            error?: string;
          } = {
            id: String(msg.id),
            contentType: String(msg.contentType),
            e2ee: isE2EE,
            senderKeyId,
            receiverKeyId,
            decryptOk,
            textPreview: current.text ? current.text.slice(0, 80) : null,
          };
          if (decryptError) {
            sample.error = decryptError;
          }
          samples.push({
            ...sample,
          });
        }
      }

      const result = {
        ok: true,
        accountId,
        chatMid,
        limit,
        stats: {
          total: rawMessages.length,
          e2ee,
          decrypted,
          failed,
          plain,
        },
        samples,
      };

      log.info({ accountId, chatMid, stats: result.stats }, "decrypt test completed");
      return c.json(result, 200);
    } catch (err) {
      log.error({ accountId, chatMid, err }, "decrypt test failed");
      return fail(c, 500, "internal server error");
    }
  },
);

/**
 * GET  /debug/vyline/profile  — 現在の Desktop プロファイル
 * POST /debug/vyline/refresh  — LINE Desktop から強制再抽出
 */
debugRouter.openapi(
  createRoute({
    method: "get",
    path: "/vyline/profile",
    operationId: "getVylineDesktopProfile",
    summary: "使用中の LINE デスクトップ版の情報",
    tags: ["debug"],
    responses: {
      200: ok("情報", { profile: typed<ReturnType<typeof getVylineProfile>>() }),
      ...errors,
    },
  }),
  (c) => {
    try {
      const profile = getVylineProfile();
      return success(c, { profile });
    } catch (err) {
      log.error({ err }, "Vyline debug profile failed");
      return fail(c, 500, "internal server error");
    }
  },
);

debugRouter.openapi(
  createRoute({
    method: "get",
    path: "/vyline/status",
    operationId: "getVylineStatus",
    summary: "使用中とインストール済みの LINE デスクトップ版の版",
    tags: ["debug"],
    responses: { 200: json("版と識別情報", z.looseObject({})), ...errors },
  }),
  (c) => {
    try {
      const profile = getVylineProfile();
      const installed = detectInstalledDesktop();
      return success(c, {
        profileVersion: profile.identity.appVersion,
        installedVersion: installed?.version ?? null,
        method: profile.source.detectionMethod,
        userAgent: profile.identity.userAgent,
        xLineApplication: profile.identity.xLineApplication,
        exePath: installed?.exePath ?? profile.source.exePath,
        updaterReady: Boolean(getVylineUpdater()),
      });
    } catch (err) {
      log.error({ err }, "Vyline debug status failed");
      return fail(c, 500, "internal server error");
    }
  },
);

debugRouter.openapi(
  createRoute({
    method: "post",
    path: "/vyline/refresh",
    operationId: "refreshVylineProfile",
    summary: "LINE デスクトップ版の情報を読み直す",
    tags: ["debug"],
    responses: {
      200: ok("読み直した情報", { profile: typed<ReturnType<typeof getVylineProfile>>() }),
      ...errors,
    },
  }),
  async (c) => {
    try {
      const profile = await refreshVylineProfile();
      log.info({ appVersion: profile.identity.appVersion }, "Vyline profile refreshed via debug");
      return success(c, { profile });
    } catch (err) {
      log.error({ err }, "Vyline debug refresh failed");
      return fail(c, 500, "internal server error");
    }
  },
);

/** GET /debug/read-ranges/:accountId/:chatMid — getMessageReadRange 生レスポンス確認 */
debugRouter.openapi(
  createRoute({
    method: "get",
    path: "/read-ranges/{accountId}/{chatMid}",
    operationId: "getRawReadRanges",
    summary: "既読範囲の生の値",
    tags: ["debug"],
    request: { params: AccountChat },
    responses: { 200: json("既読範囲", z.looseObject({})), ...errors },
  }),
  async (c) => {
    const { accountId, chatMid } = c.req.valid("param");
    const client = getClient(accountId);
    if (!client) return fail(c, 401, "not logged in");
    try {
      const myMid = client.base.profile?.mid ?? "";
      const raw = await client.base.talk.getMessageReadRange({ chatIds: [chatMid] });
      const { fetchReadRanges, memberReadWatermarks, peerReadUpToMessageId } =
        await import("../service/lineService.js");
      const normalized = await fetchReadRanges(accountId, chatMid);
      const jsonSafe = (v: unknown) =>
        JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));
      return success(c, {
        myMid,
        raw: jsonSafe(raw),
        normalized: jsonSafe(normalized),
        peerUpTo: myMid ? peerReadUpToMessageId(normalized, chatMid, myMid) : null,
        watermarks: myMid
          ? memberReadWatermarks(normalized, chatMid, myMid).map((w) => ({
              mid: w.mid,
              upTo: w.upTo.toString(),
            }))
          : [],
      });
    } catch (err) {
      log.error({ accountId, chatMid, err }, "read-ranges debug failed");
      return fail(c, 500, "internal server error");
    }
  },
);
