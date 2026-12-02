import { tr as uiText } from "@/i18n";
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
                <p className="mt-3 break-all font-mono text-[0.65rem] text-[var(--vy-text-dim)]">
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
              <p className="mt-2 text-[0.65rem] leading-relaxed text-[var(--vy-text-dim)]">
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
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#24292e] text-base text-white">
                {uiText("GH")}{" "}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{uiText("GitHub")}</p>
                <p className="truncate text-xs text-[var(--vy-text-dim)]">{uiText("nezumi0627")}</p>
              </div>
              <span className="text-xs text-[var(--vy-text-dim)]">{uiText("↗")}</span>
            </a>
            <a
              href="https://x.com/nezum1n1um"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors hover:bg-[var(--vy-surface-2)]"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#1d9bf0] text-base text-white">
                {uiText("𝕏")}{" "}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{uiText("X (Twitter)")}</p>
                <p className="truncate text-xs text-[var(--vy-text-dim)]">
                  {uiText("@nezum1n1um")}
                </p>
              </div>
              <span className="text-xs text-[var(--vy-text-dim)]">{uiText("↗")}</span>
            </a>
            <a
              href="https://discord.com/users/879525928261255199"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors hover:bg-[var(--vy-surface-2)]"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#5865f2] text-base text-white">
                {uiText("DC")}{" "}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{uiText("Discord")}</p>
                <p className="truncate text-xs text-[var(--vy-text-dim)]">{uiText("nezumi0627")}</p>
              </div>
              <span className="text-xs text-[var(--vy-text-dim)]">{uiText("↗")}</span>
            </a>
            <a
              href="https://opencode.ai/go?ref=ZE16GS43YJ"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors hover:bg-[var(--vy-surface-2)]"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0a0a0a] text-[0.65rem] font-bold text-[#7ee787]">
                {uiText("OC")}{" "}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{uiText("OpenCode Go")}</p>
                <p className="truncate text-xs text-[var(--vy-text-dim)]">
                  {uiText("AI coding agent · opencode.ai/go")}{" "}
                </p>
              </div>
              <span className="text-xs text-[var(--vy-text-dim)]">{uiText("↗")}</span>
            </a>
          </div>
        </div>
      </div>
      <p className="mt-6 text-center text-[0.65rem] text-[var(--vy-text-dim)]">
        {uiText("Made with 💙 · MIT License")}{" "}
      </p>
    </Section>
  );
}
