import de from "../Vyline/apps/desktop/src/i18n/locales/de.json";
import en from "../Vyline/apps/desktop/src/i18n/locales/en.json";
import es from "../Vyline/apps/desktop/src/i18n/locales/es.json";
import fr from "../Vyline/apps/desktop/src/i18n/locales/fr.json";
import id from "../Vyline/apps/desktop/src/i18n/locales/id.json";
import ko from "../Vyline/apps/desktop/src/i18n/locales/ko.json";
import ptBR from "../Vyline/apps/desktop/src/i18n/locales/pt-BR.json";
import th from "../Vyline/apps/desktop/src/i18n/locales/th.json";
import vi from "../Vyline/apps/desktop/src/i18n/locales/vi.json";
import zhCN from "../Vyline/apps/desktop/src/i18n/locales/zh-CN.json";
import zhTW from "../Vyline/apps/desktop/src/i18n/locales/zh-TW.json";

const RELEASES_API = "https://api.github.com/repos/nezumi0627/Vyline/releases";
const catalogs: Record<string, Record<string, string>> = {
  de,
  en,
  es,
  fr,
  id,
  ko,
  pt: ptBR,
  th,
  vi,
  "zh-CN": zhCN,
  "zh-TW": zhTW,
};

/** 画面と同じカタログを OS の言語で引く。無い言語は日本語の原文のまま出す。 */
export function translator(locale: string) {
  const language = locale.split("-")[0]!.toLowerCase();
  const key = language === "zh" ? (/tw|hant/i.test(locale) ? "zh-TW" : "zh-CN") : language;
  return (source: string, values: Record<string, string> = {}) =>
    (catalogs[key]?.[source] ?? source).replace(/\{\{(\w+)\}\}/g, (_, name) => values[name] ?? "");
}

export interface Release {
  tag_name?: unknown;
  prerelease?: unknown;
  draft?: unknown;
}

export function updateChannel(version: string): "stable" | "beta" {
  return version.includes("-") ? "beta" : "stable";
}

/** 今の版と同じチャンネルで、今の版より新しい最新の版。 */
export function newestVersion(releases: Release[], current: string): string | null {
  const beta = updateChannel(current) === "beta";
  const versions = releases
    .filter((release) => !release.draft && Boolean(release.prerelease) === beta)
    .map((release) => String(release.tag_name).replace(/^v/i, ""))
    .filter((version) => /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version))
    .filter((version) => (updateChannel(version) === "beta") === beta)
    .sort(Bun.semver.order);
  const latest = versions.at(-1);
  return latest && Bun.semver.order(latest, current) > 0 ? latest : null;
}

export async function findUpdate(current: string): Promise<string | null> {
  const response = await fetch(`${RELEASES_API}?per_page=30`, {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`GitHub API returned ${response.status}`);
  return newestVersion((await response.json()) as Release[], current);
}

/** 取得と SHA-256 の検証は backend の既存の API に任せる。 */
export async function startUpdate(url: string, version: string): Promise<void> {
  const response = await fetch(`${url}/api/updater/launch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ version, channel: updateChannel(version) }),
  });
  if (!response.ok) throw new Error(`update launch failed (HTTP ${response.status})`);
}
