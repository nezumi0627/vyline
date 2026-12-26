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
import { Hono, type Context, type Next } from "hono";
import { validator } from "hono/validator";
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
import { jsonBody } from "./jsonBody.js";
import { isLanAccessActive } from "./lanSubdeviceAuth.js";
import { clearRegisteredAccountCaches } from "../service/lineService/cache.js";
import {
  describeWindowsLineTokenInventory,
  inspectWindowsLineTokens,
  type WindowsLineTokenInventory,
} from "../service/windowsLineTokenService.js";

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
    return c.json({ ok: false, error: "too many login attempts, try again later" }, 429);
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

export const authRouter = new Hono()
  .use(authLoginRateLimit)
  // GET /auth/windows-line-tokens — LINE for Windows のメモリ上の候補を安全に一覧化
  .get("/windows-line-tokens", async (c) => {
    if (process.platform !== "win32") {
      return c.json({ ok: false, error: "Windows only" }, 400);
    }
    try {
      pruneWindowsTokenScans();
      const inventory = await inspectWindowsLineTokens();
      const scanId = randomUUID();
      windowsTokenScans.set(scanId, {
        inventory,
        expiresAt: Date.now() + WINDOWS_TOKEN_SCAN_TTL_MS,
      });
      return c.json({
        ok: true,
        scanId,
        scannedAt: new Date().toISOString(),
        tokens: describeWindowsLineTokenInventory(inventory),
      });
    } catch (err) {
      log.warn(
        { err: err instanceof Error ? err.message : "scanner failed" },
        "Windows LINE token scan failed",
      );
      return c.json({ ok: false, error: "Windows LINE token scan failed" }, 500);
    }
  })
  .post(
    "/windows-line-tokens/import",
    jsonBody<{ accountId: string; scanId: string; candidateIndex: number }>(),
    async (c) => {
      const body = await c.req.json<{
        accountId?: unknown;
        scanId?: unknown;
        candidateIndex?: unknown;
      }>();
      const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
      const scanId = typeof body.scanId === "string" ? body.scanId.trim() : "";
      const candidateIndex =
        typeof body.candidateIndex === "number" ? body.candidateIndex : Number.NaN;
      if (!accountId || accountId.length > 100 || !scanId || !Number.isInteger(candidateIndex)) {
        return c.json({ ok: false, error: "invalid import request" }, 400);
      }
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
        return c.json({ ok: false, error: "usable access token not found" }, 400);
      }
      try {
        await loginWithAuthToken(accountId, candidate.token, "DESKTOPWIN");
        await saveToken(accountId, candidate.token, { deviceMode: "DESKTOPWIN" });
        const pair = scan.inventory.pairs.find((item) => item.access === candidate);
        if (pair?.refresh) {
          await saveRefreshToken(accountId, pair.refresh.token, pair.refresh.expiresAt);
        }
        windowsTokenScans.delete(scanId);
        return c.json({ ok: true, accountId, pairedRefreshSaved: Boolean(pair?.refresh) });
      } catch (err) {
        log.warn(
          { accountId, err: err instanceof Error ? err.message : "import failed" },
          "Windows LINE token import failed",
        );
        return c.json({ ok: false, error: "Windows LINE token import failed" }, 400);
      }
    },
  )
  // POST /auth/login/email
  .post(
    "/login/email",
    jsonBody<{ accountId: string; email: string; password: string }>(),
    async (c) => {
      const body = await c.req.json<{
        accountId: string;
        email: string;
        password: string;
      }>();

      if (!body.accountId || !body.email || !body.password) {
        return c.json({ ok: false, error: "accountId, email, password required" }, 400);
      }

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

      return c.json({
        ok: true,
        message: "メールログインを開始しました。PIN が表示されたら LINE 端末に入力してください。",
        accountId: body.accountId,
      });
    },
  )
  .get("/login/email/:id", (c) => {
    pruneEmailLoginState();
    const accountId = c.req.param("id");
    const state = emailLoginState.get(accountId) ?? {
      status: "idle" as EmailLoginStatus,
      pincode: null,
      error: null,
    };

    return c.json({
      ok: true,
      status: state.status,
      pincode: state.pincode,
      error: state.error,
    });
  })
  // POST /auth/login/qr
  .post("/login/qr", jsonBody<{ accountId: string }>(), async (c) => {
    const body = await c.req.json<{ accountId: string }>();
    if (!body.accountId) {
      return c.json({ ok: false, error: "accountId required" }, 400);
    }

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

    return c.json({
      ok: true,
      message: "QR login started — poll GET /auth/login/qr/:id for URL",
      accountId: body.accountId,
    });
  })
  // GET /auth/login/qr/:id
  .get("/login/qr/:id", (c) => {
    const accountId = c.req.param("id");
    const { url, expired, pincode, inProgress, error } = getQrState(accountId);

    if (expired) {
      return c.json({ ok: true, status: "expired" as const, qrUrl: null, pincode: null });
    }

    if (error && !inProgress) {
      return c.json({
        ok: true,
        status: "failed" as const,
        qrUrl: null,
        pincode: null,
        error: "QRログインに失敗しました。もう一度お試しください。",
      });
    }

    if (url) {
      return c.json({ ok: true, status: "pending" as const, qrUrl: url, pincode });
    }

    // ログイン処理中だが URL 未着
    if (inProgress) {
      return c.json({ ok: true, status: "waiting" as const, qrUrl: null, pincode });
    }

    const loggedIn = listAccounts().includes(accountId) && getLoggedInAt(accountId) !== null;
    // メモリにセッション無し → ホットリロード等で QR が消えた
    // フロントが「表示中だった QR」を失ったと分かるよう idle を返す
    return c.json({
      ok: true,
      status: loggedIn ? ("completed" as const) : ("idle" as const),
      qrUrl: null,
      pincode: null,
    });
  })
  // POST /auth/content/qr
  .post("/content/qr", jsonBody<{ accountId: string }>(), async (c) => {
    const body = await c.req.json<{ accountId: string }>();
    if (!body.accountId) {
      return c.json({ ok: false, error: "accountId required" }, 400);
    }

    loginContentWithQRCode(body.accountId, (url) => {
      log.info({ accountId: body.accountId, urlReady: Boolean(url) }, "content QR URL ready");
    })
      .then(() => log.info({ accountId: body.accountId }, "content QR login completed"))
      .catch((err: unknown) =>
        log.error({ accountId: body.accountId, err }, "content QR login failed"),
      );

    return c.json({
      ok: true,
      message: "Content QR login started — poll GET /auth/content/qr/:id",
      accountId: body.accountId,
    });
  })
  .get("/content/qr/:id", (c) => {
    const accountId = c.req.param("id");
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
    return c.json({
      ok: true,
      status,
      qrUrl: state.url,
      pincode: state.pincode,
    });
  })
  // POST /auth/restore
  .post("/restore", jsonBody<{ accountId: string }>(), async (c) => {
    const body = await c.req.json<{ accountId: string }>();
    if (!body.accountId) {
      return c.json({ ok: false, error: "accountId required" }, 400);
    }

    try {
      await loginWithToken(body.accountId);
      return c.json({ ok: true, accountId: body.accountId });
    } catch (err) {
      if (isLineSessionInvalidError(err)) {
        await markSessionReauthRequired(body.accountId, err);
        return c.json(
          {
            ok: false,
            code: "REAUTH_REQUIRED",
            error: SESSION_REAUTH_MESSAGE,
          },
          401,
        );
      }
      log.error({ accountId: body.accountId, err }, "restore failed");
      return c.json({ ok: false, error: "internal server error" }, 500);
    }
  })
  // POST /auth/login/token
  .post(
    "/login/token",
    jsonBody<{
      accountId: string;
      authToken: string;
      deviceMode?: "IOS" | "IOSIPAD" | "ANDROIDSECONDARY" | "DESKTOPWIN" | "DESKTOPMAC" | undefined;
    }>(),
    async (c) => {
      const body = await c.req.json<{
        accountId: string;
        authToken: string;
        deviceMode?: string;
      }>();
      if (!body.accountId || !body.authToken) {
        return c.json({ ok: false, error: "accountId and authToken required" }, 400);
      }

      try {
        const deviceMode = body.deviceMode?.trim().toUpperCase();
        const allowedDeviceModes = new Set([
          "IOS",
          "IOSIPAD",
          "ANDROIDSECONDARY",
          "DESKTOPWIN",
          "DESKTOPMAC",
        ]);
        if (deviceMode && !allowedDeviceModes.has(deviceMode)) {
          return c.json({ ok: false, error: "invalid deviceMode" }, 400);
        }
        await loginWithAuthToken(body.accountId, body.authToken, deviceMode);

        // トークンを保存（次回から restore で復元可能）
        const { saveToken } = await import("../storage/tokenStore.js");
        await saveToken(body.accountId, body.authToken, deviceMode ? { deviceMode } : {});

        log.info({ accountId: body.accountId }, "token login success");
        return c.json({ ok: true, accountId: body.accountId });
      } catch (err) {
        log.error({ accountId: body.accountId, err }, "token login failed");
        return c.json({ ok: false, error: "internal server error" }, 500);
      }
    },
  )
  // POST /auth/switch/:id
  .post("/switch/:id", async (c) => {
    const accountId = c.req.param("id");
    if (!accountId) {
      return c.json({ ok: false, error: "accountId required" }, 400);
    }

    const active = listAccounts();
    if (active.includes(accountId)) {
      return c.json({ ok: true, accountId, restored: false });
    }

    const tokens = await loadTokens();
    if (!tokens[accountId]) {
      return c.json({ ok: false, error: "account not found" }, 404);
    }

    try {
      await loginWithToken(accountId);
      return c.json({ ok: true, accountId, restored: true });
    } catch (err) {
      if (isLineSessionInvalidError(err)) {
        await markSessionReauthRequired(accountId, err);
        return c.json(
          {
            ok: false,
            code: "REAUTH_REQUIRED",
            error: SESSION_REAUTH_MESSAGE,
          },
          401,
        );
      }
      log.error({ accountId, err }, "switch restore failed");
      return c.json({ ok: false, error: "internal server error" }, 500);
    }
  })
  // GET /auth/accounts
  .get("/accounts", async (c) => {
    await waitForSessionRestore();
    const active = listAccounts();
    const saved = await loadTokens();
    const sessions = await listSavedSessions();
    const scope = await subdeviceListScope(c);
    if (scope === undefined) {
      return c.json({
        ok: true,
        active,
        saved: Object.keys(saved),
        sessions,
      });
    }
    const own = (id: string) => scope !== null && id === scope;
    return c.json({
      ok: true,
      active: active.filter(own),
      saved: Object.keys(saved).filter(own),
      sessions: sessions.filter((s) => own(s.accountId)),
    });
  })
  // GET /auth/token/:id — 現在の authToken 取得（PCローカルのみ）
  .get("/token/:id", async (c) => {
    if (c.req.header("x-vyline-local-request") !== "1") {
      return c.json({ ok: false, error: "local request required" }, 403);
    }
    const accountId = c.req.param("id");
    const token = getAuthToken(accountId);
    if (!token) {
      return c.json({ ok: false, error: "not logged in" }, 401);
    }
    return c.json({ ok: true, token });
  })
  // GET /auth/sessions — 保存済みセッション詳細
  .get("/sessions", async (c) => {
    const active = new Set(listAccounts());
    const scope = await subdeviceListScope(c);
    const sessions = (await listSavedSessions())
      .filter((s) => scope === undefined || (scope !== null && s.accountId === scope))
      .map((s) => ({
        ...s,
        active: active.has(s.accountId),
      }));
    return c.json({ ok: true, sessions });
  })
  // POST /auth/logout/:id — この端末のセッションだけ終了
  // 通常のログアウトでは保存済み資格情報を残し、次回のアカウント切替・復元に使えるようにする。
  .post("/logout/:id", async (c) => {
    const accountId = c.req.param("id");
    await removeClient(accountId);
    return c.json({ ok: true, accountId });
  })
  // DELETE /auth/sessions/:id — 保存セッションのみ削除（ライブクライアントは維持）
  // logout=1 のときのみ removeClient を呼ぶが、揮発キャッシュ (復号済み平文を含む) は
  // logout の有無にかかわらず解放する (L11)。資格情報を消したアカウントの平文が
  // プロセス存続中メモリに残らないようにする。
  .delete(
    "/sessions/:id",
    validator("query", (query): { logout?: string } => query),
    async (c) => {
      const accountId = c.req.param("id");
      const alsoLogout = c.req.query("logout") === "1" || c.req.query("logout") === "true";
      if (alsoLogout) await removeClient(accountId);
      clearRegisteredAccountCaches(accountId);
      emailLoginState.delete(accountId);
      await deleteAccountCredentials(accountId);
      return c.json({ ok: true, accountId });
    },
  )
  // DELETE /auth/accounts/:id
  .delete("/accounts/:id", async (c) => {
    const accountId = c.req.param("id");
    await removeClient(accountId);
    emailLoginState.delete(accountId);
    await deleteAccountCredentials(accountId);
    return c.json({ ok: true, accountId });
  });
