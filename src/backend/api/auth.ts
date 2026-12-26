/**
 * api/auth.ts
 *
 * 認証関連エンドポイント
 *
 * POST /auth/login/email   — メールログイン開始
 * POST /auth/login/qr      — QR ログイン開始
 * GET  /auth/login/qr/:id  — QR URL ポーリング
 * POST /auth/restore        — 保存済みトークンで復元
 * POST /auth/switch/:id     — アカウント切替（未ログインなら restore）
 * GET  /auth/accounts       — ログイン中 + 保存セッション一覧
 * GET  /auth/sessions       — 保存済みセッション詳細
 * POST /auth/logout/:id     — この端末のメモリ上のセッションだけ終了
 * DELETE /auth/sessions/:id — 保存セッション削除
 * DELETE /auth/accounts/:id — アカウント削除
 */

import { randomInt, randomUUID } from "node:crypto";
import type { Context, Next } from "hono";
import { childLogger } from "../logger.js";
import {
  loginWithEmail,
  loginWithQRCode,
  loginWithToken,
  loginWithAuthToken,
  listAccounts,
  getQrState,
  getLoggedInAt,
  getAuthToken,
  getContentQrState,
  loginContentWithQRCode,
  markSessionReauthRequired,
  removeClient,
  waitForSessionRestore,
} from "../line/clientManager.js";
import { isLineSessionInvalidError, SESSION_REAUTH_MESSAGE } from "../line/sessionErrors.js";
import {
  deleteToken,
  deleteAccountProtocolData,
  loadTokens,
  listSavedSessions,
  saveRefreshToken,
  saveToken,
} from "../storage/tokenStore.js";
import { getSubdeviceSession } from "../storage/subdeviceStore.js";
import { IS_CF_ACCESS_ENABLED } from "./cfAccess.js";
import { isLanAccessActive } from "./lanSubdeviceAuth.js";
import { clearRegisteredAccountCaches } from "../service/lineService/cache.js";
import {
  describeWindowsLineTokenInventory,
  inspectWindowsLineTokens,
  type WindowsLineTokenInventory,
} from "../service/windowsLineTokenService.js";
import {
  createRoute,
  createRouter,
  errors,
  fail,
  failure,
  flag,
  jsonBody,
  object,
  ok,
  optional,
  param,
  required,
  success,
  typed,
  z,
  type Result,
} from "./openapi.js";

const log = childLogger("api:auth");

// ログイン試行のレート制限: 認証情報の総当たりを防ぐ。/v1・/mcp は
// Bearer トークン単位の制限があるが、/auth のログイン開始は未認証の
// まま叩けるため、IP 単位の制限を別に設ける。対象は認証情報を送る
// POST (メール・QR・トークンログイン、コンテンツ QR、復元) のみ。
// ステータス確認の GET はログイン試行 ID が推測不能なため対象外。
const AUTH_LOGIN_RATE_LIMIT_WINDOW_MS = 60_000;
const AUTH_LOGIN_RATE_LIMIT_MAX_ATTEMPTS = 10;
const AUTH_LOGIN_RATE_LIMIT_MAX_KEYS = 4_096;
const AUTH_LOGIN_ATTEMPT_PATH = /\/(?:login\/(?:email|qr|token)|content\/qr|restore)$/;
const authLoginRateWindows = new Map<string, { startedAt: number; count: number }>();

// cf-connecting-ip は Access の JWT を検証できた構成でだけ使う。それ以外では
// 送信側が自由に書けるため、index.ts が上書きする接続元アドレスで数える。
function authLoginClientIp(c: Context): string {
  const connectingIp = IS_CF_ACCESS_ENABLED && c.req.header("cf-connecting-ip")?.trim();
  return connectingIp || c.req.header("x-vyline-remote-address") || "unknown";
}

function pruneAuthLoginRateWindows(now: number): void {
  if (authLoginRateWindows.size <= AUTH_LOGIN_RATE_LIMIT_MAX_KEYS) return;
  for (const [key, window] of authLoginRateWindows) {
    if (now - window.startedAt >= AUTH_LOGIN_RATE_LIMIT_WINDOW_MS) {
      authLoginRateWindows.delete(key);
    }
  }
  if (authLoginRateWindows.size <= AUTH_LOGIN_RATE_LIMIT_MAX_KEYS) return;
  const oldest = [...authLoginRateWindows.entries()]
    .sort(([, left], [, right]) => left.startedAt - right.startedAt)
    .slice(0, authLoginRateWindows.size - AUTH_LOGIN_RATE_LIMIT_MAX_KEYS);
  for (const [key] of oldest) authLoginRateWindows.delete(key);
}

/** ログイン試行のレート制限ミドルウェア。超過時は 429 を返す。 */
export async function authLoginRateLimit(c: Context, next: Next): Promise<Response | undefined> {
  if (c.req.method !== "POST" || !AUTH_LOGIN_ATTEMPT_PATH.test(c.req.path)) {
    await next();
    return undefined;
  }
  const now = Date.now();
  const key = authLoginClientIp(c);
  pruneAuthLoginRateWindows(now);
  const current = authLoginRateWindows.get(key);
  if (!current || now - current.startedAt >= AUTH_LOGIN_RATE_LIMIT_WINDOW_MS) {
    authLoginRateWindows.set(key, { startedAt: now, count: 1 });
    await next();
    return undefined;
  }
  current.count += 1;
  if (current.count > AUTH_LOGIN_RATE_LIMIT_MAX_ATTEMPTS) {
    c.header(
      "Retry-After",
      String(
        Math.max(
          1,
          Math.ceil((AUTH_LOGIN_RATE_LIMIT_WINDOW_MS - (now - current.startedAt)) / 1000),
        ),
      ),
    );
    return fail(c, 429, "too many login attempts, try again later");
  }
  await next();
  return undefined;
}

/** テスト用: レート制限の状態をリセットする。 */
export function resetAuthLoginRateLimits(): void {
  authLoginRateWindows.clear();
}

type EmailLoginStatus = "idle" | "pending" | "completed" | "failed";
const EMAIL_LOGIN_STATE_TTL_MS = 10 * 60 * 1000;
type EmailLoginState = {
  status: EmailLoginStatus;
  pincode: string | null;
  error: string | null;
  expiresAt: number;
};
const emailLoginState = new Map<string, EmailLoginState>();

function pruneEmailLoginState(now = Date.now()): void {
  for (const [accountId, state] of emailLoginState) {
    if (state.expiresAt <= now) emailLoginState.delete(accountId);
  }
}

function setEmailLoginState(accountId: string, state: Omit<EmailLoginState, "expiresAt">): void {
  emailLoginState.set(accountId, { ...state, expiresAt: Date.now() + EMAIL_LOGIN_STATE_TTL_MS });
}

async function deleteAccountCredentials(accountId: string): Promise<void> {
  await Promise.all([deleteToken(accountId), deleteToken(`${accountId}:content`)]);
  // ライブクライアントが残っている場合（保存セッションだけ削除して
  // 実行中セッションは維持する DELETE /sessions/:id）は protocol_kv を
  // 残す。ライブクライアントはここからトークンをリフレッシュするため。
  // ライブがいない場合は資格情報の残骸も消す。後のログアウト時には
  // removeClient 側が保存セッション無しを検出して同様に消す。
  if (!listAccounts().includes(accountId)) {
    await deleteAccountProtocolData(accountId).catch((err) => {
      log.warn({ accountId, err }, "account protocol data could not be deleted");
    });
  }
}
const WINDOWS_TOKEN_SCAN_TTL_MS = 2 * 60 * 1000;
const windowsTokenScans = new Map<
  string,
  { inventory: WindowsLineTokenInventory; expiresAt: number }
>();

function pruneWindowsTokenScans(now = Date.now()): void {
  for (const [scanId, scan] of windowsTokenScans) {
    if (scan.expiresAt <= now) windowsTokenScans.delete(scanId);
  }
}

// 端末確認 PIN は認証情報。Math.random は予測可能なため CSPRNG を使う。
function random6DigitPin(): string {
  return String(randomInt(100000, 1000000));
}

// LANモードでサブデバイスセッションから一覧を取得する場合は、そのデバイスに
// 割り当てられたアカウント分だけに絞る (#432)。undefined は絞り込み不要
// （ローカルリクエスト / LAN無効）、null は対応するデバイスが無い（空で返す）。
async function subdeviceListScope(c: Context): Promise<string | null | undefined> {
  if (!isLanAccessActive()) return undefined;
  if (c.req.header("x-vyline-local-request") === "1") return undefined;
  const auth = c.req.header("authorization") ?? "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!bearer) return null;
  const device = await getSubdeviceSession(bearer, c.req.header("x-vyline-installation-id"));
  return device?.accountId ?? null;
}

const router = createRouter();
router.use(authLoginRateLimit);

export const authRouter = router
  // GET /auth/windows-line-tokens — LINE for Windows のメモリ上の候補を安全に一覧化
  .openapi(
    createRoute({
      method: "get",
      path: "/windows-line-tokens",
      operationId: "scanWindowsLineTokens",
      summary: "LINE for Windows のログイン情報を探す",
      description: "Windows だけで使える。トークンの値は返さない。",
      tags: ["auth"],
      responses: {
        200: ok("見つかった候補", {
          scanId: z.string(),
          scannedAt: z.string(),
          tokens: z.array(typed<ReturnType<typeof describeWindowsLineTokenInventory>[number]>()),
        }),
        ...errors,
      },
    }),
    async (c) => {
      if (process.platform !== "win32") {
        return fail(c, 400, "Windows only");
      }
      try {
        pruneWindowsTokenScans();
        const inventory = await inspectWindowsLineTokens();
        const scanId = randomUUID();
        windowsTokenScans.set(scanId, {
          inventory,
          expiresAt: Date.now() + WINDOWS_TOKEN_SCAN_TTL_MS,
        });
        return success(c, {
          scanId,
          scannedAt: new Date().toISOString(),
          tokens: describeWindowsLineTokenInventory(inventory),
        });
      } catch (err) {
        log.warn(
          { err: err instanceof Error ? err.message : "scanner failed" },
          "Windows LINE token scan failed",
        );
        return fail(c, 500, "Windows LINE token scan failed");
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/windows-line-tokens/import",
      operationId: "importWindowsLineToken",
      summary: "見つけたログイン情報でログイン",
      tags: ["auth"],
      request: {
        body: jsonBody({
          accountId: z.string().trim().min(1).max(100),
          scanId: z.string().trim().min(1),
          candidateIndex: z.int(),
        }),
      },
      responses: {
        200: ok("結果", { accountId: z.string(), pairedRefreshSaved: z.boolean() }),
        ...errors,
      },
    }),
    async (c) => {
      const body = c.req.valid("json");
      const { accountId, scanId, candidateIndex } = body;
      pruneWindowsTokenScans();
      const scan = windowsTokenScans.get(scanId);
      const candidate = scan?.inventory.candidates[candidateIndex];
      if (
        !scan ||
        !candidate ||
        candidate.kind !== "access" ||
        !candidate.expiresAt ||
        candidate.expiresAt * 1000 <= Date.now()
      ) {
        return fail(c, 400, "usable access token not found");
      }
      try {
        await loginWithAuthToken(accountId, candidate.token, "DESKTOPWIN");
        await saveToken(accountId, candidate.token, { deviceMode: "DESKTOPWIN" });
        const pair = scan.inventory.pairs.find((item) => item.access === candidate);
        if (pair?.refresh) {
          await saveRefreshToken(accountId, pair.refresh.token, pair.refresh.expiresAt);
        }
        windowsTokenScans.delete(scanId);
        return success(c, { accountId, pairedRefreshSaved: Boolean(pair?.refresh) });
      } catch (err) {
        log.warn(
          { accountId, err: err instanceof Error ? err.message : "import failed" },
          "Windows LINE token import failed",
        );
        return fail(c, 400, "Windows LINE token import failed");
      }
    },
  )
  // POST /auth/login/email
  .openapi(
    createRoute({
      method: "post",
      path: "/login/email",
      operationId: "startEmailLogin",
      summary: "メールアドレスでのログインを始める",
      description: "進み具合は `getEmailLoginState` で確かめる。",
      tags: ["auth"],
      request: {
        body: jsonBody({ accountId: required(), email: required(), password: required() }),
      },
      responses: { 200: ok("結果", { message: z.string(), accountId: z.string() }), ...errors },
    }),
    async (c) => {
      const body = c.req.valid("json");

      // E2EE 暗号化と表示 PIN は必ず同一。食い違うと decryptKeyChain が Invalid type: 0 になる
      pruneEmailLoginState();
      const pincode = random6DigitPin();
      setEmailLoginState(body.accountId, { status: "pending", pincode, error: null });

      loginWithEmail(
        body.accountId,
        body.email,
        body.password,
        (pin) => {
          setEmailLoginState(body.accountId, { status: "pending", pincode: pin, error: null });
          log.info(
            { accountId: body.accountId, pin: Boolean(pin) },
            "PINCODE REQUIRED — enter on LINE app",
          );
        },
        pincode,
      )
        .then(() => {
          const current = emailLoginState.get(body.accountId);
          setEmailLoginState(body.accountId, {
            status: "completed",
            pincode: current?.pincode ?? null,
            error: null,
          });
          log.info({ accountId: body.accountId }, "email login completed");
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          let userError = "メールログインに失敗しました。";

          if (message.includes("INVALID_IDENTITY_CREDENTIAL")) {
            userError = "メールアドレスまたはパスワードが正しくありません。";
          } else if (message.includes("REQUIRE_DEVICE_CONFIRM")) {
            userError = "LINE アプリ側で端末確認が必要です。";
          } else if (message.includes("TOO_MANY_REQUEST")) {
            userError = "試行回数が多すぎます。しばらく待って再試行してください。";
          } else if (message.includes("Invalid type")) {
            userError =
              "PIN 認証に失敗しました。表示された PIN をそのまま入力して再試行してください。";
          }

          setEmailLoginState(body.accountId, { status: "failed", pincode: null, error: userError });
          log.error({ accountId: body.accountId, err }, "email login failed");
        });

      return success(c, {
        message: "メールログインを開始しました。PIN が表示されたら LINE 端末に入力してください。",
        accountId: body.accountId,
      });
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/login/email/{id}",
      operationId: "getEmailLoginState",
      summary: "メールアドレスでのログインの進み具合",
      tags: ["auth"],
      request: { params: z.object({ id: param("Vyline アカウント ID（例: main）") }) },
      responses: {
        200: ok("状態と PIN", {
          status: z.enum(["idle", "pending", "completed", "failed"]),
          pincode: z.string().nullable(),
          error: z.string().nullable(),
        }),
        ...errors,
      },
    }),
    (c) => {
      pruneEmailLoginState();
      const accountId = c.req.valid("param").id;
      const state = emailLoginState.get(accountId) ?? {
        status: "idle" as EmailLoginStatus,
        pincode: null,
        error: null,
      };

      return success(c, { status: state.status, pincode: state.pincode, error: state.error });
    },
  )
  // POST /auth/login/qr
  .openapi(
    createRoute({
      method: "post",
      path: "/login/qr",
      operationId: "startQrLogin",
      summary: "QR コードでのログインを始める",
      description: "QR コードの URL は `getQrLoginState` で受け取る。",
      tags: ["auth"],
      request: { body: jsonBody({ accountId: required() }) },
      responses: { 200: ok("結果", { message: z.string(), accountId: z.string() }), ...errors },
    }),
    async (c) => {
      const body = c.req.valid("json");

      // 非同期でログイン開始
      loginWithQRCode(body.accountId, (url) => {
        log.info({ accountId: body.accountId, urlReady: Boolean(url) }, "QR URL ready");
      })
        .then(() => {
          log.info({ accountId: body.accountId }, "QR login completed");
        })
        .catch((err: unknown) => {
          log.error({ accountId: body.accountId, err }, "QR login failed");
        });

      return success(c, {
        message: "QR login started — poll GET /auth/login/qr/:id for URL",
        accountId: body.accountId,
      });
    },
  )
  // GET /auth/login/qr/:id
  .openapi(
    createRoute({
      method: "get",
      path: "/login/qr/{id}",
      operationId: "getQrLoginState",
      summary: "QR コードでのログインの進み具合",
      tags: ["auth"],
      request: { params: z.object({ id: param("Vyline アカウント ID（例: main）") }) },
      responses: {
        200: ok("状態と QR コードの URL", {
          status: z.enum(["idle", "waiting", "pending", "completed", "expired", "failed"]),
          qrUrl: z.string().nullable(),
          pincode: z.string().nullable(),
          error: z.string().optional(),
        }),
        ...errors,
      },
    }),
    (c) => {
      const accountId = c.req.valid("param").id;
      const { url, expired, pincode, inProgress, error } = getQrState(accountId);

      if (expired) {
        return success(c, { status: "expired" as const, qrUrl: null, pincode: null });
      }

      if (error && !inProgress) {
        return success(c, {
          status: "failed" as const,
          qrUrl: null,
          pincode: null,
          error: "QRログインに失敗しました。もう一度お試しください。",
        });
      }

      if (url) {
        return success(c, { status: "pending" as const, qrUrl: url, pincode });
      }

      // ログイン処理中だが URL 未着
      if (inProgress) {
        return success(c, { status: "waiting" as const, qrUrl: null, pincode });
      }

      const loggedIn = listAccounts().includes(accountId) && getLoggedInAt(accountId) !== null;
      // メモリにセッション無し → ホットリロード等で QR が消えた
      // フロントが「表示中だった QR」を失ったと分かるよう idle を返す
      return success(c, {
        status: loggedIn ? ("completed" as const) : ("idle" as const),
        qrUrl: null,
        pincode: null,
      });
    },
  )
  // POST /auth/content/qr
  .openapi(
    createRoute({
      method: "post",
      path: "/content/qr",
      operationId: "startContentQrLogin",
      summary: "コンテンツ用の QR コードでのログインを始める",
      description: "QR コードの URL は `getContentQrLoginState` で受け取る。",
      tags: ["auth"],
      request: { body: jsonBody({ accountId: required() }) },
      responses: { 200: ok("結果", { message: z.string(), accountId: z.string() }), ...errors },
    }),
    async (c) => {
      const body = c.req.valid("json");

      loginContentWithQRCode(body.accountId, (url) => {
        log.info({ accountId: body.accountId, urlReady: Boolean(url) }, "content QR URL ready");
      })
        .then(() => log.info({ accountId: body.accountId }, "content QR login completed"))
        .catch((err: unknown) =>
          log.error({ accountId: body.accountId, err }, "content QR login failed"),
        );

      return success(c, {
        message: "Content QR login started — poll GET /auth/content/qr/:id",
        accountId: body.accountId,
      });
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/content/qr/{id}",
      operationId: "getContentQrLoginState",
      summary: "コンテンツ用のログインの進み具合",
      tags: ["auth"],
      request: { params: z.object({ id: param("Vyline アカウント ID（例: main）") }) },
      responses: {
        200: ok("状態と QR コードの URL", {
          status: z
            .string()
            .openapi({ enum: ["idle", "waiting", "pending", "completed", "expired"] }),
          qrUrl: z.string().nullable(),
          pincode: z.string().nullable(),
        }),
        ...errors,
      },
    }),
    (c) => {
      const accountId = c.req.valid("param").id;
      const state = getContentQrState(accountId);
      const status = state.ready
        ? "completed"
        : state.expired
          ? "expired"
          : state.url
            ? "pending"
            : state.inProgress
              ? "waiting"
              : "idle";
      return success(c, { status, qrUrl: state.url, pincode: state.pincode });
    },
  )
  // POST /auth/restore
  .openapi(
    createRoute({
      method: "post",
      path: "/restore",
      operationId: "restoreSavedSession",
      summary: "保存したセッションでログイン",
      tags: ["auth"],
      request: { body: jsonBody({ accountId: required() }) },
      responses: {
        200: ok("結果", { accountId: z.string() }),
        401: failure("LINE への再ログインが必要"),
        ...errors,
      },
    }),
    async (c) => {
      const body = c.req.valid("json");

      try {
        await loginWithToken(body.accountId);
        return success(c, { accountId: body.accountId });
      } catch (err) {
        if (isLineSessionInvalidError(err)) {
          await markSessionReauthRequired(body.accountId, err);
          return fail(c, 401, SESSION_REAUTH_MESSAGE, { code: "REAUTH_REQUIRED" });
        }
        log.error({ accountId: body.accountId, err }, "restore failed");
        return fail(c, 500, "internal server error");
      }
    },
  )
  // POST /auth/login/token
  .openapi(
    createRoute({
      method: "post",
      path: "/login/token",
      operationId: "loginWithToken",
      summary: "認証トークンでログイン",
      tags: ["auth"],
      request: {
        body: jsonBody({
          accountId: required(),
          authToken: required(),
          deviceMode: optional(
            z
              .string()
              .trim()
              .toUpperCase()
              .pipe(
                z.enum(
                  ["IOS", "IOSIPAD", "ANDROIDSECONDARY", "DESKTOPWIN", "DESKTOPMAC", ""],
                  "invalid deviceMode",
                ),
              ),
          ),
        }),
      },
      responses: { 200: ok("結果", { accountId: z.string() }), ...errors },
    }),
    async (c) => {
      const body = c.req.valid("json");

      try {
        const { deviceMode } = body;
        await loginWithAuthToken(body.accountId, body.authToken, deviceMode);

        // トークンを保存（次回から restore で復元可能）
        await saveToken(body.accountId, body.authToken, deviceMode ? { deviceMode } : {});

        log.info({ accountId: body.accountId }, "token login success");
        return success(c, { accountId: body.accountId });
      } catch (err) {
        log.error({ accountId: body.accountId, err }, "token login failed");
        return fail(c, 500, "internal server error");
      }
    },
  )
  // POST /auth/switch/:id
  .openapi(
    createRoute({
      method: "post",
      path: "/switch/{id}",
      operationId: "switchAccount",
      summary: "使うアカウントを切り替える",
      description: "ログインしていなければ、保存したセッションでログインする。",
      tags: ["auth"],
      request: { params: z.object({ id: param("Vyline アカウント ID（例: main）") }) },
      responses: {
        200: ok("結果", { accountId: z.string(), restored: z.boolean() }),
        401: failure("LINE への再ログインが必要"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.valid("param").id;

      const active = listAccounts();
      if (active.includes(accountId)) {
        return success(c, { accountId, restored: false });
      }

      const tokens = await loadTokens();
      if (!tokens[accountId]) {
        return fail(c, 404, "account not found");
      }

      try {
        await loginWithToken(accountId);
        return success(c, { accountId, restored: true });
      } catch (err) {
        if (isLineSessionInvalidError(err)) {
          await markSessionReauthRequired(accountId, err);
          return fail(c, 401, SESSION_REAUTH_MESSAGE, { code: "REAUTH_REQUIRED" });
        }
        log.error({ accountId, err }, "switch restore failed");
        return fail(c, 500, "internal server error");
      }
    },
  )
  // GET /auth/accounts
  .openapi(
    createRoute({
      method: "get",
      path: "/accounts",
      operationId: "listAccounts",
      summary: "登録済みアカウント一覧",
      tags: ["session"],
      responses: {
        200: ok("アカウントの一覧", {
          active: z.array(z.string()),
          saved: z.array(z.string()),
          sessions: z.array(typed<Result<typeof listSavedSessions>[number]>()),
        }),
        ...errors,
      },
    }),
    async (c) => {
      await waitForSessionRestore();
      const active = listAccounts();
      const saved = await loadTokens();
      const sessions = await listSavedSessions();
      const scope = await subdeviceListScope(c);
      if (scope === undefined) {
        return success(c, { active, saved: Object.keys(saved), sessions });
      }
      const own = (id: string) => scope !== null && id === scope;
      return success(c, {
        active: active.filter(own),
        saved: Object.keys(saved).filter(own),
        sessions: sessions.filter((s) => own(s.accountId)),
      });
    },
  )
  // GET /auth/token/:id — 現在の authToken 取得（PCローカルのみ）
  .openapi(
    createRoute({
      method: "get",
      path: "/token/{id}",
      operationId: "getAuthToken",
      summary: "使用中の認証トークンを取得",
      description: "この PC からの要求だけに答える。",
      tags: ["auth"],
      request: { params: z.object({ id: param("Vyline アカウント ID（例: main）") }) },
      responses: { 200: ok("認証トークン", { token: z.string() }), ...errors },
    }),
    async (c) => {
      if (c.req.header("x-vyline-local-request") !== "1") {
        return fail(c, 403, "local request required");
      }
      const accountId = c.req.valid("param").id;
      const token = getAuthToken(accountId);
      if (!token) {
        return fail(c, 401, "not logged in");
      }
      return success(c, { token });
    },
  )
  // GET /auth/sessions — 保存済みセッション詳細
  .openapi(
    createRoute({
      method: "get",
      path: "/sessions",
      operationId: "listSessions",
      summary: "保存したセッションの一覧",
      tags: ["auth"],
      responses: {
        200: ok("セッションの一覧", {
          sessions:
            z.array(typed<Result<typeof listSavedSessions>[number] & { active: boolean }>()),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const active = new Set(listAccounts());
      const scope = await subdeviceListScope(c);
      const sessions = (await listSavedSessions())
        .filter((s) => scope === undefined || (scope !== null && s.accountId === scope))
        .map((s) => ({
          ...s,
          active: active.has(s.accountId),
        }));
      return success(c, { sessions });
    },
  )
  // POST /auth/logout/:id — この端末のセッションだけ終了
  // 通常のログアウトでは保存済み資格情報を残し、次回のアカウント切替・復元に使えるようにする。
  .openapi(
    createRoute({
      method: "post",
      path: "/logout/{id}",
      operationId: "logoutAccount",
      summary: "この端末のセッションを終える",
      description: "保存したセッションは残す。",
      tags: ["auth"],
      request: { params: z.object({ id: param("Vyline アカウント ID（例: main）") }) },
      responses: { 200: ok("結果", { accountId: z.string() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.valid("param").id;
      await removeClient(accountId);
      return success(c, { accountId });
    },
  )
  // DELETE /auth/sessions/:id — 保存セッションのみ削除（ライブクライアントは維持）
  // logout=1 のときのみ removeClient を呼ぶが、揮発キャッシュ (復号済み平文を含む) は
  // logout の有無にかかわらず解放する (L11)。資格情報を消したアカウントの平文が
  // プロセス存続中メモリに残らないようにする。
  .openapi(
    createRoute({
      method: "delete",
      path: "/sessions/{id}",
      operationId: "deleteSession",
      summary: "保存したセッションを消す",
      description: "ログイン中の接続は残す。",
      tags: ["auth"],
      request: {
        params: z.object({ id: param("Vyline アカウント ID（例: main）") }),
        query: object({ logout: flag("ログイン中の接続も終える", ["1", "true"]) }),
      },
      responses: { 200: ok("結果", { accountId: z.string() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.valid("param").id;
      if (c.req.valid("query").logout) await removeClient(accountId);
      clearRegisteredAccountCaches(accountId);
      emailLoginState.delete(accountId);
      await deleteAccountCredentials(accountId);
      return success(c, { accountId });
    },
  )
  // DELETE /auth/accounts/:id
  .openapi(
    createRoute({
      method: "delete",
      path: "/accounts/{id}",
      operationId: "deleteAccount",
      summary: "アカウントをこの端末から消す",
      tags: ["auth"],
      request: { params: z.object({ id: param("Vyline アカウント ID（例: main）") }) },
      responses: { 200: ok("結果", { accountId: z.string() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.valid("param").id;
      await removeClient(accountId);
      emailLoginState.delete(accountId);
      await deleteAccountCredentials(accountId);
      return success(c, { accountId });
    },
  );
