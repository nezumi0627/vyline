import { tr as uiText, getIntlLocale } from "@/i18n";
import { useState, useEffect, useCallback, useRef } from "react";
import { api } from "@/api/client";
import { useStore } from "@/lib/store";
import { resolveDiagnosticsMid } from "@/lib/diagnosticsMid";
import { Toggle } from "@/components/vy-ui";
import { Row, Card, Section, formatBytes } from "@/components/settings/shared";

export function HandoffSection() {
  const mid = useStore((s) => s.self.mid);
  const accountId = useStore((s) => s.accountId);
  const updateSelf = useStore((s) => s.updateSelf);
  const [resolvedProfile, setResolvedProfile] = useState<{
    accountId: string;
    mid: string;
  } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [entries, setEntries] = useState<unknown[]>([]);
  const [diagnosticStatus, setDiagnosticStatus] = useState<{
    enabled: boolean;
    retentionDays: number;
    level: "error" | "warn" | "info" | "debug";
    allowAutoShare: boolean;
    sizeBytes: number;
    entryCount: number;
  } | null>(null);
  const [diagnosticSaving, setDiagnosticSaving] = useState(false);
  const [diagnosticLoading, setDiagnosticLoading] = useState(false);
  const [diagnosticStatusError, setDiagnosticStatusError] = useState<string | null>(null);
  const [issuePreview, setIssuePreview] = useState<{
    title: string;
    report: string;
    occurredAt: string;
    delivery: "github" | "copy";
    issueUrl?: string;
  } | null>(null);
  useEffect(() => {
    if (resolveDiagnosticsMid(mid ?? undefined, accountId ?? undefined)) {
      return;
    }
    if (!accountId) return;
    setResolvedProfile(null);
    let cancelled = false;
    void api.line
      .getProfile(accountId)
      .then((result) => {
        if (cancelled || !result.ok || !result.profile?.mid) return;
        setResolvedProfile({ accountId, mid: result.profile.mid });
        updateSelf({ mid: result.profile.mid });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [accountId, mid, updateSelf]);
  const diagnosticMid = resolveDiagnosticsMid(
    mid ?? (resolvedProfile?.accountId === accountId ? resolvedProfile.mid : undefined),
    accountId ?? undefined,
  );
  const diagnosticRequestId = useRef(0);
  const loadDiagnosticStatus = useCallback(async () => {
    const requestId = ++diagnosticRequestId.current;
    if (!diagnosticMid) {
      setDiagnosticStatus(null);
      setDiagnosticStatusError(
        "ログイン情報からアカウントMIDを確認できません。再ログイン後に再試行してください。",
      );
      return;
    }
    setDiagnosticLoading(true);
    setDiagnosticStatusError(null);
    setDiagnosticStatus(null);
    try {
      const result = await api.diagnostics.status(diagnosticMid);
      if (requestId !== diagnosticRequestId.current) return;
      if (!result.ok) throw new Error("診断ログの状態を読み込めませんでした");
      setDiagnosticStatus(result.status);
    } catch (error) {
      if (requestId !== diagnosticRequestId.current) return;
      setDiagnosticStatus(null);
      setDiagnosticStatusError(
        error instanceof Error ? error.message : "診断ログの状態を読み込めませんでした",
      );
    } finally {
      if (requestId === diagnosticRequestId.current) setDiagnosticLoading(false);
    }
  }, [diagnosticMid]);
  useEffect(() => {
    void loadDiagnosticStatus();
    return () => {
      diagnosticRequestId.current += 1;
    };
  }, [loadDiagnosticStatus]);

  const updateDiagnostics = async (
    patch: Partial<{
      enabled: boolean;
      retentionDays: number;
      level: "error" | "warn" | "info" | "debug";
    }>,
  ) => {
    if (!diagnosticMid)
      return setMessage("MIDを取得できていません。同期完了後に再試行してください");
    setDiagnosticSaving(true);
    try {
      const result = await api.diagnostics.configure(diagnosticMid, patch);
      setDiagnosticStatus(result.status);
      setDiagnosticStatusError(null);
      setMessage(
        result.status.enabled ? "診断ログ設定を更新しました" : "診断ログの記録を停止しました",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "診断ログ設定の更新に失敗しました");
    } finally {
      setDiagnosticSaving(false);
    }
  };
  const download = (name: string, content: BlobPart, type: string) => {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    URL.revokeObjectURL(url);
  };
  const exportHandoff = async () => {
    if (!diagnosticMid)
      return setMessage("MIDを取得できていません。同期完了後に再試行してください");
    try {
      const result = await api.handoff.export(diagnosticMid);
      const bytes = Uint8Array.from(atob(result.archiveBase64), (char) => char.charCodeAt(0));
      download(result.filename, bytes, "application/zip");
      setMessage("引継ぎZIPを作成しました");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "引継ぎZIPの作成に失敗しました");
    }
  };
  const importHandoff = () => {
    if (!diagnosticMid)
      return setMessage("MIDを取得できていません。同期完了後に再試行してください");
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".zip";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      if (!window.confirm(uiText("現在の設定をバックアップして、この引継ぎZIPで上書きしますか？")))
        return;
      const data = btoa(String.fromCharCode(...new Uint8Array(await file.arrayBuffer())));
      try {
        const result = await api.handoff.import(diagnosticMid, data, "overwrite");
        setMessage(
          result.ok ? "引継ぎを適用しました。必要なら再起動してください" : "引継ぎに失敗しました",
        );
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "引継ぎに失敗しました");
      }
    };
    input.click();
  };
  const exportLogs = async () => {
    if (!diagnosticMid)
      return setMessage("MIDを取得できていません。同期完了後に再試行してください");
    try {
      const result = await api.diagnostics.export(diagnosticMid);
      download("vyline-diagnostics.json", result.content, "application/json");
      setMessage(uiText("サニタイズ済みログを出力しました"));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : uiText("ログ出力に失敗しました"));
    }
  };
  const loadLogs = async () => {
    if (!diagnosticMid)
      return setMessage("MIDを取得できていません。同期完了後に再試行してください");
    try {
      const result = await api.diagnostics.list(diagnosticMid);
      setEntries(result.entries);
      setMessage(`${result.entries.length}件のログを読み込みました`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "ログ一覧の取得に失敗しました");
    }
  };
  const reportIssue = async () => {
    if (!diagnosticMid)
      return setMessage("MIDを取得できていません。同期完了後に再試行してください");
    try {
      const result = await api.diagnostics.issuePreview(diagnosticMid);
      setIssuePreview(result.preview);
      setMessage("GitHubへ送る前に、下の内容を確認してください");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Issue作成情報の生成に失敗しました");
    }
  };
  return (
    <>
      <Section
        title={uiText("引継ぎ")}
        desc={uiText("設定だけを安全に別のVylineへ移行します。認証情報やトークンは含みません。")}
      >
        <Card>
          <Row
            title={uiText("引継ぎZIPを作成")}
            desc={uiText("manifestと改ざん検知用ハッシュを含めます")}
          >
            <button
              type="button"
              onClick={() => void exportHandoff()}
              className="rounded-lg border border-[var(--vy-border)] px-3 py-1.5 text-xs"
            >
              {uiText("エクスポート")}{" "}
            </button>
          </Row>
          <Row
            title={uiText("引継ぎZIPを適用")}
            desc={uiText("適用前に既存設定をバックアップします")}
          >
            <button
              type="button"
              onClick={importHandoff}
              className="rounded-lg border border-[var(--vy-border)] px-3 py-1.5 text-xs"
            >
              {uiText("インポート")}{" "}
            </button>
          </Row>
        </Card>
      </Section>
      <Section
        title={uiText("デバッグログ")}
        desc={uiText("共有前にサニタイズされた診断情報だけを出力します")}
      >
        <Card>
          <Row
            title={uiText("診断ログを記録")}
            desc={uiText(
              "OFFにすると新しい診断ログを書きません。保存済みログは削除操作まで残ります",
            )}
          >
            <Toggle
              checked={diagnosticStatus?.enabled ?? false}
              onChange={(enabled) => void updateDiagnostics({ enabled })}
              label={uiText("診断ログを記録")}
              disabled={!diagnosticMid || diagnosticLoading || diagnosticSaving}
            />
          </Row>
          <Row
            title={uiText("ログレベル")}
            desc={uiText("通常は info。調査時だけ debug を使ってください")}
          >
            <select
              value={diagnosticStatus?.level ?? "info"}
              disabled={!diagnosticMid || !diagnosticStatus || diagnosticSaving}
              onChange={(event) =>
                void updateDiagnostics({
                  level: event.target.value as "error" | "warn" | "info" | "debug",
                })
              }
              className="rounded-lg border border-[var(--vy-border)] bg-[var(--vy-surface)] px-2 py-1.5 text-xs"
              aria-label={uiText("診断ログレベル")}
            >
              <option value="error">{uiText("error")}</option>
              <option value="warn">{uiText("warn")}</option>
              <option value="info">{uiText("info")}</option>
              <option value="debug">{uiText("debug")}</option>
            </select>
          </Row>
          <Row title={uiText("保持期間")} desc={uiText("期限を過ぎた診断ログは自動削除します")}>
            <select
              value={diagnosticStatus?.retentionDays ?? 14}
              disabled={!diagnosticMid || !diagnosticStatus || diagnosticSaving}
              onChange={(event) =>
                void updateDiagnostics({ retentionDays: Number(event.target.value) })
              }
              className="rounded-lg border border-[var(--vy-border)] bg-[var(--vy-surface)] px-2 py-1.5 text-xs"
              aria-label={uiText("診断ログ保持期間")}
            >
              <option value={1}>{uiText("1日")}</option>
              <option value={7}>{uiText("7日")}</option>
              <option value={14}>{uiText("14日")}</option>
              <option value={30}>{uiText("30日")}</option>
            </select>
          </Row>
          <Row
            title={uiText("ログをエクスポート")}
            desc={
              diagnosticStatus
                ? uiText("{{total}}件 · {{size}}。共有用にサニタイズ済みです", {
                    total: diagnosticStatus.entryCount.toLocaleString(getIntlLocale()),
                    size: formatBytes(diagnosticStatus.sizeBytes),
                  })
                : uiText("共有用にサニタイズされたJSONを出力します")
            }
          >
            <button
              type="button"
              onClick={() => void exportLogs()}
              className="rounded-lg border border-[var(--vy-border)] px-3 py-1.5 text-xs"
            >
              {uiText("保存")}{" "}
            </button>
          </Row>
          <Row title={uiText("ログ一覧")} desc={uiText("共有前にサニタイズ済みの内容を確認します")}>
            <button
              type="button"
              onClick={() => void loadLogs()}
              className="rounded-lg border border-[var(--vy-border)] px-3 py-1.5 text-xs"
            >
              {uiText("確認")}{" "}
            </button>
          </Row>
          <Row
            title={uiText("GitHubで問題を報告")}
            desc={uiText("送信内容を先にプレビューしてからIssue作成画面を開きます")}
          >
            <button
              type="button"
              onClick={() => void reportIssue()}
              className="rounded-lg border border-[var(--vy-border)] px-3 py-1.5 text-xs"
            >
              {uiText("Issue作成")}{" "}
            </button>
          </Row>
          <Row title={uiText("ログを削除")} desc={uiText("保存済みの診断ログを削除します")}>
            <button
              type="button"
              onClick={() =>
                diagnosticMid &&
                window.confirm(uiText("保存済みの診断ログをすべて削除しますか？")) &&
                void api.diagnostics
                  .clear(diagnosticMid)
                  .then(async () => {
                    setEntries([]);
                    const result = await api.diagnostics.status(diagnosticMid);
                    setDiagnosticStatus(result.status);
                    setMessage("ログを削除しました");
                  })
                  .catch((error) =>
                    setMessage(error instanceof Error ? error.message : "ログ削除に失敗しました"),
                  )
              }
              className="rounded-lg border border-red-400/50 px-3 py-1.5 text-xs text-red-300"
            >
              {uiText("削除")}{" "}
            </button>
          </Row>
        </Card>
        {diagnosticStatusError && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
            <p role="alert" className="min-w-0 flex-1 leading-relaxed">
              {diagnosticStatusError}
            </p>
            {diagnosticMid && (
              <button
                type="button"
                onClick={() => void loadDiagnosticStatus()}
                disabled={diagnosticLoading}
                className="shrink-0 rounded-lg border border-[var(--vy-border)] px-3 py-1.5 disabled:opacity-50"
              >
                {diagnosticLoading ? uiText("確認中…") : uiText("再試行")}
              </button>
            )}
          </div>
        )}
        {!diagnosticStatus && diagnosticMid && diagnosticStatusError && (
          <button
            type="button"
            onClick={() => void updateDiagnostics({ enabled: true })}
            disabled={diagnosticSaving}
            className="mt-3 rounded-lg px-3 py-2 text-xs font-semibold text-[var(--vy-accent-contrast)] disabled:opacity-50"
            style={{ background: "var(--vy-accent)" }}
          >
            {diagnosticSaving
              ? uiText("有効化中…")
              : uiText("状態を取得できないまま診断ログをONにする")}
          </button>
        )}
        {entries.length > 0 && (
          <pre className="mt-3 max-h-56 overflow-auto rounded-xl bg-[var(--vy-bg)] p-3 text-[0.65rem] text-[var(--vy-text-dim)]">
            {JSON.stringify(entries, null, 2)}
          </pre>
        )}
        {issuePreview && (
          <div className="mt-3 rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface)] p-3">
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="text-xs font-medium">{uiText("GitHubへ送る内容のプレビュー")}</p>
              <button
                type="button"
                onClick={() => setIssuePreview(null)}
                className="text-xs text-[var(--vy-text-dim)] hover:text-[var(--vy-text)]"
              >
                {uiText("閉じる")}{" "}
              </button>
            </div>
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--vy-bg)] p-3 text-[0.65rem] text-[var(--vy-text-dim)]">
              {issuePreview.report}
            </pre>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(issuePreview.report)
                    .then(() => setMessage("Issue本文をコピーしました"))
                    .catch(() => setMessage("コピーに失敗しました"))
                }
                className="rounded-lg border border-[var(--vy-border)] px-3 py-1.5 text-xs"
              >
                {uiText("本文をコピー")}{" "}
              </button>
              {issuePreview.issueUrl && (
                <button
                  type="button"
                  onClick={() =>
                    window.open(issuePreview.issueUrl, "_blank", "noopener,noreferrer")
                  }
                  className="rounded-lg bg-[var(--vy-accent)] px-3 py-1.5 text-xs font-medium text-white"
                >
                  {uiText("GitHubを開く")}{" "}
                </button>
              )}
            </div>
            {issuePreview.delivery === "copy" && (
              <p className="mt-2 text-[0.65rem] text-[var(--vy-text-dim)]">
                {uiText(
                  "内容が長いためURLには埋め込まず、本文をコピーしてGitHubへ貼り付けます。",
                )}{" "}
              </p>
            )}
          </div>
        )}
      </Section>
      {message && <p className="mt-3 text-xs text-[var(--vy-text-dim)]">{message}</p>}
    </>
  );
}
