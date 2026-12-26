import { tr as uiText } from "@/i18n";
import { IconExternalLink, IconHeart } from "@/components/icons";
import { useState, useEffect } from "react";
import { useStore, UPDATE_NOTES } from "@/lib/store";
import {
  BUILD_COMMIT_SHA,
  checkForUpdates,
  formatBuildVersion,
  getUpdateChannel,
  type UpdateInfo,
} from "@/lib/updater";
import { ReleaseNotes } from "@/components/release-notes";
import { Section } from "@/components/settings/shared";

export function InfoSection() {
  const openManualWhatsNew = useStore((s) => s.openManualWhatsNew);
  const settings = useStore((s) => s.settings);
  const channel = getUpdateChannel(settings.receiveBetaUpdates ?? false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);

  const check = () => {
    setChecking(true);
    void checkForUpdates({ force: true, channel }).then((info) => {
      setUpdateInfo(info);
      setChecking(false);
    });
  };

  useEffect(() => {
    let cancelled = false;
    setChecking(true);
    checkForUpdates({ channel }).then((info) => {
      if (!cancelled) {
        setUpdateInfo(info);
        setChecking(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [channel]);

  return (
    <Section title={uiText("情報")} desc={uiText("Vyline について")}>
      <div className="overflow-hidden rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface)]">
        {/* Logo & version */}
        <div className="flex flex-col items-center px-6 py-8 text-center">
          <img
            src="/icon-512.png"
            alt={uiText("Vyline ロゴ")}
            className="h-16 w-16 rounded-2xl object-contain shadow-lg"
          />
          <h2 className="mt-4 text-xl font-bold">{uiText("Vyline")}</h2>
          <p className="mt-1 font-mono text-sm text-[var(--vy-text-dim)]">
            {BUILD_COMMIT_SHA !== "unknown" ? (
              <a
                href={`https://github.com/nezumi0627/Vyline/commit/${BUILD_COMMIT_SHA}`}
                target="_blank"
                rel="noopener noreferrer"
                title={uiText("このビルドのGitHubコミットを開く")}
                className="hover:text-[var(--vy-text)]"
              >
                {formatBuildVersion(UPDATE_NOTES.version, BUILD_COMMIT_SHA)}
              </a>
            ) : (
              formatBuildVersion(UPDATE_NOTES.version, BUILD_COMMIT_SHA)
            )}
          </p>
          <p className="mt-2 text-xs text-[var(--vy-text-dim)]">
            {uiText("ロゴ制作:")}{" "}
            <a
              className="underline underline-offset-2 hover:text-[var(--vy-text)]"
              href="https://github.com/yuz-mc"
              target="_blank"
              rel="noopener noreferrer"
            >
              {uiText("yuz-mc")}{" "}
            </a>{" "}
            {uiText("· Copyright © 2026 y2mc ·")}{" "}
            <a
              className="underline underline-offset-2 hover:text-[var(--vy-text)]"
              href="https://creativecommons.org/licenses/by/4.0/"
              target="_blank"
              rel="noopener noreferrer"
            >
              {uiText("CC BY 4.0")}{" "}
            </a>{" "}
            {uiText("·")}{" "}
            <a
              className="underline underline-offset-2 hover:text-[var(--vy-text)]"
              href="/logo-license.txt"
              target="_blank"
              rel="noopener noreferrer"
            >
              {uiText("ライセンス表記")}{" "}
            </a>
          </p>
          {updateInfo?.hasUpdate && (
            <div className="mt-3 w-full max-w-md rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface-2)] p-4 text-left">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold">{uiText("新しいバージョンがあります")}</p>
                  <p className="mt-1 font-mono text-xs text-[var(--vy-text-dim)]">
                    {uiText("V")}
                    {updateInfo.latestVersion}
                  </p>
                </div>
                {updateInfo.downloadUrl && (
                  <a
                    href={updateInfo.downloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-lg bg-[var(--vy-accent)] px-3 py-2 text-xs font-semibold text-[var(--vy-accent-contrast)] hover:opacity-90"
                  >
                    {uiText("公式配布ファイルを取得")}
                  </a>
                )}
              </div>
              {!updateInfo.downloadUrl && (
                <p className="mt-3 text-xs leading-relaxed text-[var(--vy-text-dim)]">
                  {updateInfo.isLocalInstall
                    ? uiText(
                        "この端末向けの公式配布ファイルはありません。リリースページで対応状況を確認してください。",
                      )
                    : uiText(
                        "リモートサーバーで実行中です。この画面からサーバーを更新しません。サーバー管理者がリリースページの手順で更新してください。",
                      )}
                </p>
              )}
              {updateInfo.body && (
                <details className="mt-3 border-t border-[var(--vy-border)] pt-3">
                  <summary className="cursor-pointer text-xs font-medium">
                    {uiText("更新内容")}
                  </summary>
                  <div className="mt-2 max-h-64 overflow-auto text-[var(--vy-text-dim)]">
                    <ReleaseNotes markdown={updateInfo.body} />
                  </div>
                </details>
              )}
              {updateInfo.downloadDigest && (
                <p className="mt-3 break-all font-mono text-[11px] text-[var(--vy-text-dim)]">
                  {uiText("SHA-256:")} {updateInfo.downloadDigest.slice("sha256:".length)}
                </p>
              )}
              {updateInfo.url && (
                <a
                  href={updateInfo.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-3 inline-block text-xs text-[var(--vy-text-dim)] underline underline-offset-2"
                >
                  {uiText("GitHubのリリース詳細")}{" "}
                </a>
              )}
              <p className="mt-2 text-[11px] leading-relaxed text-[var(--vy-text-dim)]">
                {updateInfo.platform === "linux"
                  ? uiText(
                      "展開後に install.sh を実行してください。失敗時は旧パッケージに戻し、データ領域は維持します。",
                    )
                  : uiText(
                      "ダウンロード後にインストーラーをOS上で確認して実行してください。データ領域は更新対象に含まれません。",
                    )}
              </p>
            </div>
          )}
          {updateInfo && !updateInfo.hasUpdate && !updateInfo.error && !checking && (
            <p className="mt-3 text-xs text-[var(--vy-text-dim)]">{uiText("最新バージョンです")}</p>
          )}
          {updateInfo?.error && (
            <p className="mt-3 text-xs text-[var(--vy-danger)]">
              {uiText("更新確認に失敗しました")}
            </p>
          )}
          <div className="mt-3 flex items-center justify-center gap-2">
            {checking && (
              <p className="text-xs text-[var(--vy-text-dim)]">{uiText("更新を確認中…")}</p>
            )}
            <button
              type="button"
              onClick={check}
              disabled={checking}
              className="rounded-full border border-[var(--vy-border)] px-3 py-1 text-xs text-[var(--vy-text-dim)] transition-colors hover:bg-[var(--vy-surface-2)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {uiText("再確認")}{" "}
            </button>
          </div>
          <p className="mt-3 max-w-xs text-xs leading-relaxed text-[var(--vy-text-dim)]">
            {uiText("LINE 非公式サードパーティクライアント。Bun + Hono + React で構築。")}{" "}
          </p>
        </div>

        <div className="border-t border-[var(--vy-border)] p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-sm font-semibold">What's New / {uiText("更新履歴")}</h3>
              <p className="mt-1 text-xs text-[var(--vy-text-dim)]">
                {uiText("Vyline {{version}} で追加・修正された内容を確認できます。", {
                  version: UPDATE_NOTES.version,
                })}
              </p>
            </div>
            <button
              type="button"
              onClick={openManualWhatsNew}
              className="min-h-10 rounded-lg bg-[var(--vy-accent)] px-4 py-2 text-sm font-semibold text-[var(--vy-accent-contrast)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)]"
            >
              {uiText("What's Newを開く")}
            </button>
          </div>
        </div>

        {/* author */}
        <div className="border-t border-[var(--vy-border)] px-5 py-3">
          <p className="text-xs font-medium text-[var(--vy-text-dim)]">{uiText("作者")}</p>
          <p className="mt-1 text-sm font-semibold">{uiText("nezumi0627")}</p>
        </div>

        {/* links */}
        <div className="border-t border-[var(--vy-border)] px-5 py-3">
          <p className="mb-3 text-xs font-medium text-[var(--vy-text-dim)]">{uiText("リンク")}</p>
          <div className="space-y-2">
            <a
              href="https://github.com/nezumi0627"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors hover:bg-[var(--vy-surface-2)]"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#24292e] text-white">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
                </svg>
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{uiText("GitHub")}</p>
                <p className="truncate text-xs text-[var(--vy-text-dim)]">{uiText("nezumi0627")}</p>
              </div>
              <span className="text-xs text-[var(--vy-text-dim)]">
                <IconExternalLink size={12} />
              </span>
            </a>
            <a
              href="https://x.com/nezum1n1um"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors hover:bg-[var(--vy-surface-2)]"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-black text-white">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" />
                </svg>
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{uiText("X (Twitter)")}</p>
                <p className="truncate text-xs text-[var(--vy-text-dim)]">
                  {uiText("@nezum1n1um")}
                </p>
              </div>
              <span className="text-xs text-[var(--vy-text-dim)]">
                <IconExternalLink size={12} />
              </span>
            </a>
            <a
              href="https://discord.com/users/879525928261255199"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors hover:bg-[var(--vy-surface-2)]"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#5865f2] text-white">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z" />
                </svg>
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{uiText("Discord")}</p>
                <p className="truncate text-xs text-[var(--vy-text-dim)]">{uiText("nezumi0627")}</p>
              </div>
              <span className="text-xs text-[var(--vy-text-dim)]">
                <IconExternalLink size={12} />
              </span>
            </a>
            <a
              href="https://opencode.ai/go?ref=ZE16GS43YJ"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors hover:bg-[var(--vy-surface-2)]"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0a0a0a] text-[#7ee787]">
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <polyline points="16 18 22 12 16 6" />
                  <polyline points="8 6 2 12 8 18" />
                </svg>
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{uiText("OpenCode Go")}</p>
                <p className="truncate text-xs text-[var(--vy-text-dim)]">
                  {uiText("AI coding agent · opencode.ai/go")}{" "}
                </p>
              </div>
              <span className="text-xs text-[var(--vy-text-dim)]">
                <IconExternalLink size={12} />
              </span>
            </a>
          </div>
        </div>
      </div>
      <p className="mt-6 text-center text-[11px] text-[var(--vy-text-dim)]">
        {uiText("Made with")} <IconHeart size={11} className="inline-block align-[-1px]" />{" "}
        {uiText("· MIT License")}
      </p>
    </Section>
  );
}
