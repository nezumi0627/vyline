import { tr as uiText } from "@/i18n";
import { useStore } from "@/lib/store";
import { Toggle } from "@/components/vy-ui";
import { Row, Card, Section } from "@/components/settings/shared";

export function UpdatesSection() {
  const settings = useStore((s) => s.settings);
  const updateSetting = useStore((s) => s.updateSetting);
  const setScreen = useStore((s) => s.setScreen);

  return (
    <Section title={uiText("更新")} desc={uiText("Stable版とBeta版の更新チャンネルを管理します")}>
      <Card>
        <Row
          title={uiText("Beta版を受け取る")}
          desc={uiText("OFFはStable版のみ、ONはStable版を含まないプレリリース版のみを確認します。")}
        >
          <Toggle
            checked={settings.receiveBetaUpdates ?? false}
            onChange={(value) => updateSetting("receiveBetaUpdates", value)}
            label={uiText("Beta版を受け取る")}
          />
        </Row>
        <Row
          title={uiText("更新通知を表示")}
          desc={uiText("選択中のチャンネルに新しい版があるとサイドバーに通知します。")}
        >
          <Toggle
            checked={settings.updateNotificationsEnabled ?? true}
            onChange={(value) => updateSetting("updateNotificationsEnabled", value)}
            label={uiText("更新通知を表示")}
          />
        </Row>
      </Card>
      <button
        type="button"
        onClick={() => setScreen("updater")}
        className="mt-4 rounded-lg border border-[var(--vy-border)] px-4 py-2 text-sm font-medium hover:bg-[var(--vy-surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)]"
      >
        {uiText("更新を確認")}
      </button>
    </Section>
  );
}
