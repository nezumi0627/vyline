import { useSyncExternalStore } from "react";

export const UI_LANGUAGES = [
  { code: "system", name: "システム設定" },
  { code: "ja", name: "日本語" },
  { code: "en", name: "English" },
  { code: "zh-TW", name: "繁體中文（台灣）" },
  { code: "zh-CN", name: "简体中文" },
  { code: "id", name: "Bahasa Indonesia" },
  { code: "ko", name: "한국어" },
  { code: "es", name: "Español" },
  { code: "fr", name: "Français" },
  { code: "de", name: "Deutsch" },
  { code: "pt-BR", name: "Português (Brasil)" },
  { code: "vi", name: "Tiếng Việt" },
  { code: "th", name: "ไทย" },
] as const;

export type UiLanguage = (typeof UI_LANGUAGES)[number]["code"];
export type ResolvedUiLanguage = Exclude<UiLanguage, "system">;

const supportedLanguages: ResolvedUiLanguage[] = [
  "ja",
  "en",
  "zh-TW",
  "zh-CN",
  "id",
  "ko",
  "es",
  "fr",
  "de",
  "pt-BR",
  "vi",
  "th",
];
const localeLoaders: Record<string, () => Promise<Record<string, string>>> = {
  "./locales/en.json": () => import("./locales/en.json").then((module) => module.default),
  "./locales/zh-TW.json": () => import("./locales/zh-TW.json").then((module) => module.default),
  "./locales/zh-CN.json": () => import("./locales/zh-CN.json").then((module) => module.default),
  "./locales/id.json": () => import("./locales/id.json").then((module) => module.default),
  "./locales/ko.json": () => import("./locales/ko.json").then((module) => module.default),
  "./locales/es.json": () => import("./locales/es.json").then((module) => module.default),
  "./locales/fr.json": () => import("./locales/fr.json").then((module) => module.default),
  "./locales/de.json": () => import("./locales/de.json").then((module) => module.default),
  "./locales/pt-BR.json": () => import("./locales/pt-BR.json").then((module) => module.default),
  "./locales/vi.json": () => import("./locales/vi.json").then((module) => module.default),
  "./locales/th.json": () => import("./locales/th.json").then((module) => module.default),
};

function resolveSystemLanguage(): ResolvedUiLanguage {
  const candidates = typeof navigator === "undefined" ? [] : navigator.languages;
  for (const candidate of candidates) {
    let normalized: string | undefined;
    try {
      normalized = Intl.getCanonicalLocales(candidate)[0];
    } catch {
      continue;
    }
    if (!normalized) continue;
    if (
      normalized.toLowerCase().startsWith("zh-tw") ||
      normalized.toLowerCase().startsWith("zh-hant")
    )
      return "zh-TW";
    if (normalized.toLowerCase().startsWith("zh")) return "zh-CN";
    const exact = supportedLanguages.find(
      (language) => language.toLowerCase() === normalized.toLowerCase(),
    );
    if (exact) return exact;
    const base = normalized.split("-")[0]?.toLowerCase();
    const match = supportedLanguages.find((language) => language.toLowerCase() === base);
    if (match) return match;
  }
  return "ja";
}

function getResolvedLanguage(language: UiLanguage): ResolvedUiLanguage {
  return language === "system" ? resolveSystemLanguage() : language;
}

let currentLanguage: ResolvedUiLanguage = "ja";
const catalogs = new Map<ResolvedUiLanguage, Map<string, string>>();
const languageListeners = new Set<() => void>();

export async function initializeI18n(language: UiLanguage): Promise<void> {
  const resolved = getResolvedLanguage(language);
  const loadCatalog = localeLoaders[`./locales/${resolved}.json`];
  if (loadCatalog && !catalogs.has(resolved)) {
    catalogs.set(resolved, new Map(Object.entries(await loadCatalog())));
  }
  if (currentLanguage !== resolved) {
    currentLanguage = resolved;
    for (const listener of languageListeners) listener();
  }
  document.documentElement.lang = resolved;
}

export async function changeUiLanguage(language: UiLanguage): Promise<void> {
  await initializeI18n(language);
}

export function getIntlLocale(): ResolvedUiLanguage {
  return currentLanguage;
}

function subscribeLanguage(listener: () => void): () => void {
  languageListeners.add(listener);
  return () => languageListeners.delete(listener);
}

/** Current UI language; the calling component re-renders when it changes. */
export function useUiLanguage(): ResolvedUiLanguage {
  return useSyncExternalStore(subscribeLanguage, getIntlLocale, getIntlLocale);
}

/** Japanese source text is also the stable fallback key for untranslated UI. */
export function tr(source: string, values?: Record<string, unknown>): string {
  const text = catalogs.get(currentLanguage)?.get(source) || source;
  if (!values) return text;
  return text.replace(/\{\{(.+?)\}\}/g, (_, name: string) => String(values[name.trim()] ?? ""));
}
