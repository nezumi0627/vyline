import { tr as uiText, UI_LANGUAGES, changeUiLanguage } from "@/i18n";
import { useState, useEffect } from "react";
import { api } from "@/api/client";
import { CHAT_SORT_LABELS, useStore } from "@/lib/store";
import type { AnimationMode, UiLanguage } from "@/lib/store-types";
import { cn } from "@/lib/utils";
import { BetaSection } from "@/components/beta-consent";
import { SupportSection } from "@/components/support-section";
import { Toggle, Avatar } from "@/components/vy-ui";
import { PremiumBadge } from "@/components/premium-badge";
import {
  IconArrowLeft,
  IconEye,
  IconPalette,
  IconShield,
  IconSettings,
  IconEdit,
  IconChevron,
  IconSpark,
  IconBell,
  IconHardDrive,
  IconDownload,
  IconUpdate,
} from "@/components/icons";
import { takeSettingsSection } from "@/lib/settingsSection";
import { Row, Card, Section } from "@/components/settings/shared";
import { ThemeSectionWithPreview } from "@/components/settings/theme-section";
import { NotificationsSection } from "@/components/settings/notifications-section";
import { UpdatesSection } from "@/components/settings/updates-section";
import { PrivacySection } from "@/components/settings/privacy-section";
import { SessionSection } from "@/components/settings/session-section";
import { AdvancedSection } from "@/components/settings/advanced-section";
import { SubdevicesSection } from "@/components/settings/subdevices-section";
import { StorageSection } from "@/components/settings/storage-section";
import { VylineBackupPanel } from "@/components/settings/backup-panel";
import { InfoSection } from "@/components/settings/info-section";
import { HandoffSection } from "@/components/settings/handoff-section";
import { PluginsSection } from "@/components/settings/plugins-section";
import { ReadDisabledChatList } from "@/components/settings/read-disabled-chat-list";

function revokeBlobUrl(value?: string): void {
  if (value?.startsWith("blob:")) URL.revokeObjectURL(value);
}

type SettingsSectionId =
  | "profile"
  | "read"
  | "display"
  | "theme"
  | "privacy"
  | "session"
  | "notifications"
  | "updates"
  | "advanced"
  | "subdevices"
  | "storage"
  | "backup"
  | "info"
  | "beta"
  | "handoff"
  | "support"
  | "plugins";

type NavItem = { key: SettingsSectionId; label: string; icon: React.ReactNode };
const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: "アカウント",
    items: [
      { key: "profile", label: "プロフィール", icon: <IconEdit size={18} /> },
      { key: "session", label: "ログイン・セッション", icon: <IconShield size={18} /> },
    ],
  },
  {
    title: "トークと表示",
    items: [
      { key: "read", label: "既読", icon: <IconEye size={18} /> },
      { key: "display", label: "表示", icon: <IconSettings size={18} /> },
    ],
  },
  {
    title: "外観",
    items: [{ key: "theme", label: "テーマ", icon: <IconPalette size={18} /> }],
  },
  {
    title: "通知",
    items: [{ key: "notifications", label: "通知", icon: <IconBell size={18} /> }],
  },
  {
    title: "プライバシー",
    items: [{ key: "privacy", label: "プライバシー", icon: <IconShield size={18} /> }],
  },
  {
    title: "データ",
    items: [
      { key: "storage", label: "ストレージ", icon: <IconHardDrive size={18} /> },
      { key: "backup", label: "バックアップ", icon: <IconDownload size={18} /> },
      { key: "handoff", label: "引継ぎ・診断", icon: <IconDownload size={18} /> },
      { key: "advanced", label: "高度な設定", icon: <IconChevron size={18} /> },
    ],
  },
  {
    title: "システム",
    items: [
      { key: "updates", label: "更新", icon: <IconUpdate size={18} /> },
      { key: "info", label: "情報", icon: <IconSpark size={18} /> },
      { key: "subdevices", label: "サブデバイス", icon: <IconSettings size={18} /> },
      { key: "plugins", label: "プラグイン", icon: <IconSpark size={18} /> },
      { key: "beta", label: "ベータ機能", icon: <IconSpark size={18} /> },
      { key: "support", label: "サポート", icon: <IconSpark size={18} /> },
    ],
  },
];
const NAV = NAV_GROUPS.flatMap((group) => group.items);

export function SettingsSections() {
  const setScreen = useStore((s) => s.setScreen);
  const settings = useStore((s) => s.settings);
  const animationMode = settings.animationMode ?? "vyline";
  const updateSetting = useStore((s) => s.updateSetting);
  const self = useStore((s) => s.self);
  const updateSelf = useStore((s) => s.updateSelf);
  const accountId = useStore((s) => s.accountId);
  const demoMode = useStore((s) => s.demoMode);
  const [section, setSection] = useState<SettingsSectionId>(
    () => (takeSettingsSection() as SettingsSectionId | null) ?? "read",
  );
  // デモでは実バックエンドを操作するプラグイン管理を出さない。
  const navGroups: typeof NAV_GROUPS = [];
  for (const group of NAV_GROUPS) {
    const items = demoMode ? group.items.filter((item) => item.key !== "plugins") : group.items;
    if (items.length > 0) navGroups.push({ ...group, items });
  }
  const navItems = navGroups.flatMap((group) => group.items);
  const [nameDraft, setNameDraft] = useState(self.name);
  const [statusDraft, setStatusDraft] = useState(self.status);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);

  useEffect(() => {
    if (section !== "profile" || demoMode || !accountId) return;
    let cancelled = false;
    setProfileLoading(true);
    void api.line
      .getProfile(accountId)
      .then((result) => {
        if (cancelled || useStore.getState().accountId !== accountId) return;
        if (!result.ok || !result.profile)
          throw new Error(uiText("プロフィールを取得できませんでした"));
        const profile = result.profile;
        const currentSelf = useStore.getState().self;
        updateSelf({
          mid: profile.mid,
          name: profile.displayName || currentSelf.name,
          status: profile.statusMessage ?? "",
          avatarUrl: profile.thumbnailUrl || currentSelf.avatarUrl,
          backgroundUrl: profile.backgroundUrl || currentSelf.backgroundUrl,
        });
        setNameDraft(profile.displayName || currentSelf.name);
        setStatusDraft(profile.statusMessage ?? "");
      })
      .catch((error) => {
        if (!cancelled) setProfileMsg(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) setProfileLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [section, accountId, demoMode, updateSelf]);

  const saveLineProfile = async () => {
    if (demoMode) {
      updateSelf({
        name: nameDraft.trim() || "デモユーザー",
        status: statusDraft,
      });
      setProfileMsg(uiText("デモプロフィールを更新しました"));
      return;
    }
    if (!accountId) {
      setProfileMsg(uiText("ログインが必要です"));
      return;
    }
    setProfileSaving(true);
    setProfileMsg(null);
    try {
      const body: {
        displayName?: string;
        statusMessage?: string;
      } = {
        displayName: nameDraft.trim(),
        statusMessage: statusDraft,
      };
      const res = await api.line.updateProfileAttributes(accountId, body);
      if (!res.ok || !res.profile) {
        setProfileMsg(
          res.ok === false
            ? ((res as { error?: string }).error ?? uiText("更新失敗"))
            : uiText("更新失敗"),
        );
        return;
      }
      updateSelf({
        name: res.profile.displayName || nameDraft,
        status: res.profile.statusMessage ?? statusDraft,
        birthday: res.profile.birthday?.display,
        avatarUrl: res.profile.thumbnailUrl || self.avatarUrl,
        mid: res.profile.mid,
        phoneticName: res.profile.phoneticName || self.phoneticName,
        backgroundUrl: res.profile.backgroundUrl || self.backgroundUrl,
        pictureStatus: res.profile.pictureStatus || self.pictureStatus,
        profileId: res.profile.profileId || self.profileId,
        premium: res.profile.premium ?? self.premium,
      });
      setProfileMsg(uiText("LINE プロフィールを更新しました"));
    } catch (err) {
      setProfileMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setProfileSaving(false);
    }
  };

  const onPickAvatar = async (file: File | null) => {
    if (!file || (!accountId && !demoMode)) return;
    if (demoMode) {
      revokeBlobUrl(self.avatarUrl);
      updateSelf({ avatarUrl: URL.createObjectURL(file) });
      setProfileMsg(uiText("デモアイコンを更新しました"));
      return;
    }
    setProfileSaving(true);
    setProfileMsg(null);
    try {
      const buf = await file.arrayBuffer();
      const res = await api.line.updateProfileImage(accountId!, buf, file.type || "image/jpeg");
      if (useStore.getState().accountId !== accountId) return;
      if (res.ok && res.profile?.thumbnailUrl) {
        updateSelf({ avatarUrl: `${res.profile.thumbnailUrl}?t=${Date.now()}` });
        setProfileMsg(uiText("アイコンを更新しました"));
      } else {
        setProfileMsg(uiText("アイコン更新に失敗しました"));
      }
    } catch (err) {
      setProfileMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setProfileSaving(false);
    }
  };

  const onPickBackground = async (file: File | null) => {
    if (!file || (!accountId && !demoMode)) return;
    if (demoMode) {
      revokeBlobUrl(self.backgroundUrl);
      updateSelf({ backgroundUrl: URL.createObjectURL(file) });
      setProfileMsg(uiText("デモ背景を更新しました"));
      return;
    }
    setProfileSaving(true);
    setProfileMsg(null);
    try {
      const buf = await file.arrayBuffer();
      const res = await api.line.updateProfileBackground(
        accountId!,
        buf,
        file.type || "image/jpeg",
      );
      if (useStore.getState().accountId !== accountId) return;
      if (res.ok) {
        setProfileMsg(uiText("背景画像をアップロードしました"));
        // カバー URL は直後に取れないことがあるのでタイムスタンプ付きヒント
        updateSelf({
          backgroundUrl: res.backgroundUrl
            ? `${res.backgroundUrl.split("?")[0]}?t=${Date.now()}`
            : self.backgroundUrl
              ? `${self.backgroundUrl.split("?")[0]}?t=${Date.now()}`
              : self.backgroundUrl,
        });
      } else {
        setProfileMsg(res.error ?? uiText("背景更新に失敗しました"));
      }
    } catch (err) {
      setProfileMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setProfileSaving(false);
    }
  };

  return (
    <div className="flex h-dvh flex-col bg-[var(--vy-bg)]">
      {/* header */}
      <header className="flex items-center gap-3 border-b border-[var(--vy-border)] bg-[var(--vy-surface)] px-4 py-3">
        <button
          type="button"
          onClick={() => setScreen("chat")}
          aria-label={uiText("チャットに戻る")}
          className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--vy-text-dim)] transition-colors hover:bg-[var(--vy-surface-2)] hover:text-[var(--vy-text)] focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)] focus-visible:outline-none"
        >
          <IconArrowLeft size={20} />
        </button>
        <h1 className="text-lg font-semibold">{uiText("設定")}</h1>
      </header>

      <div className="mx-auto flex w-full max-w-5xl flex-1 overflow-hidden">
        {/* nav */}
        <nav className="vy-scroll hidden w-56 shrink-0 overflow-y-auto border-r border-[var(--vy-border)] p-3 md:block">
          {navGroups.map((group) => (
            <div key={group.title} className="mb-3">
              <p className="break-words px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-[var(--vy-text-dim)]">
                {uiText(group.title)}
              </p>
              {group.items.map((n) => (
                <button
                  key={n.key}
                  type="button"
                  onClick={() => setSection(n.key)}
                  className={cn(
                    "mb-1 flex min-w-0 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)] focus-visible:outline-none",
                    section === n.key
                      ? "text-[var(--vy-accent-contrast)]"
                      : "text-[var(--vy-text-dim)] hover:bg-[var(--vy-surface-2)] hover:text-[var(--vy-text)]",
                  )}
                  style={section === n.key ? { background: "var(--vy-accent)" } : undefined}
                >
                  {n.icon}
                  <span className="min-w-0 break-words">{uiText(n.label)}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>

        {/* mobile section chips */}
        <div className="flex w-full flex-col overflow-hidden">
          <div className="vy-scroll flex gap-2 overflow-x-auto border-b border-[var(--vy-border)] px-4 py-2 md:hidden">
            {navItems.map((n) => (
              <button
                key={n.key}
                type="button"
                onClick={() => setSection(n.key)}
                className={cn(
                  "shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                  section === n.key
                    ? "text-[var(--vy-accent-contrast)]"
                    : "bg-[var(--vy-surface-2)] text-[var(--vy-text-dim)]",
                )}
                style={section === n.key ? { background: "var(--vy-accent)" } : undefined}
              >
                {uiText(n.label)}
              </button>
            ))}
          </div>

          <div className="vy-scroll flex-1 overflow-y-auto px-4 py-6 md:px-8">
            <div key={section} className="vy-section-enter mx-auto max-w-2xl">
              {section === "profile" && (
                <Section
                  title={uiText("プロフィール")}
                  desc={uiText("アイコン・背景・表示名・ステータスを編集")}
                >
                  <div className="mb-4 overflow-hidden rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface)]">
                    <div
                      className="relative h-40 sm:h-48 bg-[color-mix(in_oklab,var(--vy-accent)_18%,var(--vy-surface-2))]"
                      style={
                        self.backgroundUrl
                          ? {
                              backgroundImage: `url(${self.backgroundUrl})`,
                              backgroundSize: "cover",
                              backgroundPosition: "center",
                            }
                          : undefined
                      }
                    >
                      <label className="absolute right-3 bottom-3 cursor-pointer rounded-lg bg-black/45 px-2.5 py-1 text-[0.7rem] font-medium text-white backdrop-blur hover:bg-black/60">
                        {uiText("背景を変更")}{" "}
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          disabled={profileSaving}
                          onChange={(e) => void onPickBackground(e.target.files?.[0] ?? null)}
                        />
                      </label>
                    </div>
                    {/* アイコンだけ背景に重ね、名前は背景の下に少し離して置く（行ごと上げると名前が背景と重なる） */}
                    <div className="flex items-start gap-4 px-4 pb-4">
                      <div className="relative -mt-10 shrink-0">
                        <Avatar
                          glyph={self.avatar}
                          color="var(--vy-accent)"
                          size={72}
                          imageUrl={self.avatarUrl}
                        />
                        <label className="absolute -right-1 -bottom-1 cursor-pointer rounded-full bg-[var(--vy-accent)] px-2 py-0.5 text-[0.65rem] font-semibold text-[var(--vy-accent-contrast)] shadow">
                          {uiText("変更")}{" "}
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            disabled={profileSaving}
                            onChange={(e) => void onPickAvatar(e.target.files?.[0] ?? null)}
                          />
                        </label>
                      </div>
                      <div className="min-w-0 flex-1 pt-3">
                        <div className="flex items-center gap-1.5">
                          <p className="truncate text-base font-semibold">{self.name}</p>
                          {self.premium?.active && <PremiumBadge size={14} compact />}
                        </div>
                        <p className="text-xs text-[var(--vy-text-dim)]">
                          {uiText("下の欄で表示名・ステメを編集")}{" "}
                        </p>
                      </div>
                    </div>
                  </div>
                  <Card>
                    <div className="py-3">
                      <label className="text-sm font-medium">{uiText("表示名")}</label>
                      <input
                        value={nameDraft}
                        disabled={profileLoading}
                        onChange={(e) => setNameDraft(e.target.value)}
                        className="mt-2 w-full rounded-lg border border-[var(--vy-border)] bg-[var(--vy-surface-2)] px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)]"
                      />
                    </div>
                    <div className="py-3">
                      <label className="text-sm font-medium">
                        {uiText("ステータスメッセージ")}
                      </label>
                      <input
                        value={statusDraft}
                        disabled={profileLoading}
                        onChange={(e) => setStatusDraft(e.target.value)}
                        className="mt-2 w-full rounded-lg border border-[var(--vy-border)] bg-[var(--vy-surface-2)] px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)]"
                      />
                    </div>
                  </Card>
                  <button
                    type="button"
                    disabled={profileLoading || profileSaving}
                    onClick={() => void saveLineProfile()}
                    className="mt-4 rounded-xl px-4 py-2.5 text-sm font-semibold text-[var(--vy-accent-contrast)] disabled:opacity-50"
                    style={{ background: "var(--vy-accent)" }}
                  >
                    {profileLoading
                      ? uiText("プロフィール取得中…")
                      : profileSaving
                        ? uiText("保存中…")
                        : uiText("LINE に保存")}
                  </button>
                  {profileMsg && (
                    <p className="mt-2 text-xs text-[var(--vy-text-dim)]">{profileMsg}</p>
                  )}
                </Section>
              )}

              {section === "read" && (
                <Section
                  title={uiText("既読")}
                  desc={uiText("既読の送信と表示をコントロールします")}
                >
                  <Card>
                    <Row
                      title={uiText("既読を送る")}
                      desc={uiText("OFF にすると相手に既読が表示されません")}
                    >
                      <Toggle
                        checked={settings.readReceipts}
                        onChange={(v) => updateSetting("readReceipts", v)}
                        label={uiText("既読を送る")}
                      />
                    </Row>
                    <Row
                      title={uiText("既読者一覧を表示")}
                      desc={uiText(
                        "グループで、自分のメッセージを読んだ人を折りたたみで表示します",
                      )}
                    >
                      <Toggle
                        checked={settings.showReaderList}
                        onChange={(v) => updateSetting("showReaderList", v)}
                        label={uiText("既読者一覧を表示")}
                      />
                    </Row>
                  </Card>
                  <ReadDisabledChatList />
                  <p className="mt-3 px-1 text-xs leading-relaxed text-[var(--vy-text-dim)]">
                    {uiText(
                      "DM では「既読」の文字のみを表示します（チェックマークは使いません）。グループでは 「既読 3」のように人数を表示します。",
                    )}{" "}
                  </p>
                </Section>
              )}

              {section === "display" && (
                <Section
                  title={uiText("表示")}
                  desc={uiText("レイアウトの密度や入力挙動を調整します")}
                >
                  <Card>
                    <Row
                      title={uiText("言語")}
                      desc={uiText(
                        "アプリの表示言語を選びます。未翻訳の項目は日本語で表示します。",
                      )}
                    >
                      <select
                        aria-label={uiText("言語")}
                        value={settings.uiLanguage ?? "system"}
                        onChange={(event) => {
                          const language = event.currentTarget.value as UiLanguage;
                          updateSetting("uiLanguage", language);
                          void changeUiLanguage(language);
                        }}
                        className="max-w-full rounded-lg border border-[var(--vy-border)] bg-[var(--vy-surface-2)] px-3 py-2 text-sm text-[var(--vy-text)]"
                      >
                        {UI_LANGUAGES.map((language) => (
                          <option key={language.code} value={language.code}>
                            {language.name}
                          </option>
                        ))}
                      </select>
                    </Row>
                    <div className="py-3.5">
                      <p className="text-sm font-medium">{uiText("アニメーション")}</p>
                      <p className="mt-0.5 text-xs leading-relaxed text-[var(--vy-text-dim)]">
                        {uiText(
                          "画面切替やプロフィール表示の動きを調整します。通信量や同期頻度は変わりません。",
                        )}{" "}
                      </p>
                      <div className="mt-3 grid gap-2 sm:grid-cols-3">
                        {(
                          [
                            ["vyline", "Vyline", "軽量な動きと滑らかな表示"],
                            ["feather", "フェザー", "低スペック端末向け"],
                            ["none", "オフ", "アニメーションを停止"],
                          ] as const
                        ).map(([mode, label, desc]) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => updateSetting("animationMode", mode as AnimationMode)}
                            aria-pressed={animationMode === mode}
                            className={cn(
                              "rounded-xl border px-3 py-2 text-left transition-colors",
                              animationMode === mode
                                ? "border-transparent text-[var(--vy-accent-contrast)]"
                                : "border-[var(--vy-border)] bg-[var(--vy-surface-2)] text-[var(--vy-text-dim)] hover:text-[var(--vy-text)]",
                            )}
                            style={
                              animationMode === mode
                                ? { background: "var(--vy-accent)" }
                                : undefined
                            }
                          >
                            <span className="block text-xs font-semibold">{uiText(label)}</span>
                            <span className="mt-1 block text-[0.65rem] leading-relaxed opacity-80">
                              {uiText(desc)}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                    <Row
                      title={uiText("コンパクト表示")}
                      desc={uiText("吹き出しの余白を狭くして情報量を増やします")}
                    >
                      <Toggle
                        checked={settings.compactDensity}
                        onChange={(v) => updateSetting("compactDensity", v)}
                        label={uiText("コンパクト表示")}
                      />
                    </Row>
                    <Row
                      title={uiText("Enter で送信")}
                      desc={uiText("OFF の場合は Shift+Enter ではなく Enter で改行します")}
                    >
                      <Toggle
                        checked={settings.enterToSend}
                        onChange={(v) => updateSetting("enterToSend", v)}
                        label={uiText("Enter で送信")}
                      />
                    </Row>
                    <Row
                      title={uiText("ステータスメッセージ表示")}
                      desc={uiText("トークヘッダーに相手のステータスメッセージを表示します")}
                    >
                      <Toggle
                        checked={settings.showStatusMessage}
                        onChange={(v) => updateSetting("showStatusMessage", v)}
                        label={uiText("ステータスメッセージ表示")}
                      />
                    </Row>
                    <Row
                      title={uiText("背景表示")}
                      desc={uiText("トーク背景に相手のプロフィール背景画像を表示します")}
                    >
                      <Toggle
                        checked={settings.showBackground}
                        onChange={(v) => updateSetting("showBackground", v)}
                        label={uiText("背景表示")}
                      />
                    </Row>
                    <Row
                      title={uiText("吹き出しのしっぽ")}
                      desc={uiText("メッセージの吹き出しに三角形のしっぽを付けます")}
                    >
                      <Toggle
                        checked={settings.bubbleTail}
                        onChange={(v) => updateSetting("bubbleTail", v)}
                        label={uiText("吹き出しのしっぽ")}
                      />
                    </Row>
                    <div className="py-3.5">
                      <p className="mb-2 text-sm font-medium">{uiText("トークリストの並び順")}</p>
                      <div className="flex gap-2">
                        {(["recent", "unread", "custom"] as const).map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => updateSetting("chatSort", opt)}
                            className={cn(
                              "flex-1 rounded-lg border px-3 py-2 text-xs font-medium transition-colors",
                              settings.chatSort === opt
                                ? "border-transparent text-[var(--vy-accent-contrast)]"
                                : "border-[var(--vy-border)] bg-[var(--vy-surface-2)] text-[var(--vy-text-dim)] hover:text-[var(--vy-text)]",
                            )}
                            style={
                              settings.chatSort === opt
                                ? { background: "var(--vy-accent)" }
                                : undefined
                            }
                          >
                            {uiText(CHAT_SORT_LABELS[opt])}
                          </button>
                        ))}
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-[var(--vy-text-dim)]">
                        {uiText("カスタム順ではトークをドラッグして並べ替えできます。")}{" "}
                      </p>
                    </div>
                    <div className="py-3.5">
                      <div className="flex items-center justify-between">
                        <p className="text-sm font-medium">{uiText("文字サイズ")}</p>
                        <span className="text-xs text-[var(--vy-text-dim)]">
                          {Math.round(settings.fontScale * 100)}
                          {uiText("%")}{" "}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.85}
                        max={1.25}
                        step={0.05}
                        value={settings.fontScale}
                        onChange={(e) => updateSetting("fontScale", Number(e.target.value))}
                        aria-label={uiText("文字サイズ")}
                        className="mt-2 w-full accent-[var(--vy-accent)]"
                      />
                    </div>
                    <Row
                      title={uiText("画像を高画質で送る")}
                      desc={uiText("圧縮せず元の画質で送信します（通信量が増えます）")}
                    >
                      <Toggle
                        checked={settings.highQualityImages}
                        onChange={(v) => updateSetting("highQualityImages", v)}
                        label={uiText("画像を高画質で送る")}
                      />
                    </Row>
                    <Row
                      title={uiText("メディアを自動保存")}
                      desc={uiText("表示したメディアを端末のキャッシュへ保存します")}
                    >
                      <Toggle
                        checked={settings.mediaAutoSave}
                        onChange={(v) => updateSetting("mediaAutoSave", v)}
                        label={uiText("メディアを自動保存")}
                      />
                    </Row>
                    <Row
                      title={uiText("リンクプレビューの表示件数")}
                      desc={uiText("1メッセージあたりに表示するURLプレビューの上限（0で無効）")}
                    >
                      <select
                        aria-label={uiText("リンクプレビューの表示件数")}
                        value={settings.linkPreviewLimit}
                        onChange={(event) =>
                          updateSetting("linkPreviewLimit", Number(event.currentTarget.value))
                        }
                        className="rounded-lg border border-[var(--vy-border)] bg-[var(--vy-surface-2)] px-3 py-2 text-sm text-[var(--vy-text)]"
                      >
                        {[0, 1, 2, 3, 4, 5].map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                    </Row>
                  </Card>
                </Section>
              )}

              {section === "theme" && <ThemeSectionWithPreview />}

              {section === "notifications" && <NotificationsSection />}

              {section === "updates" && <UpdatesSection />}

              {section === "privacy" && <PrivacySection />}

              {section === "session" && <SessionSection />}

              {section === "advanced" && <AdvancedSection />}

              {section === "subdevices" && <SubdevicesSection />}

              {section === "storage" && <StorageSection />}

              {section === "backup" && <VylineBackupPanel accountId={accountId} />}

              {section === "info" && <InfoSection />}

              {section === "handoff" && <HandoffSection />}

              {section === "support" && <SupportSection />}

              {section === "beta" && <BetaSection />}
              {section === "plugins" && !demoMode && <PluginsSection />}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
