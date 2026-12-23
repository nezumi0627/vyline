/**
 * lib/themeDanger.ts — テーマごとの危険色 (--vy-danger) トークン
 *
 * 旧トークン #e5484d は全 7 プリセットで WCAG AA (4.5:1) 未満
 * (Telegram Night: surface 4.16 / surface-2 3.67、Soft Day: 白背景 3.91)。
 * 単一値ではダーク／ライト両テーマを満たせないため、テーマ id ごとに値を持つ。
 *
 * - ダーク 6 テーマ: #f26d6d — surface / surface-2 / bg / msgIn のすべてで 4.9:1 以上
 * - Soft Day (ライト): #c92a2a — 同 4.8:1 以上
 *
 * 本来の置き場所は VyTheme 型の danger フィールド (Vyline/packages/themes 側の横断対応) だが、
 * 本 PR は vyline 側のみで完結させるため、テーマ id で引くマップとして持つ。
 * custom / 未知の id は従来値 #e5484d を返し、挙動を変えない。
 */

export const DANGER_BY_THEME_ID: Record<string, string> = {
  "telegram-night": "#f26d6d",
  "line-dark": "#f26d6d",
  "sakura-dusk": "#f26d6d",
  aurora: "#f26d6d",
  "mono-ink": "#f26d6d",
  "midnight-grape": "#f26d6d",
  "soft-day": "#c92a2a",
};

/** テーマ未対応・custom 用のフォールバック (従来の --vy-danger 既定値)。 */
export const DANGER_FALLBACK = "#e5484d";

export function resolveDangerColor(themeId: string | undefined): string {
  if (!themeId) return DANGER_FALLBACK;
  return DANGER_BY_THEME_ID[themeId] ?? DANGER_FALLBACK;
}
