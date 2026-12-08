import { tr as uiText, changeUiLanguage, getIntlLocale } from "@/i18n";
import { useState, useEffect, useCallback } from "react";
import { api } from "@/api/client";
import { useStore, UPDATE_NOTES } from "@/lib/store";
import { cn } from "@/lib/utils";
import { IosBackupBetaPanel } from "@/components/ios-backup-beta-panel";
import { AndroidBackupPanel } from "@/components/android-backup-panel";
import { useThemeStore } from "@/stores/themeStore";
import { createSettingsBackup, parseSettingsBackup } from "@/lib/settingsBackup";
import { betaFeatureIdForSetting, recordBetaFeatureDecision } from "@/lib/betaConsent";
import { ActionFeedback } from "@/components/action-feedback";
import { Row, Card, Section, formatRelativeTime, formatBytes } from "@/components/settings/shared";

type RestoreResult = Awaited<ReturnType<typeof api.line.restoreFromDesktop>>;
type DesktopHistoryOptions = Awaited<ReturnType<typeof api.line.getDesktopHistoryOptions>>;
type DesktopHistoryResult = Awaited<ReturnType<typeof api.line.restoreDesktopHistory>>;

export function AdvancedSection() {
  const accountId = useStore((s) => s.accountId);
  const demoMode = useStore((s) => s.demoMode);
  const activeChatId = useStore((s) => s.activeChatId);
  const pollIncoming = useStore((s) => s.pollIncoming);
  const pollMessagesDelta = useStore((s) => s.pollMessagesDelta);
  const refreshChatsSilently = useStore((s) => s.refreshChatsSilently);
  const [restoring, setRestoring] = useState(false);
  const [restoreResult, setRestoreResult] = useState<RestoreResult | null>(null);
  const [desktopHistory, setDesktopHistory] = useState<DesktopHistoryOptions | null>(null);
  const [desktopHistoryId, setDesktopHistoryId] = useState("");
  const [desktopMemoryConsent, setDesktopMemoryConsent] = useState(false);
  const [desktopSameAccountConfirmed, setDesktopSameAccountConfirmed] = useState(false);
  const [desktopHistoryBusy, setDesktopHistoryBusy] = useState(false);
  const [desktopHistoryResult, setDesktopHistoryResult] = useState<DesktopHistoryResult | null>(
    null,
  );
  const [desktopHistoryLoadError, setDesktopHistoryLoadError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);

  const loadDesktopHistoryOptions = useCallback(async () => {
    if (!accountId || demoMode) {
      setDesktopHistory(null);
      setDesktopHistoryId("");
      return;
    }
    try {
      const result = await api.line.getDesktopHistoryOptions(accountId);
      setDesktopHistoryLoadError(result.ok ? null : (result.error ?? "状態を取得できません"));
      setDesktopHistory(result);
      setDesktopHistoryId((current) =>
        result.databases?.some((database) => database.id === current)
          ? current
          : (result.databases?.[0]?.id ?? ""),
      );
    } catch (error) {
      setDesktopHistoryLoadError(
        error instanceof Error ? error.message : "Desktop履歴の状態を取得できませんでした",
      );
      setDesktopHistory({
        ok: false,
        supported: false,
        databases: [],
        error: error instanceof Error ? error.message : "状態を取得できません",
      });
    }
  }, [accountId, demoMode]);

  useEffect(() => {
    void loadDesktopHistoryOptions();
  }, [loadDesktopHistoryOptions]);

  const handleDesktopHistoryRestore = async () => {
    if (
      !accountId ||
      !desktopHistoryId ||
      !desktopMemoryConsent ||
      !desktopSameAccountConfirmed ||
      desktopHistoryBusy
    )
      return;
    setDesktopHistoryBusy(true);
    setDesktopHistoryResult(null);
    try {
      const result = await api.line.restoreDesktopHistory(accountId, desktopHistoryId, true, true);
      setDesktopHistoryResult(result);
      if (result.ok) await refreshChatsSilently();
    } catch (error) {
      setDesktopHistoryResult({
        ok: false,
        error: error instanceof Error ? error.message : "Desktop履歴を復元できませんでした",
      });
    } finally {
      setDesktopHistoryBusy(false);
      setDesktopMemoryConsent(false);
      setDesktopSameAccountConfirmed(false);
      await loadDesktopHistoryOptions();
    }
  };

  const handleRestore = async () => {
    if (demoMode) {
      setRestoring(true);
      setRestoreResult(null);
      await new Promise((resolve) => window.setTimeout(resolve, 500));
      setRestoreResult({
        ok: true,
        imported: 128,
        skipped: 0,
        hint: "撮影用データをローカルで復元しました（デモ）",
      });
      setRestoring(false);
      return;
    }
    if (!accountId) {
      setRestoreResult({ ok: false, error: "ログインが必要です" });
      return;
    }
    setRestoring(true);
    setRestoreResult(null);
    try {
      const res = await api.line.restoreFromDesktop(accountId);
      setRestoreResult(res);
    } catch (e) {
      setRestoreResult({
        ok: false,
        error: e instanceof Error ? e.message : "復元に失敗しました",
      });
    } finally {
      setRestoring(false);
    }
  };

  const handleSync = async () => {
    if ((!accountId && !demoMode) || syncing) return;
    setSyncing(true);
    setSyncMsg(null);
    const start = Date.now();
    try {
      if (demoMode) {
        await new Promise((resolve) => window.setTimeout(resolve, 550));
        setLastSyncAt(Date.now());
        setSyncMsg("同期完了 · 新着0件（デモ）");
        return;
      }
      // 差分同期: イベントポーリング + アクティブチャットのデルタ + チャット一覧更新
      await pollIncoming();
      if (activeChatId) {
        await pollMessagesDelta(activeChatId);
      }
      await refreshChatsSilently();
      const elapsed = Date.now() - start;
      setLastSyncAt(Date.now());
      setSyncMsg(`同期完了 (${elapsed}ms)`);
    } catch (err) {
      setSyncMsg(err instanceof Error ? err.message : "同期に失敗しました");
    } finally {
      setSyncing(false);
    }
  };

  return (
    <Section title={uiText("高度な設定")} desc={uiText("同期、Desktop データの復元やデバッグ導線")}>
      <Card>
        <Row title={uiText("最新を同期")} desc={uiText("新着メッセージを差分で取得します（手動）")}>
          <div className="flex items-center gap-2">
            {lastSyncAt && (
              <span className="text-[11px] text-[var(--vy-text-dim)]">
                {formatRelativeTime(lastSyncAt)}
              </span>
            )}
            <button
              type="button"
              onClick={handleSync}
              disabled={syncing || (!accountId && !demoMode)}
              data-variant="secondary"
              data-size="sm"
              className="vy-button"
            >
              {syncing ? uiText("同期中…") : uiText("同期")}
            </button>
          </div>
        </Row>
        {syncMsg && (
          <div className="py-2">
            <p className="text-xs text-[var(--vy-text-dim)]">{syncMsg}</p>
          </div>
        )}
        <Row
          title={uiText("Desktop データを復元")}
          desc={uiText("以前の端末のトーク履歴・設定を読み込みます")}
        >
          <button
            type="button"
            onClick={handleRestore}
            disabled={restoring || (!accountId && !demoMode)}
            data-variant="secondary"
            data-size="sm"
            className="vy-button"
          >
            {restoring ? uiText("復元中…") : uiText("復元")}
          </button>
        </Row>
        <div className="border-b border-[var(--vy-border)] py-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{uiText("LINE Desktopのトーク履歴を取り込む")}</p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--vy-text-dim)]">
                {uiText(
                  "このPCのLINE DesktopデータベースとWALを読み、ログイン中のアカウントへ不足分だけ追加します。既存の既読・取消し状態は上書きしません。",
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadDesktopHistoryOptions()}
              disabled={!accountId || desktopHistoryBusy}
              data-variant="secondary"
              data-size="sm"
              className="vy-button"
            >
              {uiText("再読み込み")}
            </button>
          </div>
          {desktopHistory?.supported === false ? (
            <p className="mt-3 text-xs text-[var(--vy-text-dim)]">
              {uiText("この機能はWindowsで利用できます。")}
            </p>
          ) : desktopHistory?.databases?.length ? (
            <div className="mt-3 space-y-3">
              <label className="block text-xs font-medium">
                {uiText("取り込むLINE Desktopデータ")}
                <select
                  value={desktopHistoryId}
                  onChange={(event) => setDesktopHistoryId(event.target.value)}
                  disabled={desktopHistoryBusy}
                  className="mt-1.5 block w-full rounded-lg border border-[var(--vy-border)] bg-[var(--vy-surface)] px-3 py-2 text-xs"
                >
                  {desktopHistory.databases.map((database, index) => (
                    <option key={database.id} value={database.id}>
                      {uiText("データ")}
                      {index + 1} · {formatBytes(database.sizeBytes)} · {uiText("更新")}{" "}
                      {new Date(database.modifiedAt).toLocaleString(getIntlLocale())} · WAL{" "}
                      {formatBytes(database.walSizeBytes)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs leading-relaxed">
                <p className="font-semibold">{uiText("プライバシーと実行内容")}</p>
                <p className="mt-1 text-[var(--vy-text-dim)]">
                  {uiText(
                    "選択したEDB/WALを復号するため、LINE DesktopのプロセスメモリをこのPC内で一時的に走査します。復号データはファイルに保存せず、LINEや外部サーバーへ送信しません。復元先は現在ログイン中のVylineアカウントです。自分が利用権限を持つアカウントのデータだけを選んでください。",
                  )}
                </p>
              </div>
              <label className="flex items-start gap-2 text-xs leading-relaxed">
                <input
                  type="checkbox"
                  checked={desktopMemoryConsent}
                  onChange={(event) => setDesktopMemoryConsent(event.target.checked)}
                  disabled={desktopHistoryBusy}
                  className="mt-0.5 accent-[var(--vy-accent)]"
                />
                <span>
                  {uiText(
                    "内容を理解し、このPCでのプロセスメモリ走査とトーク履歴の差分取り込みに同意します。",
                  )}
                </span>
              </label>
              <label className="flex items-start gap-2 text-xs leading-relaxed">
                <input
                  type="checkbox"
                  checked={desktopSameAccountConfirmed}
                  onChange={(event) => setDesktopSameAccountConfirmed(event.target.checked)}
                  disabled={desktopHistoryBusy}
                  className="mt-0.5 accent-[var(--vy-accent)]"
                />
                <span>
                  {uiText(
                    "選択したLINE DesktopとVylineが同じLINEアカウントであることを確認しました。",
                  )}
                </span>
              </label>
              <button
                type="button"
                onClick={() => void handleDesktopHistoryRestore()}
                disabled={
                  !accountId ||
                  !desktopHistoryId ||
                  !desktopMemoryConsent ||
                  !desktopSameAccountConfirmed ||
                  desktopHistoryBusy
                }
                className="rounded-lg bg-[var(--vy-accent)] px-3 py-2 text-xs font-semibold text-[var(--vy-accent-contrast)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {desktopHistoryBusy
                  ? uiText("履歴を確認・取り込み中…")
                  : uiText("トーク履歴を取り込む")}
              </button>
            </div>
          ) : (
            <p className="mt-3 text-xs text-[var(--vy-text-dim)]">
              {desktopHistory
                ? uiText(
                    "LINE Desktopのデータベースが見つかりません。LINE Desktopを一度起動してから再読み込みしてください。",
                  )
                : uiText("読み込み中…")}
            </p>
          )}
          {desktopHistoryResult?.ok && (
            <div
              className="mt-3 rounded-lg border border-[var(--vy-border)] p-3 text-xs leading-relaxed"
              role="status"
            >
              {desktopHistoryResult.ok ? (
                <>
                  <p className="font-medium">
                    {uiText("取り込み完了")}: {desktopHistoryResult.importedMessages ?? 0}{" "}
                    {uiText("件のメッセージ")}, {desktopHistoryResult.importedChats ?? 0}{" "}
                    {uiText("件のトーク")}
                  </p>
                  <p className="mt-1 text-[var(--vy-text-dim)]">
                    {desktopHistoryResult.oldestCreatedTimeMs &&
                    desktopHistoryResult.newestCreatedTimeMs
                      ? `${new Date(desktopHistoryResult.oldestCreatedTimeMs).toLocaleString(getIntlLocale())} – ${new Date(desktopHistoryResult.newestCreatedTimeMs).toLocaleString(getIntlLocale())}`
                      : uiText("日付範囲を確認できませんでした")}
                    {desktopHistoryResult.wal
                      ? ` · WAL ${desktopHistoryResult.wal.validFrames} ${uiText("フレームを確認")}`
                      : ""}
                  </p>
                  <p className="mt-1 text-[var(--vy-text-dim)]">
                    {uiText("トーク一覧を更新しました。表示中のトークは開き直すと反映されます。")}
                  </p>
                </>
              ) : null}
            </div>
          )}
          <ActionFeedback
            error={
              desktopHistoryResult?.ok === false
                ? `${desktopHistoryResult.error ?? uiText("Desktop履歴を復元できませんでした")}${desktopHistoryResult.code ? ` (${desktopHistoryResult.code}${desktopHistoryResult.stage ? ` · ${desktopHistoryResult.stage}` : ""})` : ""}`
                : desktopHistoryLoadError
            }
            status={desktopHistoryBusy ? uiText("履歴を確認・取り込み中…") : null}
          />
        </div>
      </Card>
      <div className="mt-4">
        <Card>
          <Row
            title={uiText("設定をエクスポート")}
            desc={uiText(
              "テーマ・表示・チャット整理設定をJSONファイルに書き出します（認証情報・履歴は含みません）",
            )}
          >
            <button
              type="button"
              onClick={() => {
                const state = useStore.getState();
                const visualTheme = useThemeStore.getState();
                const exportData = createSettingsBackup({
                  theme: state.theme,
                  settings: state.settings,
                  visualTheme: { themeId: visualTheme.themeId, custom: visualTheme.custom },
                  hiddenChats: state.chats.filter((c) => c.hidden).map((c) => c.id),
                  pinnedChats: state.chats.filter((c) => c.pinned).map((c) => c.id),
                  customOrder: state.customOrder,
                  localNames: Object.fromEntries(
                    state.chats.filter((c) => c.localName).map((c) => [c.id, c.localName!]),
                  ),
                  mutedChats: state.chats.filter((c) => c.muted).map((c) => c.id),
                  sidebarWidth: state.sidebarWidth,
                });
                const blob = new Blob([JSON.stringify(exportData, null, 2)], {
                  type: "application/json",
                });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `vyline-backup-${new Date().toISOString().slice(0, 10)}.json`;
                a.click();
                URL.revokeObjectURL(url);
              }}
              data-variant="secondary"
              data-size="sm"
              className="vy-button"
            >
              {uiText("エクスポート")}{" "}
            </button>
          </Row>
          <Row
            title={uiText("設定をインポート")}
            desc={uiText("形式と適用内容を確認してから、画面設定だけを復元します")}
          >
            <button
              type="button"
              onClick={() => {
                const input = document.createElement("input");
                input.type = "file";
                input.accept = ".json";
                input.onchange = async () => {
                  const file = input.files?.[0];
                  if (!file) return;
                  try {
                    if (file.size > 15_000_000) throw new Error("設定バックアップは15MBまでです");
                    const state = useStore.getState();
                    const visualTheme = useThemeStore.getState();
                    const data = parseSettingsBackup(await file.text(), {
                      settings: state.settings,
                      theme: state.theme,
                      visualTheme: { themeId: visualTheme.themeId, custom: visualTheme.custom },
                    });
                    if (
                      !window.confirm(
                        uiText(
                          "設定、テーマ、チャット一覧の表示状態をバックアップの内容に置き換えます。認証情報とトーク履歴は変更しません。",
                        ),
                      )
                    )
                      return;
                    const disabledBetaFeatureIds = new Set(data.disabledBetaFeatureIds ?? []);
                    for (const [key, value] of Object.entries(state.settings)) {
                      if (/^beta[A-Z]/.test(key) && value === true) {
                        disabledBetaFeatureIds.add(betaFeatureIdForSetting(key));
                      }
                      if (/^beta[A-Z]/.test(key)) state.updateSetting(key as never, false as never);
                    }
                    for (const featureId of disabledBetaFeatureIds) {
                      await recordBetaFeatureDecision(featureId, "disabled_by_restore", {
                        appVersion: UPDATE_NOTES.version,
                      });
                    }
                    // テーマ
                    if (data.theme) state.setTheme(data.theme);
                    if (data.visualTheme) {
                      useThemeStore.setState(data.visualTheme);
                      useThemeStore.getState().applyActive();
                    }
                    // 設定
                    if (data.settings) {
                      for (const [k, v] of Object.entries(data.settings)) {
                        state.updateSetting(k as never, v as never);
                      }
                      await changeUiLanguage(data.settings.uiLanguage ?? "system");
                    }
                    // 非表示チャット
                    if (data.hiddenChats) {
                      for (const id of data.hiddenChats) state.setHidden(id, true);
                    }
                    // ピン留め
                    if (data.pinnedChats) {
                      for (const id of data.pinnedChats) {
                        if (!state.chats.find((c) => c.id === id)?.pinned) state.togglePin(id);
                      }
                    }
                    // カスタム順序
                    if (data.customOrder) state.setCustomOrder(data.customOrder);
                    // ローカル名
                    if (data.localNames) {
                      for (const [id, name] of Object.entries(data.localNames)) {
                        state.setLocalName(id, name);
                      }
                    }
                    // ミュート
                    if (data.mutedChats) {
                      for (const id of data.mutedChats) {
                        if (!state.chats.find((c) => c.id === id)?.muted) state.toggleMute(id);
                      }
                    }
                    // サイドバー幅
                    if (typeof data.sidebarWidth === "number")
                      state.setSidebarWidth(data.sidebarWidth);
                    alert("設定をインポートしました");
                  } catch {
                    alert("インポートに失敗しました。ファイルが破損している可能性があります。");
                  }
                };
                input.click();
              }}
              data-variant="secondary"
              data-size="sm"
              className="vy-button"
            >
              {uiText("インポート")}{" "}
            </button>
          </Row>
        </Card>
      </div>
      <div className="mt-4">
        <Card>
          <Row
            title={uiText("デバッグログを表示")}
            desc={uiText("接続状態や送受信ログを確認します（開発者向け）")}
          >
            <button type="button" data-variant="secondary" data-size="sm" className="vy-button">
              {uiText("開く")}{" "}
            </button>
          </Row>
          <Row
            title={uiText("設定を初期化")}
            desc={uiText("テーマ・設定・表示を初期値に戻します（ログイン状態・トーク履歴は保持）")}
          >
            <button
              type="button"
              onClick={() => {
                if (
                  !window.confirm(
                    uiText(
                      "テーマ・設定・表示状態を初期値に戻します。\nログイン状態とトーク履歴はそのまま残ります。よろしいですか？",
                    ),
                  )
                )
                  return;
                useStore.getState().resetSettings();
                void changeUiLanguage("system");
              }}
              className="rounded-xl border border-[var(--vy-danger)] px-3.5 py-2 text-[13px] font-medium text-[var(--vy-danger)] transition-colors hover:bg-[color-mix(in_oklab,var(--vy-danger)_12%,transparent)]"
            >
              {uiText("初期化")}{" "}
            </button>
          </Row>
        </Card>
      </div>

      {restoreResult && (
        <div
          className={cn(
            "mt-4 rounded-xl border px-4 py-3 text-sm",
            restoreResult.ok
              ? "border-[color-mix(in_oklab,var(--vy-accent)_40%,transparent)] bg-[color-mix(in_oklab,var(--vy-accent)_10%,var(--vy-surface))]"
              : "border-[color-mix(in_oklab,var(--vy-danger)_40%,transparent)] bg-[color-mix(in_oklab,var(--vy-danger)_10%,var(--vy-surface))]",
          )}
        >
          {restoreResult.ok ? (
            <div className="space-y-1">
              <p className="font-medium" style={{ color: "var(--vy-accent)" }}>
                {uiText("Desktop データの復元が完了しました")}{" "}
              </p>
              {restoreResult.imported != null && (
                <p className="text-xs text-[var(--vy-text-dim)]">
                  {uiText("インポート:")} {restoreResult.imported} {uiText("件")}{" "}
                  {restoreResult.skipped != null ? ` · スキップ: ${restoreResult.skipped} 件` : ""}
                  {restoreResult.keyIds?.length
                    ? ` · 鍵 ID: ${restoreResult.keyIds.join(", ")}`
                    : ""}
                </p>
              )}
              {restoreResult.hint && (
                <p className="text-xs text-[var(--vy-text-dim)]">{restoreResult.hint}</p>
              )}
            </div>
          ) : (
            <p className="text-[var(--vy-text)]">
              {restoreResult.error ?? restoreResult.hint ?? uiText("復元に失敗しました")}
            </p>
          )}
        </div>
      )}

      {!accountId && !demoMode && (
        <p className="mt-3 px-1 text-xs text-[var(--vy-text-dim)]">
          {uiText("復元には LINE ログインが必要です。")}{" "}
        </p>
      )}
      <div className="mt-4">
        <AndroidBackupPanel accountId={accountId} />
        <IosBackupBetaPanel accountId={accountId} />
      </div>
    </Section>
  );
}
