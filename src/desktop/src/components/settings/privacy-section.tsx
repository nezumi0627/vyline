import { tr as uiText } from "@/i18n";
import { useState, useEffect } from "react";
import { api } from "@/api/client";
import { useStore } from "@/lib/store";
import { enableWebPush } from "@/lib/pushClient";
import { shouldHidePushContent } from "@/lib/pushHide";
import { Toggle, Avatar, Button, TextField } from "@/components/vy-ui";
import { Row, Card, Section } from "@/components/settings/shared";

export function PrivacySection() {
  const settings = useStore((s) => s.settings);
  const updateSetting = useStore((s) => s.updateSetting);
  const accountId = useStore((s) => s.accountId);

  /** 平文への自動切り替えの変更には確認を入れる。オンにするときは警告する。 */
  const handlePlainAutoFallbackChange = (v: boolean) => {
    const ok = window.confirm(
      v
        ? "オンにすると、暗号化（E2EE）に対応していない相手へのメッセージが、確認なしで暗号化なし（平文）で送信されることがあります。オンにしますか？"
        : "オフにすると、暗号化できない相手への送信では、毎回確認が出ます。オフにしますか？",
    );
    if (ok) updateSetting("plainSendAutoFallback", v);
  };
  const chats = useStore((s) => s.chats);
  const demoMode = useStore((s) => s.demoMode);
  const [proxyUrl, setProxyUrl] = useState(settings.proxyUrl);
  const [proxyMsg, setProxyMsg] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<Array<{ mid: string; name?: string; avatarUrl?: string }>>(
    [],
  );
  const [blockedLoading, setBlockedLoading] = useState(false);
  const [unblocking, setUnblocking] = useState<Set<string>>(new Set());

  const applyProxy = async () => {
    if (!accountId && !demoMode) return;
    const enabled = useStore.getState().settings.proxyEnabled;
    updateSetting("proxyUrl", proxyUrl);
    if (demoMode) {
      setProxyMsg(
        enabled
          ? uiText("プロキシを適用しました（デモ）")
          : uiText("プロキシを無効化しました（デモ）"),
      );
      return;
    }
    try {
      const res = await api.line.setProxySettings(accountId!, enabled, proxyUrl);
      setProxyMsg(
        res.ok
          ? enabled
            ? uiText("プロキシを適用しました")
            : uiText("プロキシを無効化しました")
          : (res.error ?? uiText("失敗")),
      );
    } catch (err) {
      setProxyMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const loadBlocked = async () => {
    if (!accountId && !demoMode) return;
    setBlockedLoading(true);
    if (demoMode) {
      await new Promise((resolve) => window.setTimeout(resolve, 350));
      setBlocked([{ mid: "demo-blocked-user", name: "ブロック済みデモ" }]);
      setBlockedLoading(false);
      return;
    }
    try {
      const res = await api.line.getBlockedContactIds(accountId!);
      const mids = res.ok ? (res.mids ?? []) : [];
      // プロフィール取得
      const withProfiles = await Promise.all(
        mids.map(async (mid) => {
          try {
            const prof = await api.line.getContact(accountId!, mid);
            if (!prof.ok) return { mid };
            return {
              mid,
              name: prof.profile?.displayName,
              avatarUrl: prof.profile?.thumbnailUrl,
            };
          } catch {
            return { mid };
          }
        }),
      );
      setBlocked(withProfiles);
    } catch {
      setBlocked([]);
    } finally {
      setBlockedLoading(false);
    }
  };

  useEffect(() => {
    void loadBlocked();
    // アカウントを切り替えたときも、ブロック一覧を古い内容のまま表示しない。
  }, [accountId, demoMode]);

  const handleUnblock = async (mid: string) => {
    if ((!accountId && !demoMode) || unblocking.has(mid)) return;
    setUnblocking((s) => new Set(s).add(mid));
    if (demoMode) {
      setBlocked((prev) => prev.filter((b) => b.mid !== mid));
      setUnblocking(new Set());
      setProxyMsg(uiText("ブロックを解除しました（デモ）"));
      return;
    }
    try {
      const res = await api.line.unblockContact(accountId!, mid);
      if (res.ok) {
        setBlocked((prev) => prev.filter((b) => b.mid !== mid));
        useStore.setState((st) => ({
          blockedMids: st.blockedMids.filter((m) => m !== mid),
        }));
      }
    } catch {
      /* ignore */
    } finally {
      setUnblocking((s) => {
        const next = new Set(s);
        next.delete(mid);
        return next;
      });
    }
  };

  return (
    <Section title={uiText("プライバシー")} desc={uiText("プロキシ・ブロック")}>
      <Card>
        <Row
          title={uiText("配信者モード")}
          desc={uiText("一覧・ヘッダーの名前を「友だち／グループ」に伏せ、通知の内容も隠します")}
        >
          <Toggle
            checked={settings.streamerMode}
            onChange={(v) => {
              updateSetting("streamerMode", v);
              // 配信者モードの切替をプッシュ購読へ反映する。実効フラグは
              // 「通知の内容を隠す」OR 配信者モードなので、ON にすれば
              // プッシュ通知は汎用表示（名前・アイコンなし）になる。
              if (
                settings.webNotificationsEnabled &&
                accountId &&
                !demoMode &&
                typeof Notification !== "undefined" &&
                Notification.permission === "granted"
              ) {
                void enableWebPush(accountId, {
                  hideContent: shouldHidePushContent({
                    hideNotificationContent: settings.hideNotificationContent,
                    streamerMode: v,
                  }),
                  mutedChatIds: chats.filter((chat) => chat.muted).map((chat) => chat.id),
                });
              }
            }}
            label={uiText("配信者モード")}
          />
        </Row>
        {settings.streamerMode && (
          <>
            <Row
              title={uiText("名前を隠す")}
              desc={uiText("友だち・グループ・メンバーの名前を伏せます")}
            >
              <Toggle
                checked={settings.streamerMaskNames}
                onChange={(v) => updateSetting("streamerMaskNames", v)}
                label={uiText("名前を隠す")}
              />
            </Row>
            <Row title={uiText("アイコンを隠す")} desc={uiText("プロフィール画像を伏せます")}>
              <Toggle
                checked={settings.streamerMaskAvatars}
                onChange={(v) => updateSetting("streamerMaskAvatars", v)}
                label={uiText("アイコンを隠す")}
              />
            </Row>
            <Row title={uiText("URLを隠す")} desc={uiText("メッセージ内のURLを伏せます")}>
              <Toggle
                checked={settings.streamerMaskUrls}
                onChange={(v) => updateSetting("streamerMaskUrls", v)}
                label={uiText("URLを隠す")}
              />
            </Row>
          </>
        )}
        <Row
          title={uiText("プロキシを使う")}
          desc={uiText("HTTP/HTTPS/SOCKS（例: http://127.0.0.1:7890）")}
        >
          <Toggle
            checked={settings.proxyEnabled}
            onChange={(v) => updateSetting("proxyEnabled", v)}
            label={uiText("プロキシを使う")}
          />
        </Row>
        <div className="py-3.5">
          <p className="text-sm font-medium">{uiText("プロキシ URL")}</p>
          <div className="mt-2 flex gap-2">
            <TextField
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder={uiText("http://127.0.0.1:7890")}
              className="flex-1"
            />
            <Button variant="primary" onClick={() => void applyProxy()}>
              {uiText("適用")}{" "}
            </Button>
          </div>
          {proxyMsg && <p className="mt-2 text-xs text-[var(--vy-text-dim)]">{proxyMsg}</p>}
        </div>
      </Card>

      <Card>
        <Row
          title={uiText("暗号化なしで自動送信")}
          desc={uiText(
            "暗号化（E2EE）に対応していない相手に、確認なしで暗号化なし（平文）で送信します。オフのときは送信前に確認が出ます。",
          )}
        >
          <Toggle
            checked={settings.plainSendAutoFallback}
            onChange={handlePlainAutoFallbackChange}
            label={uiText("暗号化なしで自動送信")}
          />
        </Row>
      </Card>

      {!settings.streamerMode && (
        <div className="mt-4">
          <Card>
            <div className="py-3.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium">{uiText("ブロックリスト")}</p>
                <button
                  type="button"
                  disabled={(!accountId && !demoMode) || blockedLoading}
                  onClick={() => void loadBlocked()}
                  className="rounded-lg border border-[var(--vy-border)] px-2.5 py-1 text-xs disabled:opacity-50"
                >
                  {blockedLoading ? uiText("取得中…") : uiText("取得")}
                </button>
              </div>
              {blocked.length === 0 ? (
                <p className="mt-2 text-xs text-[var(--vy-text-dim)]">
                  {uiText("未取得、または 0 件")}
                </p>
              ) : (
                <ul className="vy-scroll mt-2 max-h-64 space-y-1 overflow-y-auto">
                  {blocked.map((b) => (
                    <li
                      key={b.mid}
                      className="flex items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-[var(--vy-surface-2)]"
                    >
                      <Avatar
                        glyph={b.name?.charAt(0)?.toUpperCase() ?? "?"}
                        color="var(--vy-accent)"
                        size={32}
                        imageUrl={b.avatarUrl}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium">
                          {b.name || `${b.mid.slice(0, 14)}…`}
                        </p>
                        <p className="truncate font-mono text-[11px] text-[var(--vy-text-dim)]">
                          {b.mid}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={unblocking.has(b.mid)}
                        onClick={() => void handleUnblock(b.mid)}
                        className="shrink-0 rounded-lg border border-[var(--vy-border)] px-2.5 py-1 text-[11px] font-medium text-[var(--vy-text-dim)] transition-colors hover:border-[var(--vy-danger)] hover:text-[var(--vy-danger)] disabled:opacity-40"
                      >
                        {unblocking.has(b.mid) ? "…" : uiText("解除")}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>
        </div>
      )}
    </Section>
  );
}
