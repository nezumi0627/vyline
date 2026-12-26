import { tr as uiText } from "@/i18n";
import { useState } from "react";
import { api } from "@/api/client";
import { useStore } from "@/lib/store";
import { Toggle } from "@/components/vy-ui";
import { Row, Card, Section } from "@/components/settings/shared";
import { disableWebPush, enableWebPush } from "@/lib/pushClient";
import { shouldHidePushContent } from "@/lib/pushHide";

export function NotificationsSection() {
  const settings = useStore((s) => s.settings);
  const updateSetting = useStore((s) => s.updateSetting);
  const accountId = useStore((s) => s.accountId);
  const chats = useStore((s) => s.chats);
  const demoMode = useStore((s) => s.demoMode);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const toggle = async () => {
    if (demoMode) {
      const next = !settings.notificationsEnabled;
      updateSetting("notificationsEnabled", next);
      setMsg(
        next ? uiText("通知を有効にしました（デモ）") : uiText("通知を無効にしました（デモ）"),
      );
      return;
    }
    if (!accountId) {
      setMsg(uiText("ログインが必要です"));
      return;
    }
    const next = !settings.notificationsEnabled;
    setSaving(true);
    setMsg(null);
    try {
      const res = await api.line.setNotificationsEnabled(accountId, next);
      if (!res.ok) throw new Error(res.error ?? uiText("失敗"));
      updateSetting("notificationsEnabled", next);
      // マスタースイッチが無効のままなら通知は鳴らないので明示する
      if (next && res.masterEnable === false) {
        setMsg(
          uiText("有効化しました（ただし Settings の通知マスターが無効のため端末には届きません）"),
        );
      } else {
        setMsg(next ? uiText("通知を有効にしました") : uiText("通知を無効にしました"));
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Section title={uiText("通知")} desc={uiText("モバイルプッシュ通知とブラウザ通知を管理します")}>
      <Card>
        <Row
          title={uiText("通知を有効にする")}
          desc={uiText("OFF にすると LINE からのプッシュ通知を一時停止します")}
        >
          <Toggle
            checked={settings.notificationsEnabled}
            onChange={toggle}
            label={uiText("通知を有効にする")}
            disabled={saving || (!accountId && !demoMode)}
          />
        </Row>
        <Row title={uiText("Web通知")} desc={uiText("ブラウザの通知で新着メッセージを知らせます")}>
          <Toggle
            checked={settings.webNotificationsEnabled ?? false}
            onChange={(v) => {
              updateSetting("webNotificationsEnabled", v);
              // Demo mode shares the browser's single push subscription:
              // never subscribe/unsubscribe the real account from here.
              if (!accountId || demoMode) return;
              if (v) {
                void enableWebPush(accountId, {
                  hideContent: shouldHidePushContent(settings),
                  mutedChatIds: chats.filter((chat) => chat.muted).map((chat) => chat.id),
                }).then((result) => {
                  if (!result.ok) setMsg(uiText("Web通知を有効にできませんでした"));
                });
              } else {
                void disableWebPush(accountId);
              }
            }}
            label={uiText("Web通知")}
          />
        </Row>
        <Row title={uiText("通知の内容を隠す")} desc={uiText("通知にメッセージ本文を表示しません")}>
          <Toggle
            checked={settings.hideNotificationContent ?? true}
            onChange={(v) => {
              updateSetting("hideNotificationContent", v);
              // Keep the server-side subscription flag in sync so Web Push
              // payloads honour the same privacy choice as in-page ones.
              if (
                settings.webNotificationsEnabled &&
                accountId &&
                !demoMode &&
                typeof Notification !== "undefined" &&
                Notification.permission === "granted"
              ) {
                void enableWebPush(accountId, {
                  hideContent: shouldHidePushContent({
                    hideNotificationContent: v,
                    streamerMode: settings.streamerMode,
                  }),
                  mutedChatIds: chats.filter((chat) => chat.muted).map((chat) => chat.id),
                }).then((result) => {
                  setMsg(result.ok ? null : uiText("設定の保存に失敗しました"));
                });
              }
            }}
            label={uiText("通知の内容を隠す")}
          />
        </Row>
      </Card>
      {msg && <p className="mt-3 text-xs text-[var(--vy-text-dim)]">{msg}</p>}
    </Section>
  );
}
