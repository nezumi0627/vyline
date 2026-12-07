import { tr as uiText } from "@/i18n";
import { useState, useEffect } from "react";
import { api } from "@/api/client";
import { useStore } from "@/lib/store";
import { resolveDiagnosticsMid } from "@/lib/diagnosticsMid";
import { Row, Card, Section } from "@/components/settings/shared";

export function HandoffSection() {
  const mid = useStore((s) => s.self.mid);
  const accountId = useStore((s) => s.accountId);
  const updateSelf = useStore((s) => s.updateSelf);
  const [resolvedProfile, setResolvedProfile] = useState<{
    accountId: string;
    mid: string;
  } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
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
              data-variant="secondary"
              data-size="sm"
              className="vy-button"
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
              data-variant="secondary"
              data-size="sm"
              className="vy-button"
            >
              {uiText("インポート")}{" "}
            </button>
          </Row>
        </Card>
      </Section>
      {message && <p className="mt-3 text-xs text-[var(--vy-text-dim)]">{message}</p>}
    </>
  );
}
