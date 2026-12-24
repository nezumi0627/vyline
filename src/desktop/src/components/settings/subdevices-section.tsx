import { tr as uiText } from "@/i18n";
import { useState, useEffect } from "react";
import { api } from "@/api/client";
import { useStore } from "@/lib/store";
import { QRCodeSVG } from "qrcode.react";
import { Row, Card, Section, formatRelativeTime } from "@/components/settings/shared";

export function SubdevicesSection() {
  const accountId = useStore((s) => s.accountId);
  const demoMode = useStore((s) => s.demoMode);
  const [pairingUrl, setPairingUrl] = useState<string | null>(null);
  const [devices, setDevices] = useState<
    Awaited<ReturnType<typeof api.subdevices.list>>["devices"]
  >(() =>
    demoMode
      ? [
          {
            id: "demo-tablet",
            accountId: "demo",
            name: "デモ iPad",
            platform: "ios",
            createdAt: new Date().toISOString(),
            blocked: false,
            lastSeenAt: new Date().toISOString(),
          },
        ]
      : [],
  );
  const [message, setMessage] = useState<string | null>(null);

  const load = async () => {
    const res = await api.subdevices.list();
    if (res.ok) setDevices(res.devices ?? []);
  };
  useEffect(() => {
    if (demoMode) return;
    void load();
  }, [demoMode]);

  useEffect(() => {
    if (!pairingUrl || demoMode) return;
    const timer = window.setInterval(() => {
      void api.subdevices.list().then((res) => {
        if (res.ok) setDevices(res.devices ?? []);
      });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [pairingUrl, demoMode]);

  useEffect(() => {
    if (!pairingUrl) return;
    const timer = window.setInterval(() => {
      void api.subdevices.list().then((res) => {
        if (res.ok) setDevices(res.devices ?? []);
      });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [pairingUrl]);

  const startPairing = async () => {
    if (demoMode) {
      setPairingUrl("https://vyline.invalid/demo-pairing");
      setMessage("デモ用QRコードです。実際の端末とは接続しません（2分間有効）");
      return;
    }
    if (!accountId) return setMessage("LINEログインが必要です");
    const res = await api.subdevices.createPairing(accountId, window.location.origin);
    if (!res.ok || !res.token) return setMessage(res.error ?? "QRコードを作成できませんでした");
    if (!res.pairingUrl) {
      setPairingUrl(null);
      setMessage(
        res.lanAccessRequired
          ? "LAN接続が無効です。VYLINE_LAN_ACCESS=true で再起動してからQRを表示してください"
          : "スマホから到達できるURLを作成できませんでした。PCとスマホが同じLANに接続されているか確認してください",
      );
      return;
    }
    setPairingUrl(res.pairingUrl);
    setMessage("スマホの標準カメラでQRコードを読み込んでください（2分間有効）");
  };

  const action = async (id: string, kind: "remove" | "block" | "unblock") => {
    if (kind === "remove" && !window.confirm(uiText("この端末を削除しますか？再認証は可能です。")))
      return;
    if (
      kind === "block" &&
      !window.confirm(uiText("この端末をブロックしますか？解除するまで再認証できません。"))
    )
      return;
    if (demoMode) {
      setDevices((current) =>
        kind === "remove"
          ? (current ?? []).filter((device) => device.id !== id)
          : (current ?? []).map((device) =>
              device.id === id ? { ...device, blocked: kind === "block" } : device,
            ),
      );
      setMessage(
        kind === "remove"
          ? "デモ端末を削除しました"
          : kind === "block"
            ? "デモ端末をブロックしました"
            : "デモ端末のブロックを解除しました",
      );
      return;
    }
    if (kind === "remove") await api.subdevices.remove(id);
    if (kind === "block") await api.subdevices.block(id);
    if (kind === "unblock") await api.subdevices.unblock(id);
    await load();
  };

  return (
    <Section
      title={uiText("サブデバイス")}
      desc={uiText("PCで認証したスマホ・タブレットからVylineを利用します")}
    >
      <div className="space-y-4">
        <Card>
          <Row
            title={uiText("新しい端末を接続")}
            desc={uiText("QRコードは一度だけ利用でき、2分で期限切れになります")}
          >
            <button
              type="button"
              onClick={() => void startPairing()}
              data-variant="primary"
              data-size="sm"
              className="vy-button"
            >
              {uiText("QRを表示")}{" "}
            </button>
          </Row>
        </Card>
        <Card>
          <p className="py-1 text-xs leading-relaxed text-[var(--vy-text-dim)]">
            {uiText(
              "LAN接続を使う場合、通信は平文 HTTP です。同じネットワーク上の誰でもセッションやメッセージ内容を読み取れる可能性があります。外出先からの利用は Tailscale などのプライベートネットワークを使い、ポートをインターネットへ直接公開しないでください。",
            )}
          </p>
        </Card>
        {pairingUrl && (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-[var(--vy-border)] bg-white p-5 text-center">
            <QRCodeSVG value={pairingUrl} size={220} includeMargin />
            <p className="max-w-sm text-xs text-slate-600">{message}</p>
            <button
              type="button"
              onClick={() => setPairingUrl(null)}
              className="text-xs text-slate-500 underline"
            >
              {uiText("閉じる")}{" "}
            </button>
          </div>
        )}
        {message && !pairingUrl && <p className="text-xs text-[var(--vy-text-dim)]">{message}</p>}
        <Card>
          {(devices ?? []).length === 0 && (
            <p className="py-4 text-sm text-[var(--vy-text-dim)]">
              {uiText("接続中のサブデバイスはありません。")}{" "}
            </p>
          )}
          {(devices ?? []).map((device) => (
            <div key={device.id} className="flex items-center justify-between gap-3 py-3.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">
                  {device.name}
                  {device.blocked ? uiText("（ブロック中）") : ""}
                </p>
                <p className="text-xs text-[var(--vy-text-dim)]">
                  {device.lastSeenAt
                    ? `${device.platform} · 最終接続 ${formatRelativeTime(Date.parse(device.lastSeenAt))}`
                    : device.platform}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button
                  type="button"
                  onClick={() => void action(device.id, device.blocked ? "unblock" : "block")}
                  className="rounded-lg border border-[var(--vy-border)] px-2 py-1 text-xs"
                >
                  {device.blocked ? uiText("解除") : uiText("ブロック")}
                </button>
                <button
                  type="button"
                  onClick={() => void action(device.id, "remove")}
                  className="rounded-lg border border-[var(--vy-danger)] px-2 py-1 text-xs text-[var(--vy-danger)]"
                >
                  {uiText("削除")}{" "}
                </button>
              </div>
            </div>
          ))}
        </Card>
      </div>
    </Section>
  );
}
