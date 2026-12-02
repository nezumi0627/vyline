import { tr as uiText } from "@/i18n";
import { useStore } from "@/lib/store";
import { VyThemePanel } from "@/components/vy-theme-panel";

export function ThemeSectionWithPreview() {
  const theme = useStore((s) => s.theme);
  const fontScale = useStore((s) => s.settings.fontScale);
  const compact = useStore((s) => s.settings.compactDensity);
  return (
    <div className="vy-fade-in grid gap-6 lg:grid-cols-[1fr_minmax(280px,320px)]">
      <div>
        <h2 className="text-xl font-bold tracking-tight">{uiText("NezuTheme")}</h2>
        <p className="mt-1 mb-5 text-sm text-[var(--vy-text-dim)]">
          {uiText("着せ替えを選ぶ・カスタムして自分だけの Vyline に")}{" "}
        </p>
        <VyThemePanel />
      </div>
      <aside className="hidden lg:block">
        <p className="mb-2 text-xs font-medium text-[var(--vy-text-dim)]">
          {uiText("ライブプレビュー")}
        </p>
        <div
          className="sticky top-4 overflow-hidden border border-[var(--vy-border)] shadow-lg"
          style={{
            background: theme.chatImage ? undefined : theme.chatBg,
            backgroundImage: theme.chatImage
              ? `linear-gradient(color-mix(in oklab, ${theme.chatBg} 72%, transparent), color-mix(in oklab, ${theme.chatBg} 72%, transparent)), url(${theme.chatImage})`
              : theme.pattern
                ? `radial-gradient(circle at 1px 1px, color-mix(in oklab, ${theme.text} 8%, transparent) 1px, transparent 0)`
                : undefined,
            backgroundSize: theme.chatImage ? "cover" : theme.pattern ? "14px 14px" : undefined,
            backgroundPosition: "center",
            borderRadius: `${theme.radius}rem`,
          }}
        >
          <div
            className="flex items-center gap-2 border-b px-3 py-2.5 backdrop-blur-sm"
            style={{
              background: `color-mix(in oklab, ${theme.surface} 92%, transparent)`,
              borderColor: theme.border,
            }}
          >
            <span
              className="flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold"
              style={{ background: theme.accent, color: theme.accentContrast }}
            >
              {uiText("V")}{" "}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold" style={{ color: theme.text }}>
                {theme.name}
              </p>
              <p className="truncate text-[0.65rem]" style={{ color: theme.textDim }}>
                {uiText("オンライン · 角丸")} {theme.radius.toFixed(2)}
              </p>
            </div>
          </div>
          <div
            className="space-y-2 p-3"
            style={{
              fontSize: `${0.95 * fontScale}rem`,
              paddingTop: compact ? "0.55rem" : "0.75rem",
              paddingBottom: compact ? "0.55rem" : "0.85rem",
            }}
          >
            <div
              className="max-w-[88%] px-3 shadow-sm"
              style={{
                background: theme.msgIn,
                color: theme.msgInText,
                borderRadius: `${theme.radius}rem`,
                paddingTop: compact ? "0.32rem" : "0.55rem",
                paddingBottom: compact ? "0.32rem" : "0.55rem",
              }}
            >
              {uiText("新しい着せ替え、どう？")}{" "}
            </div>
            <div
              className="ml-auto max-w-[88%] px-3 shadow-sm"
              style={{
                background: theme.msgOut,
                color: theme.msgOutText,
                borderRadius: `${theme.radius}rem`,
                paddingTop: compact ? "0.32rem" : "0.55rem",
                paddingBottom: compact ? "0.32rem" : "0.55rem",
              }}
            >
              {uiText("すごくいい感じ！")}{" "}
            </div>
            <p className="text-right text-[0.7rem] font-medium" style={{ color: theme.accent }}>
              {uiText("既読")}{" "}
            </p>
            <div
              className="mt-1 flex items-center gap-2 rounded-full border px-3 py-1.5"
              style={{ background: theme.surface, borderColor: theme.border }}
            >
              <span className="flex-1 text-[0.7rem]" style={{ color: theme.textDim }}>
                {uiText("メッセージを入力")}{" "}
              </span>
              <span
                className="rounded-full px-2 py-0.5 text-[0.65rem] font-semibold"
                style={{ background: theme.accent, color: theme.accentContrast }}
              >
                {uiText("送信")}{" "}
              </span>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
