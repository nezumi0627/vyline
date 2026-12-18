import { getIntlLocale } from "@/i18n";

export function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts;
  const relative = new Intl.RelativeTimeFormat(getIntlLocale(), { numeric: "auto" });
  if (diff < 10_000) return relative.format(0, "second");
  if (diff < 60_000) return relative.format(-Math.floor(diff / 1_000), "second");
  if (diff < 3_600_000) return relative.format(-Math.floor(diff / 60_000), "minute");
  if (diff < 86_400_000) return relative.format(-Math.floor(diff / 3_600_000), "hour");
  if (diff < 31 * 86_400_000) return relative.format(-Math.floor(diff / 86_400_000), "day");
  if (diff < 365 * 86_400_000)
    return relative.format(-Math.floor(diff / (31 * 86_400_000)), "month");
  return relative.format(-Math.floor(diff / (365 * 86_400_000)), "year");
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  return `${(bytes / k ** i).toFixed(1)} ${sizes[i]}`;
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return "0%";
  const digits = value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)}%`;
}

export function Row({
  title,
  desc,
  children,
}: {
  title: string;
  desc?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-[52px] items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <p className="text-[15px] font-medium">{title}</p>
        {desc && (
          <p className="mt-1 text-[13px] leading-normal text-[var(--vy-text-dim)]">{desc}</p>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface)] px-4 divide-y divide-[var(--vy-border)]">
      {children}
    </div>
  );
}

export function Section({
  title,
  desc,
  children,
}: {
  title: string;
  desc?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="vy-fade-in">
      <h2 className="text-xl font-bold tracking-tight">{title}</h2>
      {desc && <p className="mt-1 mb-5 text-sm text-[var(--vy-text-dim)]">{desc}</p>}
      {children}
    </div>
  );
}
