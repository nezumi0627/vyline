/**
 * @vyline-dev/themes — VyTheme テーマ型とプリセット集
 *
 * Vyline 本体はこのパッケージを読み込むだけ。
 * 新しいテーマの追加・変更はこのリポジトリで行う。
 */

export type VyTheme = {
  id: string;
  name: string;
  accent: string;
  accentContrast: string;
  bg: string;
  surface: string;
  surface2: string;
  sidebar: string;
  text: string;
  textDim: string;
  border: string;
  msgIn: string;
  msgOut: string;
  msgInText: string;
  msgOutText: string;
  radius: number;
  chatBg: string;
  chatImage?: string;
  pattern: 0 | 1;
};

export const THEME_PRESETS: VyTheme[] = [
  {
    id: "telegram-night",
    name: "Telegram Night",
    accent: "#2aabee",
    accentContrast: "#ffffff",
    bg: "#0e1621",
    surface: "#17212b",
    surface2: "#202b36",
    sidebar: "#17212b",
    text: "#eef3f8",
    textDim: "#7f91a4",
    border: "rgba(255,255,255,0.07)",
    msgIn: "#182533",
    msgOut: "#2b5278",
    msgInText: "#eef3f8",
    msgOutText: "#ffffff",
    radius: 0.9,
    chatBg: "#0e1621",
    pattern: 1,
  },
  {
    id: "line-dark",
    name: "LINE Dark",
    accent: "#06c755",
    accentContrast: "#04220f",
    bg: "#0b0b0d",
    surface: "#16171a",
    surface2: "#212226",
    sidebar: "#16171a",
    text: "#f3f4f6",
    textDim: "#8b8f96",
    border: "rgba(255,255,255,0.08)",
    msgIn: "#26272b",
    msgOut: "#06c755",
    msgInText: "#f3f4f6",
    msgOutText: "#04220f",
    radius: 1.15,
    chatBg: "#101114",
    pattern: 1,
  },
  {
    id: "soft-day",
    name: "Soft Day",
    accent: "#2f6df0",
    accentContrast: "#ffffff",
    bg: "#eef1f6",
    surface: "#ffffff",
    surface2: "#f2f5fa",
    sidebar: "#f6f8fc",
    text: "#1c2431",
    textDim: "#61708a",
    border: "rgba(20,30,50,0.10)",
    msgIn: "#ffffff",
    msgOut: "#2f6df0",
    msgInText: "#1c2431",
    msgOutText: "#ffffff",
    radius: 1.1,
    chatBg: "#e7ecf4",
    pattern: 1,
  },
  {
    id: "sakura-dusk",
    name: "Sakura Dusk",
    accent: "#f0728f",
    accentContrast: "#ffffff",
    bg: "#161018",
    surface: "#1f1722",
    surface2: "#2a1f2e",
    sidebar: "#1f1722",
    text: "#f6ecf1",
    textDim: "#a98ea0",
    border: "rgba(255,255,255,0.08)",
    msgIn: "#271b2b",
    msgOut: "#8a3d59",
    msgInText: "#f6ecf1",
    msgOutText: "#ffffff",
    radius: 1.3,
    chatBg: "#161018",
    pattern: 1,
  },
  {
    id: "aurora",
    name: "Aurora",
    accent: "#2dd4bf",
    accentContrast: "#04211d",
    bg: "#081016",
    surface: "#0e1a22",
    surface2: "#15262f",
    sidebar: "#0e1a22",
    text: "#e6f6f3",
    textDim: "#6f96a0",
    border: "rgba(120,220,210,0.12)",
    msgIn: "#122530",
    msgOut: "#0f5f57",
    msgInText: "#e6f6f3",
    msgOutText: "#eafffb",
    radius: 1.4,
    chatBg: "#071119",
    pattern: 1,
  },
  {
    id: "mono-ink",
    name: "Mono Ink",
    accent: "#e8e8ea",
    accentContrast: "#111113",
    bg: "#0a0a0b",
    surface: "#141416",
    surface2: "#1e1e21",
    sidebar: "#141416",
    text: "#f4f4f5",
    textDim: "#8a8a90",
    border: "rgba(255,255,255,0.09)",
    msgIn: "#202024",
    msgOut: "#e8e8ea",
    msgInText: "#f4f4f5",
    msgOutText: "#111113",
    radius: 0.7,
    chatBg: "#0b0b0d",
    pattern: 0,
  },
  {
    id: "midnight-grape",
    name: "Midnight Grape",
    accent: "#a78bfa",
    accentContrast: "#1a1030",
    bg: "#0d0a17",
    surface: "#15111f",
    surface2: "#1f1830",
    sidebar: "#15111f",
    text: "#efe9f8",
    textDim: "#9184ac",
    border: "rgba(167,139,250,0.14)",
    msgIn: "#1d1730",
    msgOut: "#5b3fa6",
    msgInText: "#efe9f8",
    msgOutText: "#ffffff",
    radius: 1.25,
    chatBg: "#0c0916",
    pattern: 1,
  },
];
