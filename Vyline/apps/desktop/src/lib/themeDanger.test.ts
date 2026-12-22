import { describe, expect, test } from "bun:test";
import { DANGER_BY_THEME_ID, DANGER_FALLBACK, resolveDangerColor } from "./themeDanger";

// WCAG 相対輝度・コントラスト比 (ui-loop2-contrast.ts と同一式)。
function lum(hex: string): number {
  const c = [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
function ratio(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// プリセットの背景色 (Vyline/packages/themes/src/index.ts から複写。プリセット変更時はここも更新)。
const SURFACES: Record<string, { bg: string; surface: string; surface2: string; msgIn: string }> = {
  "telegram-night": { bg: "#0e1621", surface: "#17212b", surface2: "#202b36", msgIn: "#182533" },
  "line-dark": { bg: "#0b0b0d", surface: "#16171a", surface2: "#212226", msgIn: "#26272b" },
  "soft-day": { bg: "#eef1f6", surface: "#ffffff", surface2: "#f2f5fa", msgIn: "#ffffff" },
  "sakura-dusk": { bg: "#161018", surface: "#1f1722", surface2: "#2a1f2e", msgIn: "#271b2b" },
  aurora: { bg: "#081016", surface: "#0e1a22", surface2: "#15262f", msgIn: "#122530" },
  "mono-ink": { bg: "#0a0a0b", surface: "#141416", surface2: "#1e1e21", msgIn: "#202024" },
  "midnight-grape": { bg: "#0d0a17", surface: "#15111f", surface2: "#1f1830", msgIn: "#1d1730" },
};

describe("resolveDangerColor", () => {
  test("全 7 プリセットに危険色が定義されている", () => {
    expect(Object.keys(DANGER_BY_THEME_ID).sort()).toEqual(Object.keys(SURFACES).sort());
  });

  test("危険色テキストが全テーマ・全背景で WCAG AA (4.5:1) を満たす", () => {
    for (const [id, surfaces] of Object.entries(SURFACES)) {
      const danger = resolveDangerColor(id);
      for (const [name, bg] of Object.entries(surfaces)) {
        const r = ratio(danger, bg);
        expect(r, `${id} の ${danger} on ${name} (${bg})`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test("旧値 #e5484d は全テーマで AA 未満である (回帰ガード: 単一値に戻さない)", () => {
    for (const surfaces of Object.values(SURFACES)) {
      const worst = Math.min(...Object.values(surfaces).map((bg) => ratio("#e5484d", bg)));
      expect(worst).toBeLessThan(4.5);
    }
  });

  test("ダークとライトで値が分かれている", () => {
    expect(resolveDangerColor("telegram-night")).not.toBe(resolveDangerColor("soft-day"));
  });

  test("custom / 未知の id / 未指定は従来値にフォールバックする", () => {
    expect(resolveDangerColor("custom")).toBe(DANGER_FALLBACK);
    expect(resolveDangerColor("unknown-theme")).toBe(DANGER_FALLBACK);
    expect(resolveDangerColor(undefined)).toBe(DANGER_FALLBACK);
    expect(DANGER_FALLBACK).toBe("#e5484d");
  });
});
