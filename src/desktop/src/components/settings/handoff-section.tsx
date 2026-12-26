import { tr as uiText } from "@/i18n";
import { useState } from "react";
import { api } from "@/api/client";
import { useStore } from "@/lib/store";
import { fileToBase64 } from "@/utils/base64";
import { useResolvedDiagnosticsMid } from "@/lib/diagnosticsMid";
import { downloadBlob } from "@/utils/clipboard";
import { Row, Card, Section } from "@/components/settings/shared";

export function HandoffSection() {
  const diagnosticMid = useResolvedDiagnosticsMid();
  const [message, setMessage] = useState<string | null>(null);
  const exportHandoff = async () => {
    if (!diagnosticMid)
      return setMessage("MIDを取得できていません。同期完了後に再試行してください");
    try {
      const result = await api.handoff.export(diagnosticMid);
      if (!result.ok) throw new Error("引継ぎZIPの作成に失敗しました");
      const bytes = Uint8Array.from(atob(result.archiveBase64), (char) => char.charCodeAt(0));
      downloadBlob(new Blob([bytes], { type: "application/zip" }), result.filename);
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
      try {
        const data = await fileToBase64(file);
        const result = await api.handoff.import(diagnosticMid, data, "overwrite");
        if (result.ok) await useStore.getState().refreshPreferences();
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
