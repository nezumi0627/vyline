import { tr as uiText } from "@/i18n";
import { useState, useEffect, useRef, useCallback } from "react";
import type { FormEvent } from "react";
import { navigate } from "../lib/navigation.js";
import { QRCodeSVG } from "qrcode.react";
import { useAuthStore } from "../stores/authStore.js";
import { api } from "../api/client.js";
import { useStore } from "../lib/store.js";
import { ThemeApplier } from "../components/theme-applier.js";
import { lineAvatarUrl } from "../utils/lineMedia.js";
import { getIntlLocale } from "../i18n/index.js";
import { ActionFeedback } from "../components/action-feedback.js";
import { IconArrowLeft } from "../components/icons.js";

type Tab = "email" | "qr" | "token" | "subdevice";
type QrStatus = "idle" | "waiting" | "completed";
type EmailStatus = "idle" | "pending" | "completed" | "failed";
type TokenStatus = "idle" | "pending" | "completed" | "failed";

function formatSavedAt(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString(getIntlLocale(), {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function LoginPage() {
  const setScreen = useStore((s) => s.setScreen);
  const setStoreAccountId = useStore((s) => s.setAccountId);
  const {
    loginEmail,
    loginQrStart,
    loginToken,
    loading,
    error,
    bootstrap,
    initialized,
    accounts,
    sessions,
    refreshSessions,
    restore,
    deleteSession,
    onLoginSuccess,
    pendingLoginAccountId,
    loginMode,
    setPendingLogin,
  } = useAuthStore();

  const [tab, setTab] = useState<Tab>("email");
  const [accountId, setAccountId] = useState(pendingLoginAccountId ?? "main");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailMsg, setEmailMsg] = useState("");
  const [emailStatus, setEmailStatus] = useState<EmailStatus>("idle");
  const [emailPincode, setEmailPincode] = useState<string | null>(null);
  const emailPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const emailPollInFlight = useRef(false);

  const [qrAccountId, setQrAccountId] = useState(pendingLoginAccountId ?? "main");
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [qrStatus, setQrStatus] = useState<QrStatus>("idle");
  const [qrExpired, setQrExpired] = useState(false);
  const [pincode, setPincode] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const qrPollInFlight = useRef(false);

  const [tokenAccountId, setTokenAccountId] = useState(pendingLoginAccountId ?? "main");
  const [authToken, setAuthToken] = useState("");
  const [tokenMsg, setTokenMsg] = useState("");
  const [tokenStatus, setTokenStatus] = useState<TokenStatus>("idle");
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [subdeviceUrl, setSubdeviceUrl] = useState("");
  const [subdeviceName, setSubdeviceName] = useState("");
  const [subdeviceMessage, setSubdeviceMessage] = useState<string | null>(null);
  const [subdevicePending, setSubdevicePending] = useState(false);

  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);

  // 事前選択アカウントが後から決まった場合（サイドバーから遷移）にも追従する
  useEffect(() => {
    if (pendingLoginAccountId) {
      setAccountId(pendingLoginAccountId);
      setQrAccountId(pendingLoginAccountId);
      setTokenAccountId(pendingLoginAccountId);
    }
  }, [pendingLoginAccountId]);

  const goLanding = useCallback(
    async (loggedInAccountId: string) => {
      await onLoginSuccess(loggedInAccountId);
      const showNote = useStore.getState().showUpdateNote;
      setScreen(showNote ? "hub" : "chat");
      navigate("/");
    },
    [onLoginSuccess, setScreen],
  );

  // 起動時: 保存セッション一覧を取得。既に active ならホームへ
  useEffect(() => {
    void (async () => {
      await bootstrap();
      await refreshSessions();
    })();
  }, [bootstrap, refreshSessions]);

  // 起動直後の自動遷移は「サイドバーから開いたログイン画面」では行わない
  useEffect(() => {
    if (initialized && accounts.length > 0 && loginMode === "auto") {
      const showNote = useStore.getState().showUpdateNote;
      setScreen(showNote ? "hub" : "chat");
      navigate("/", { replace: true });
    }
  }, [initialized, accounts.length, loginMode, setScreen]);

  const backToChat = () => {
    if (accounts.length === 0) return;
    setPendingLogin(null);
    setScreen("chat");
    navigate("/");
  };

  const handleRestore = async (id: string) => {
    setSessionError(null);
    setRestoringId(id);
    const res = await restore(id);
    setRestoringId(null);
    if (!res.ok) {
      setSessionError(res.error ?? "セッションの復元に失敗しました");
      await refreshSessions();
      return;
    }
    await goLanding(id);
  };

  const prepareReauth = (id: string) => {
    setPendingLogin(id);
    setAccountId(id);
    setQrAccountId(id);
    setTokenAccountId(id);
    setSessionError(null);
    setTab("qr");
  };

  const handleDeleteSession = async (id: string) => {
    setSessionError(null);
    try {
      await deleteSession(id);
      await refreshSessions();
    } catch {
      setSessionError("セッションを削除できませんでした");
    }
  };

  const handleEmailLogin = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setEmailMsg("");
    setEmailPincode(null);
    setEmailStatus("pending");
    const res = await loginEmail(accountId, email, password);
    if (!res.ok) {
      setEmailStatus("failed");
      return;
    }
    setEmailMsg("PIN が表示されたら、LINE 端末側に入力してください。");
    // 他のログイン方式のポーリングを止めて二重 goLanding を防ぐ
    if (pollRef.current) clearInterval(pollRef.current);
    if (emailPollRef.current) clearInterval(emailPollRef.current);
    emailPollInFlight.current = false;
    emailPollRef.current = setInterval(async () => {
      if (emailPollInFlight.current) return;
      emailPollInFlight.current = true;
      try {
        const polled = await api.auth.loginEmailPoll(accountId);
        if (!polled.ok) return;
        if (polled.pincode) setEmailPincode(polled.pincode);
        if (polled.status === "failed") {
          setEmailStatus("failed");
          setEmailMsg(polled.error ?? "メールログインに失敗しました。");
          if (emailPollRef.current) clearInterval(emailPollRef.current);
          return;
        }
        if (polled.status === "completed") {
          setEmailStatus("completed");
          if (emailPollRef.current) clearInterval(emailPollRef.current);
          await goLanding(accountId);
        }
      } finally {
        emailPollInFlight.current = false;
      }
    }, 1200);
  };

  const handleTokenLogin = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTokenMsg("");
    setTokenError(null);
    setTokenStatus("pending");
    const res = await loginToken(tokenAccountId, authToken);
    if (!res.ok) {
      setTokenStatus("failed");
      setTokenError(res.error ?? "トークンログインに失敗しました。");
      return;
    }
    setTokenStatus("completed");
    setTokenMsg("ログイン完了 — セッションを保存しました");
    await goLanding(tokenAccountId);
  };

  const handleSubdeviceConnect = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubdeviceMessage(null);
    setSubdevicePending(true);
    try {
      const raw = subdeviceUrl.trim();
      const url = new URL(raw);
      const pairingToken = url.searchParams.get("pairing")?.trim();
      if (url.pathname !== "/subdevice" || !pairingToken) {
        throw new Error("PC側で表示したサブデバイス用URLを入力してください。");
      }
      const info = await api.subdevices.pairingInfo(pairingToken);
      if (!info.ok) throw new Error("ペアリングURLの有効期限が切れています。");
      const platform = /iPhone|iPad|iPod/i.test(navigator.userAgent)
        ? "ios"
        : /Android/i.test(navigator.userAgent)
          ? "android"
          : "web";
      const result = await api.subdevices.complete(pairingToken, subdeviceName, platform);
      if (!result.ok) throw new Error(result.error);
      localStorage.setItem("vyline:subdevice-session", result.sessionToken);
      setStoreAccountId(result.device.accountId);
      setScreen("chat");
      navigate("/", { replace: true });
    } catch (error) {
      setSubdeviceMessage(
        error instanceof Error ? error.message : "サブデバイス接続に失敗しました。",
      );
    } finally {
      setSubdevicePending(false);
    }
  };

  const startQrLogin = useCallback(async () => {
    setQrUrl(null);
    setQrExpired(false);
    setPincode(null);
    setQrStatus("waiting");
    // 他のログイン方式のポーリングを止めて二重 goLanding を防ぐ
    if (emailPollRef.current) clearInterval(emailPollRef.current);
    if (pollRef.current) clearInterval(pollRef.current);
    qrPollInFlight.current = false;
    const start = await loginQrStart(qrAccountId);
    if (!start.ok) {
      setQrExpired(true);
      return;
    }
    pollRef.current = setInterval(async () => {
      if (qrPollInFlight.current) return;
      qrPollInFlight.current = true;
      try {
        const res = await api.auth.loginQrPoll(qrAccountId);
        if (!res.ok) return;
        if (res.status === "expired" || res.status === "idle" || res.status === "failed") {
          if (res.status === "failed") useAuthStore.setState({ error: res.error });
          setQrExpired(true);
          setPincode(null);
          if (pollRef.current) clearInterval(pollRef.current);
          return;
        }
        if (res.qrUrl) {
          setQrUrl(res.qrUrl);
          setQrExpired(false);
        }
        if (res.pincode) setPincode(res.pincode);
        if (res.status === "completed") {
          setQrStatus("completed");
          if (pollRef.current) clearInterval(pollRef.current);
          await goLanding(qrAccountId);
        }
      } finally {
        qrPollInFlight.current = false;
      }
    }, 1500);
  }, [qrAccountId, loginQrStart, goLanding]);

  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
      if (emailPollRef.current) clearInterval(emailPollRef.current);
      qrPollInFlight.current = false;
      emailPollInFlight.current = false;
    };
  }, []);

  const savedSessions = sessions.filter((s) => s.hasToken);
  const loginTabs: Tab[] = ["email", "qr", "token"];

  return (
    <>
      <ThemeApplier />
      <div className="min-h-dvh bg-[var(--vy-bg)] flex items-center justify-center px-4 py-8">
        <div className="relative w-full max-w-md rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface)] p-8 shadow-2xl vy-scale-in">
          {loginMode === "manual" && (
            <button
              type="button"
              onClick={backToChat}
              className="absolute left-4 top-4 flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--vy-text-dim)] transition-colors hover:bg-[var(--vy-surface-2)] hover:text-[var(--vy-text)]"
            >
              <>
                <IconArrowLeft size={12} /> {uiText("チャットに戻る")}
              </>
            </button>
          )}
          <div className="flex flex-col items-center mb-6 mt-4">
            <img
              src="/icon-512.png"
              alt={uiText("")}
              className="h-12 w-12 rounded-2xl object-contain"
            />
            <h1 className="text-2xl font-bold mt-3">{uiText("Vyline")}</h1>
            <p className="text-[13px] text-[var(--vy-text-dim)] mt-1">
              {uiText("LINE にログイン")}
            </p>
          </div>

          {savedSessions.length > 0 && (
            <div className="mb-6">
              <p className="mb-2 text-xs font-medium text-[var(--vy-text-dim)]">
                {uiText("保存済みセッション")}{" "}
              </p>
              <div className="space-y-2">
                {savedSessions.map((s) => {
                  const name = s.displayName || s.accountId;
                  const thumb = lineAvatarUrl(s.picturePath);
                  const busy = restoringId === s.accountId;
                  return (
                    <div
                      key={s.accountId}
                      className="flex items-center gap-3 rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface-2)] px-3 py-2.5"
                    >
                      <div
                        className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full text-sm font-bold text-[var(--vy-accent-contrast)]"
                        style={{ background: "var(--vy-accent)" }}
                      >
                        {thumb ? (
                          <img
                            src={thumb}
                            alt={uiText("")}
                            className="h-full w-full object-cover"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          name.charAt(0).toUpperCase()
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">{name}</p>
                        <p className="truncate text-[11px] text-[var(--vy-text-dim)]">
                          {s.accountId}
                          {s.savedAt ? ` · ${formatSavedAt(s.savedAt)}` : ""}
                          {s.active ? " · 接続中" : ""}
                          {s.reauthRequired ? " · 再認証が必要" : ""}
                        </p>
                        {s.reauthRequired && (
                          <p className="mt-1 text-[11px] leading-relaxed text-amber-400">
                            {uiText("履歴・E2EE鍵・設定を残したまま再認証できます")}{" "}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={busy || loading}
                        onClick={() =>
                          s.reauthRequired
                            ? prepareReauth(s.accountId)
                            : void handleRestore(s.accountId)
                        }
                        className="shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold text-[var(--vy-accent-contrast)] disabled:opacity-50"
                        style={{ background: "var(--vy-accent)" }}
                      >
                        {busy ? "復元中…" : s.reauthRequired ? "再認証" : "続行"}
                      </button>
                      <button
                        type="button"
                        disabled={busy || loading}
                        onClick={() => void handleDeleteSession(s.accountId)}
                        className="shrink-0 rounded-lg px-2 py-1.5 text-xs text-[var(--vy-text-dim)] hover:text-[var(--vy-danger)] disabled:opacity-50"
                        aria-label={`${name} のセッションを削除`}
                      >
                        {uiText("削除")}{" "}
                      </button>
                    </div>
                  );
                })}
              </div>
              <ActionFeedback error={sessionError} />
              <div className="my-5 flex items-center gap-3">
                <span className="h-px flex-1 bg-[var(--vy-border)]" />
                <span className="text-[11px] text-[var(--vy-text-dim)]">
                  {uiText("または新規ログイン")}
                </span>
                <span className="h-px flex-1 bg-[var(--vy-border)]" />
              </div>
            </div>
          )}

          <div className="mb-6 space-y-2">
            <div className="flex bg-[var(--vy-surface-2)] rounded-xl p-1">
              {loginTabs.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  className={`flex-1 py-2 rounded-lg text-sm font-medium transition-colors ${
                    tab === t ? "text-[var(--vy-accent-contrast)]" : "text-[var(--vy-text-dim)]"
                  }`}
                  style={tab === t ? { background: "var(--vy-accent)" } : undefined}
                >
                  {t === "email" ? "メール" : t === "qr" ? "QR コード" : "トークン"}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setTab("subdevice")}
              className={`w-full rounded-xl py-3 text-sm font-semibold transition-colors ${
                tab === "subdevice"
                  ? "text-[var(--vy-accent-contrast)]"
                  : "bg-[var(--vy-surface-2)] text-[var(--vy-text-dim)]"
              }`}
              style={tab === "subdevice" ? { background: "var(--vy-accent)" } : undefined}
            >
              {uiText("サブデバイスとして接続")}{" "}
            </button>
          </div>

          {error && (
            <div className="mb-4 p-3 rounded-xl border border-[color-mix(in_oklab,var(--vy-danger)_40%,transparent)] bg-[color-mix(in_oklab,var(--vy-danger)_10%,transparent)] text-[var(--vy-danger)] text-sm">
              {error}
            </div>
          )}

          {tab === "email" && (
            <form onSubmit={handleEmailLogin} className="space-y-4">
              <Field
                label={uiText("アカウント名")}
                value={accountId}
                onChange={setAccountId}
                placeholder={uiText("main")}
              />
              <Field
                label={uiText("メールアドレス")}
                value={email}
                onChange={setEmail}
                type="email"
                placeholder={uiText("you@example.com")}
              />
              <Field
                label={uiText("パスワード")}
                value={password}
                onChange={setPassword}
                type="password"
              />
              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-xl text-sm font-medium text-[var(--vy-accent-contrast)] disabled:opacity-50"
                style={{ background: "var(--vy-accent)" }}
              >
                {loading ? "ログイン中..." : "ログイン"}
              </button>
              <p className="text-center text-[11px] text-[var(--vy-text-dim)]">
                {uiText("ログイン成功後、セッションは自動で保存されます")}{" "}
              </p>
              {emailStatus === "pending" && emailPincode && <PinBox code={emailPincode} />}
              {emailMsg && (
                <p className="text-sm text-[var(--vy-text-dim)] text-center">{emailMsg}</p>
              )}
            </form>
          )}

          {tab === "qr" && (
            <div className="space-y-4">
              <Field
                label={uiText("アカウント名")}
                value={qrAccountId}
                onChange={setQrAccountId}
                placeholder={uiText("main")}
              />
              {qrStatus === "idle" && (
                <button
                  type="button"
                  onClick={() => void startQrLogin()}
                  disabled={loading}
                  className="w-full py-3 rounded-xl text-sm font-medium text-[var(--vy-accent-contrast)]"
                  style={{ background: "var(--vy-accent)" }}
                >
                  {uiText("QR コードを生成")}{" "}
                </button>
              )}
              {qrStatus === "waiting" && !qrUrl && !qrExpired && (
                <p className="text-center text-sm text-[var(--vy-text-dim)] py-8">
                  {uiText("QR コードを取得中...")}{" "}
                </p>
              )}
              {(qrUrl || qrExpired) && qrStatus !== "completed" && (
                <div className="flex flex-col items-center gap-4">
                  <div
                    className={`bg-white p-4 rounded-xl ${qrExpired ? "opacity-30 grayscale" : ""}`}
                  >
                    <QRCodeSVG value={qrUrl ?? "expired"} size={220} />
                  </div>
                  {qrExpired ? (
                    <button
                      type="button"
                      onClick={() => void startQrLogin()}
                      className="w-full py-3 rounded-xl text-sm font-medium text-[var(--vy-accent-contrast)]"
                      style={{ background: "var(--vy-accent)" }}
                    >
                      {uiText("QR コードを再生成")}{" "}
                    </button>
                  ) : (
                    <>
                      {pincode && <PinBox code={pincode} />}
                      <p className="text-sm text-[var(--vy-text-dim)] text-center">
                        {pincode ? "PIN コードを入力中..." : "LINE アプリでスキャンしてください"}
                      </p>
                    </>
                  )}
                </div>
              )}
              {qrStatus === "completed" && (
                <p className="text-center text-green-400 py-4">
                  {uiText("ログイン完了 — セッションを保存しました")}{" "}
                </p>
              )}
              <p className="text-center text-[11px] text-[var(--vy-text-dim)]">
                {uiText("ログイン成功後、セッションは自動で保存されます")}{" "}
              </p>
            </div>
          )}

          {tab === "token" && (
            <form onSubmit={handleTokenLogin} className="space-y-4">
              <Field
                label={uiText("アカウント名")}
                value={tokenAccountId}
                onChange={setTokenAccountId}
                placeholder={uiText("main")}
              />
              <div>
                <label className="block text-sm text-[var(--vy-text-dim)] mb-1">
                  {uiText("アクセストークン")}{" "}
                </label>
                <textarea
                  value={authToken}
                  onChange={(e) => setAuthToken(e.target.value)}
                  placeholder={uiText("LINE authToken を貼り付け（JWT または key:secret 形式）")}
                  className="w-full rounded-xl bg-[var(--vy-surface-2)] border border-[var(--vy-border)] px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[var(--vy-accent)] min-h-[80px] font-mono text-xs resize-y"
                  rows={4}
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-xl text-sm font-medium text-[var(--vy-accent-contrast)] disabled:opacity-50"
                style={{ background: "var(--vy-accent)" }}
              >
                {loading ? "ログイン中..." : "ログイン"}
              </button>
              <p className="text-center text-[11px] text-[var(--vy-text-dim)]">
                {uiText("ログイン成功後、セッションは自動で保存されます")}{" "}
              </p>
              {tokenError && (
                <div className="p-3 rounded-xl border border-[color-mix(in_oklab,var(--vy-danger)_40%,transparent)] bg-[color-mix(in_oklab,var(--vy-danger)_10%,transparent)] text-[var(--vy-danger)] text-sm">
                  {tokenError}
                </div>
              )}
              {tokenStatus === "completed" && tokenMsg && (
                <p className="text-center text-green-400 py-2">{tokenMsg}</p>
              )}
            </form>
          )}

          {tab === "subdevice" && (
            <form onSubmit={handleSubdeviceConnect} className="space-y-4">
              <div className="rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface-2)] p-4 text-sm">
                <p className="font-semibold">{uiText("PCのVylineに接続")}</p>
                <ol className="mt-3 list-decimal space-y-2 pl-5 text-[var(--vy-text-dim)]">
                  <li>{uiText("PC側の設定から「サブデバイス」のQRコードを表示します。")}</li>
                  <li>{uiText("QRコードのURLをコピーして、下の欄に貼り付けます。")}</li>
                  <li>{uiText("「この端末を接続」を押します。")}</li>
                </ol>
              </div>
              <input
                value={subdeviceUrl}
                onChange={(e) => setSubdeviceUrl(e.target.value)}
                placeholder={uiText("サブデバイス用URLを貼り付け")}
                className="w-full rounded-xl bg-[var(--vy-surface-2)] border border-[var(--vy-border)] px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[var(--vy-accent)]"
                required
              />
              <input
                value={subdeviceName}
                onChange={(e) => setSubdeviceName(e.target.value)}
                placeholder={uiText("端末名（任意）")}
                className="w-full rounded-xl bg-[var(--vy-surface-2)] border border-[var(--vy-border)] px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[var(--vy-accent)]"
              />
              <button
                type="submit"
                disabled={subdevicePending}
                className="w-full py-3 rounded-xl text-sm font-medium text-[var(--vy-accent-contrast)] disabled:opacity-50"
                style={{ background: "var(--vy-accent)" }}
              >
                {subdevicePending ? "接続中…" : "この端末を接続"}
              </button>
              {subdeviceMessage && (
                <p className="text-sm text-[var(--vy-danger)]">{subdeviceMessage}</p>
              )}
            </form>
          )}
        </div>
      </div>
    </>
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
}) {
  return (
    <div>
      <label className="block text-sm text-[var(--vy-text-dim)] mb-1">{label}</label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        required={type === "password" || type === "email"}
        className="w-full rounded-xl bg-[var(--vy-surface-2)] border border-[var(--vy-border)] px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[var(--vy-accent)]"
      />
    </div>
  );
}

function PinBox({ code }: { code: string }) {
  return (
    <div className="w-full rounded-xl border border-yellow-500/50 bg-yellow-500/15 px-4 py-3 text-center">
      <p className="text-xs text-yellow-200 mb-1">{uiText("LINE 端末にこの PIN を入力")}</p>
      <p className="text-3xl font-bold tabular-nums tracking-[0.2em] text-yellow-100">{code}</p>
    </div>
  );
}
