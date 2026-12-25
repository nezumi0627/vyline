import { tr as uiText, getIntlLocale } from "@/i18n";
import { useState, useEffect } from "react";
import { api } from "@/api/client";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { AccountSettings, SavedSession } from "@vyline/types";
import { Row, Card, Section } from "@/components/settings/shared";

const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 24 * SECONDS_PER_HOUR;
const TOKEN_REFRESH_PRESETS = [
  30 * SECONDS_PER_DAY,
  7 * SECONDS_PER_DAY,
  3 * SECONDS_PER_DAY,
  SECONDS_PER_DAY,
  6 * SECONDS_PER_HOUR,
  SECONDS_PER_HOUR,
];

function formatTokenLead(seconds: number, locale: string): string {
  const wholeDays = seconds >= SECONDS_PER_DAY && seconds % SECONDS_PER_DAY === 0;
  const amount = Math.round(seconds / (wholeDays ? SECONDS_PER_DAY : SECONDS_PER_HOUR));
  if (locale === "ja") return `${amount}${wholeDays ? "日" : "時間"}`;
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: wholeDays ? "day" : "hour",
    unitDisplay: "long",
  }).format(amount);
}

function formatTokenSchedule(timestamp: number, locale: string): string {
  const date = new Date(timestamp);
  const absolute = date.toLocaleString(getIntlLocale(), {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const diff = timestamp - Date.now();
  if (diff <= 0) return uiText("{{time}}（次回の監視・起動時に更新）", { time: absolute });
  const days = Math.floor(diff / 86_400_000);
  const hours = Math.max(1, Math.floor(diff / 3_600_000));
  const relative = new Intl.RelativeTimeFormat(locale).format(
    days >= 1 ? days : hours,
    days >= 1 ? "day" : "hour",
  );
  return uiText("{{time}}（約{{relative}}）", { time: absolute, relative });
}

export function SessionSection() {
  const accountId = useStore((s) => s.accountId);
  const selfMid = useStore((s) => s.self.mid);
  const [accountSettings, setAccountSettings] = useState<AccountSettings | null>(null);
  const [session, setSession] = useState<SavedSession | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    const load = async () => {
      const res = await api.auth.sessions();
      if (cancelled) return;
      if (!res.ok) throw new Error();
      const current = res.sessions.find((item) => item.accountId === accountId) ?? null;
      setSession(current);
      const mid = current?.mid ?? selfMid;
      if (!mid) return;
      const settingsRes = await api.settings.account(mid);
      if (cancelled) return;
      if (!settingsRes.ok) throw new Error();
      setAccountSettings(settingsRes.settings);
      setMessage(null);
    };
    load().catch(() => {
      if (!cancelled) setMessage("設定を読み込めませんでした");
    });
    return () => {
      cancelled = true;
    };
  }, [accountId, selfMid]);

  const saveRefreshLead = async (seconds: number) => {
    const mid = session?.mid ?? selfMid;
    if (!mid || !accountSettings || saving) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await api.settings.saveAccount(mid, {
        auth: { ...accountSettings.auth, tokenRefreshLeadSeconds: seconds },
      });
      if (!res.ok) throw new Error(uiText("設定の保存に失敗しました"));
      setAccountSettings(res.settings);
      setMessage(uiText("自動更新タイミングを保存しました"));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : uiText("設定の保存に失敗しました"));
    } finally {
      setSaving(false);
    }
  };

  const language = getIntlLocale();
  const locale = language === "en" || language === "th" ? language : "ja";
  const leadSeconds = accountSettings?.auth.tokenRefreshLeadSeconds ?? 7 * SECONDS_PER_DAY;
  const lead = formatTokenLead(leadSeconds, locale);
  const plannedRefreshAt = session?.tokenRefreshAt
    ? session.tokenRefreshAt - leadSeconds * 1000
    : null;

  return (
    <Section
      title={uiText("ログイン・セッション")}
      desc={uiText("LINE の access token を再ログインなしで安全に更新するタイミングを管理します")}
    >
      <Card>
        <div className="py-4">
          <p className="text-sm font-medium">{uiText("Access token の自動更新")}</p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--vy-text-dim)]">
            {uiText(
              "Vyline を常時起動していなくても、起動時に期限を確認します。選んだ余裕幅に入っていれば、保存済み refresh token で先に更新してからセッションを復元します。",
            )}{" "}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {TOKEN_REFRESH_PRESETS.map((seconds) => (
              <button
                key={seconds}
                type="button"
                disabled={saving || !accountSettings}
                onClick={() => void saveRefreshLead(seconds)}
                className={cn(
                  "rounded-xl border px-3.5 py-2 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                  leadSeconds === seconds
                    ? "border-[var(--vy-accent)] bg-[color-mix(in_oklab,var(--vy-accent)_14%,transparent)] text-[var(--vy-accent)]"
                    : "border-[var(--vy-border)] hover:bg-[var(--vy-surface-2)]",
                )}
              >
                {uiText("{{duration}}前", { duration: formatTokenLead(seconds, locale) })}
              </button>
            ))}
          </div>
        </div>
        <Row
          title={uiText("現在の設定")}
          desc={uiText("LINE の更新目安の{{duration}}前から更新を試します", { duration: lead })}
        >
          <span className="text-xs font-medium text-[var(--vy-text)]">
            {TOKEN_REFRESH_PRESETS.includes(leadSeconds)
              ? uiText("{{duration}}前", { duration: lead })
              : uiText("カスタム")}
          </span>
        </Row>
        <Row
          title={uiText("次回の更新目安")}
          desc={uiText("LINE が返した更新時刻と現在の設定から算出した目安です")}
        >
          <span className="max-w-[260px] text-right text-xs text-[var(--vy-text-dim)]">
            {plannedRefreshAt
              ? formatTokenSchedule(plannedRefreshAt, locale)
              : uiText("更新時刻をまだ取得できていません")}
          </span>
        </Row>
        <Row
          title={uiText("自動更新の状態")}
          desc={uiText("端末認証が LINE 側で解除された場合のみ、再ログインが必要です")}
        >
          <span className="text-xs font-medium">
            {session?.hasRefreshToken ? uiText("自動更新できます") : uiText("refresh token 未保存")}
          </span>
        </Row>
      </Card>
      {message && <p className="mt-3 text-xs text-[var(--vy-text-dim)]">{message}</p>}
    </Section>
  );
}
