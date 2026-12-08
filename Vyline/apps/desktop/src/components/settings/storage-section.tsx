import { tr as uiText, getIntlLocale } from "@/i18n";
import { useState, useEffect } from "react";
import { api } from "@/api/client";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { IconTrash, IconDownload } from "@/components/icons";
import { Section, formatBytes, formatPercent } from "@/components/settings/shared";

export function StorageSection() {
  const accountId = useStore((s) => s.accountId);
  const demoMode = useStore((s) => s.demoMode);
  const [storage, setStorage] = useState<{
    ok: boolean;
    driveLetter?: string;
    disk?: { totalBytes: number; freeBytes: number; usedBytes: number };
    vylineTotal: number;
    cacheSize: number;
    savedMediaSize: number;
    cache: { cdn: number; icons: number };
    savedMedia: { image: number; video: number; audio: number; file: number };
    error?: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async (success?: string) => {
    if (demoMode) {
      setStorage({
        ok: true,
        driveLetter: "DEMO",
        disk: {
          totalBytes: 512 * 1024 ** 3,
          freeBytes: 338 * 1024 ** 3,
          usedBytes: 174 * 1024 ** 3,
        },
        vylineTotal: 476 * 1024 ** 2,
        cacheSize: 92 * 1024 ** 2,
        savedMediaSize: 384 * 1024 ** 2,
        cache: { cdn: 68 * 1024 ** 2, icons: 24 * 1024 ** 2 },
        savedMedia: {
          image: 188 * 1024 ** 2,
          video: 142 * 1024 ** 2,
          audio: 18 * 1024 ** 2,
          file: 36 * 1024 ** 2,
        },
      });
      return;
    }
    if (!accountId) return;
    setLoading(true);
    setMsg(null);
    const reportError = (error: string) => setMsg(success ? `${success} · ${error}` : error);
    try {
      const res = await api.line.getVylineStorageInfo(accountId);
      if (res.ok) {
        setStorage(res);
        setMsg(success ?? null);
      } else reportError(res.error ?? uiText("取得に失敗しました"));
    } catch (e) {
      reportError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const clearType = async (
    labelKey: string,
    action: () => Promise<{ ok: boolean; removed?: number }>,
  ) => {
    if (!accountId && !demoMode) return;
    const label = uiText(labelKey);
    if (
      !window.confirm(
        uiText("{{label}}を削除します。この操作は取り消せません。よろしいですか？", { label }),
      )
    )
      return;
    if (demoMode) {
      setMsg(uiText("{{label}}を削除しました（デモ）", { label }));
      return;
    }
    setLoading(true);
    setMsg(null);
    try {
      const res = await action();
      if (res.ok) {
        await load(
          uiText("{{label}}を削除しました ({{total}} 件)", {
            label,
            total: new Intl.NumberFormat(getIntlLocale()).format(res.removed ?? 0),
          }),
        );
      } else {
        setMsg(uiText("削除に失敗しました"));
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [accountId, demoMode]);

  const segments = storage
    ? [
        { key: "cdn", label: "CDN", size: storage.cache.cdn, color: "var(--vy-accent)" },
        { key: "icons", label: "アイコン", size: storage.cache.icons, color: "var(--vy-accent)" },
        { key: "image", label: "画像", size: storage.savedMedia.image, color: "#3b82f6" },
        { key: "video", label: "動画", size: storage.savedMedia.video, color: "#a855f7" },
        { key: "audio", label: "音声", size: storage.savedMedia.audio, color: "#22c55e" },
        { key: "file", label: "ファイル", size: storage.savedMedia.file, color: "#6b7280" },
      ]
    : [];
  const diskFree = storage?.disk?.freeBytes ?? 0;
  const diskUsed = storage?.disk?.usedBytes ?? 0;
  const diskTotal = storage?.disk?.totalBytes ?? 0;
  const diskUsedPct = diskTotal > 0 ? (diskUsed / diskTotal) * 100 : 0;

  return (
    <Section title={uiText("ストレージ")} desc={uiText("アプリが使用している容量を管理します")}>
      {storage && (
        <div className="mb-6 overflow-hidden rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface)]">
          <div className="p-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <p className="text-xs text-[var(--vy-text-dim)]">
                  {uiText("ドライブ")} {storage.driveLetter ?? "---"}
                </p>
                <p className="mt-2 text-3xl font-semibold tracking-tight">
                  {formatBytes(storage.vylineTotal)}
                </p>
                <p className="mt-2 max-w-md text-sm text-[var(--vy-text-dim)]">
                  {uiText(
                    "CDN キャッシュ、プロフィール画像、チャットメディアを保存しています。",
                  )}{" "}
                </p>
              </div>

              <div className="shrink-0 sm:text-right">
                <p className="text-xs text-[var(--vy-text-dim)]">{uiText("ドライブ使用率")}</p>
                <p className="mt-1 text-xl font-semibold tracking-tight">
                  {formatPercent(diskUsedPct)}
                </p>
                <p className="mt-1 text-xs text-[var(--vy-text-dim)]">
                  {uiText("空き")} {formatBytes(diskFree)}
                </p>
              </div>
            </div>

            <div className="mt-5">
              <div className="mb-2 flex items-center justify-between text-xs text-[var(--vy-text-dim)]">
                <span>{uiText("保存データの内訳")}</span>
                <span>
                  {formatBytes(storage.vylineTotal)} {uiText("合計")}
                </span>
              </div>
              <div className="flex h-2.5 overflow-hidden rounded-full bg-[var(--vy-surface-2)]">
                {segments.map((s) => {
                  const pct = storage.vylineTotal > 0 ? (s.size / storage.vylineTotal) * 100 : 0;
                  return (
                    <div
                      key={s.key}
                      className="h-full transition-all duration-500"
                      style={{ background: s.color, width: `${pct}%` }}
                    />
                  );
                })}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-x-5 gap-y-2 text-xs sm:grid-cols-3">
              {segments.map((s) => (
                <div
                  key={s.key}
                  className="flex min-w-0 items-center gap-2 text-[var(--vy-text-dim)]"
                >
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: s.color }} />
                  <span className="min-w-0 truncate">{uiText(s.label)}</span>
                  <span className="ml-auto shrink-0 font-mono text-[var(--vy-text)]">
                    {formatBytes(s.size)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="mb-4 flex items-end justify-between gap-3">
        <div>
          <p className="text-base font-semibold">{uiText("保存データ")}</p>
          <p className="mt-1 text-xs text-[var(--vy-text-dim)]">
            {uiText("不要なデータを種類ごとに削除できます。")}{" "}
          </p>
        </div>
        {storage && (
          <span className="shrink-0 rounded-full bg-[var(--vy-surface-2)] px-2.5 py-1 text-xs text-[var(--vy-text-dim)]">
            {formatBytes(storage.cacheSize + storage.savedMediaSize)}
          </span>
        )}
      </div>

      <div className="space-y-2">
        <TypeCard
          title={uiText("CDN キャッシュ")}
          desc={uiText("スタンプ・LINE絵文字など")}
          size={storage?.cache.cdn ?? 0}
          ratio={storage && storage.vylineTotal > 0 ? storage.cache.cdn / storage.vylineTotal : 0}
          icon={<IconDownload size={20} className="text-[var(--vy-accent)]" />}
          iconBg="bg-[color-mix(in_oklab,var(--vy-accent)_18%,var(--vy-surface-2))]"
          onDelete={() => clearType("CDN キャッシュ", () => api.line.clearCdnCache(accountId!))}
          disabled={loading || (!accountId && !demoMode)}
          accent="var(--vy-accent)"
        />
        <TypeCard
          title={uiText("アイコンキャッシュ")}
          desc={uiText("プロフィール画像など")}
          size={storage?.cache.icons ?? 0}
          ratio={storage && storage.vylineTotal > 0 ? storage.cache.icons / storage.vylineTotal : 0}
          icon={<IconDownload size={20} className="text-[var(--vy-accent)]" />}
          iconBg="bg-[color-mix(in_oklab,var(--vy-accent)_18%,var(--vy-surface-2))]"
          onDelete={() =>
            clearType("アイコンキャッシュ", () => api.line.clearIconCache(accountId!))
          }
          disabled={loading || (!accountId && !demoMode)}
          accent="var(--vy-accent)"
        />
        <TypeCard
          title={uiText("画像")}
          desc={uiText("チャット画像")}
          size={storage?.savedMedia.image ?? 0}
          ratio={
            storage && storage.vylineTotal > 0 ? storage.savedMedia.image / storage.vylineTotal : 0
          }
          icon={<IconDownload size={20} className="text-[#3b82f6]" />}
          iconBg="bg-[color-mix(in_oklab,#3b82f6_18%,var(--vy-surface-2))]"
          onDelete={() =>
            clearType("保存画像", () => api.line.clearSavedMediaByType(accountId!, "image"))
          }
          disabled={loading || (!accountId && !demoMode)}
          accent="#3b82f6"
        />
        <TypeCard
          title={uiText("動画")}
          desc={uiText("チャット動画")}
          size={storage?.savedMedia.video ?? 0}
          ratio={
            storage && storage.vylineTotal > 0 ? storage.savedMedia.video / storage.vylineTotal : 0
          }
          icon={<IconDownload size={20} className="text-[#a855f7]" />}
          iconBg="bg-[color-mix(in_oklab,#a855f7_18%,var(--vy-surface-2))]"
          onDelete={() =>
            clearType("保存動画", () => api.line.clearSavedMediaByType(accountId!, "video"))
          }
          disabled={loading || (!accountId && !demoMode)}
          accent="#a855f7"
        />
        <TypeCard
          title={uiText("音声")}
          desc={uiText("ボイスメッセージなど")}
          size={storage?.savedMedia.audio ?? 0}
          ratio={
            storage && storage.vylineTotal > 0 ? storage.savedMedia.audio / storage.vylineTotal : 0
          }
          icon={<IconDownload size={20} className="text-[#22c55e]" />}
          iconBg="bg-[color-mix(in_oklab,#22c55e_18%,var(--vy-surface-2))]"
          onDelete={() =>
            clearType("保存音声", () => api.line.clearSavedMediaByType(accountId!, "audio"))
          }
          disabled={loading || (!accountId && !demoMode)}
          accent="#22c55e"
        />
        <TypeCard
          title={uiText("ファイル")}
          desc={uiText("PDF など")}
          size={storage?.savedMedia.file ?? 0}
          ratio={
            storage && storage.vylineTotal > 0 ? storage.savedMedia.file / storage.vylineTotal : 0
          }
          icon={<IconDownload size={20} className="text-[#6b7280]" />}
          iconBg="bg-[color-mix(in_oklab,#6b7280_18%,var(--vy-surface-2))]"
          onDelete={() =>
            clearType("保存ファイル", () => api.line.clearSavedMediaByType(accountId!, "file"))
          }
          disabled={loading || (!accountId && !demoMode)}
          accent="#6b7280"
        />
      </div>

      {msg && (
        <div className="mt-4 rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface)] px-4 py-3">
          <p className="text-xs text-[var(--vy-text-dim)]">{msg}</p>
        </div>
      )}
      {!accountId && (
        <p className="mt-3 px-1 text-xs text-[var(--vy-text-dim)]">
          {uiText("ストレージ情報を取得するにはログインが必要です。")}{" "}
        </p>
      )}
    </Section>
  );
}

function TypeCard({
  title,
  desc,
  size,
  ratio,
  icon,
  iconBg,
  accent,
  onDelete,
  disabled,
}: {
  title: string;
  desc: string;
  size: number;
  ratio: number;
  icon: React.ReactNode;
  iconBg: string;
  accent: string;
  onDelete: () => void;
  disabled: boolean;
}) {
  const hasData = size > 0;
  return (
    <div className="rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface)]">
      <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${iconBg}`}>
            {icon}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-3">
              <p className="min-w-0 break-words text-sm font-medium">{title}</p>
              <p className="shrink-0 font-mono text-sm font-semibold">{formatBytes(size)}</p>
            </div>
            <div className="mt-2 flex items-center gap-3">
              <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--vy-surface-2)]">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    background: accent,
                    width: `${Math.max(ratio * 100, hasData ? 4 : 0)}%`,
                  }}
                />
              </div>
              <p className="shrink-0 text-xs text-[var(--vy-text-dim)]">
                {hasData ? formatPercent(ratio * 100) : uiText("データなし")}
              </p>
            </div>
            <p className="mt-1 text-xs text-[var(--vy-text-dim)]">{desc}</p>
          </div>
        </div>

        <button
          type="button"
          onClick={onDelete}
          disabled={disabled || !hasData}
          className={cn(
            "inline-flex min-w-0 items-center justify-center gap-2 break-words rounded-lg border border-[var(--vy-border)] px-3 py-2 text-xs font-medium transition-colors sm:min-w-20",
            "hover:bg-[var(--vy-surface-2)] disabled:cursor-not-allowed disabled:opacity-50",
          )}
        >
          <IconTrash size={14} />
          {uiText(hasData ? "削除" : "データなし")}
        </button>
      </div>
    </div>
  );
}
