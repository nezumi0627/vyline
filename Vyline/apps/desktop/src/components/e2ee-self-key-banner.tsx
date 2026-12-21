import { tr as uiText } from "@/i18n";
import { useState } from "react";
import { IconClose, IconShield } from "@/components/icons";
import { useStore } from "@/lib/store";

export type E2EESelfKeyBannerMismatch = {
  keyId: number | string;
};

export type E2EESelfKeyBannerUnverified = {
  keyId: number | string;
};

/**
 * 純粋表示。store を読まないため SSR テストで直接描ける。
 */
export function E2EESelfKeyBannerView(props: {
  mismatch: E2EESelfKeyBannerMismatch | null;
  unverified: E2EESelfKeyBannerUnverified | null;
  rechecking: boolean;
  onOpenDialog: () => void;
  onRecheck: () => void;
  onDismissUnverified: () => void;
}) {
  const { mismatch, unverified, rechecking, onOpenDialog, onRecheck, onDismissUnverified } = props;

  if (!mismatch && !unverified) return null;

  return (
    <div className="shrink-0">
      {mismatch && (
        <div
          role="alert"
          className="border-b border-[#f59e0b]/40 bg-[color-mix(in_oklab,#f59e0b_10%,var(--vy-surface))] px-3 py-2 text-xs text-[var(--vy-text)]"
        >
          <div className="mx-auto flex w-full max-w-3xl items-start gap-2">
            <IconShield size={14} className="mt-0.5 shrink-0 text-[#f59e0b]" />
            <div className="min-w-0 flex-1">
              <div className="font-semibold">
                {uiText("自分の暗号化鍵がサーバーと一致しません")}
              </div>
              <div className="mt-0.5 text-[var(--vy-text-dim)]">
                {uiText("鍵 ID {{id}}", { id: String(mismatch.keyId) })}
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenDialog}
              className="shrink-0 rounded-full border border-[var(--vy-border)] px-3 py-1 text-xs font-semibold hover:bg-[var(--vy-surface-muted)]"
            >
              {uiText("詳細")}
            </button>
            <button
              type="button"
              onClick={onRecheck}
              disabled={rechecking}
              className="shrink-0 rounded-full bg-[var(--vy-accent)] px-3 py-1 text-xs font-semibold text-[var(--vy-on-accent)] disabled:opacity-50"
            >
              {rechecking ? uiText("確認中…") : uiText("鍵の状態を再確認する")}
            </button>
          </div>
        </div>
      )}
      {unverified && (
        <div className="border-b border-[var(--vy-border)] bg-[var(--vy-surface-muted)] px-3 py-1.5 text-xs text-[var(--vy-text-dim)]">
          <div className="mx-auto flex w-full max-w-3xl items-center gap-2">
            <IconShield size={13} className="shrink-0 opacity-70" />
            <div className="min-w-0 flex-1 truncate">
              {uiText(
                "暗号化鍵を確認できませんでした（鍵 ID {{id}}）。ログイン後に再確認します。",
                { id: String(unverified.keyId) },
              )}
            </div>
            <button
              type="button"
              onClick={onRecheck}
              disabled={rechecking}
              className="shrink-0 rounded-full border border-[var(--vy-border)] px-2.5 py-0.5 text-xs font-semibold text-[var(--vy-text)] hover:bg-[var(--vy-surface)] disabled:opacity-50"
            >
              {rechecking ? uiText("確認中…") : uiText("鍵の状態を再確認する")}
            </button>
            <button
              type="button"
              onClick={onDismissUnverified}
              className="shrink-0 rounded-lg p-1 text-[var(--vy-text-dim)] hover:bg-[var(--vy-surface)]"
              aria-label={uiText("閉じる")}
            >
              <IconClose size={13} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * E2EE 自己鍵のアカウント単位バナー (#541)。
 *
 * - mismatch: 自分の鍵がサーバと不一致。警告として残し続ける（確認で消えない）。
 *   [詳細] でダイアログ、[鍵の状態を再確認する] で送信鍵の選び直し。
 * - unverified: 照合不能のため未検証で保存。送信は止めないので控えめな表示のみ。
 *   [閉じる] はこの場限りの非表示（新しいイベントが来ればまた出る）。
 *
 * ペイロードに相手 mid が無いため、トーク単位のバナーにはできない。
 * チャットシェルの最上部にアカウント単位で出す。
 */
export function E2EESelfKeyBanner() {
  const mismatch = useStore((s) => s.e2eeSelfKeyMismatch);
  const unverified = useStore((s) => s.e2eeSelfKeyUnverified);
  const setDialogOpen = useStore((s) => s.setE2EESelfKeyDialogOpen);
  const setUnverified = useStore((s) => s.setE2EESelfKeyUnverified);
  const recheck = useStore((s) => s.recheckE2EESelfKey);
  const [rechecking, setRechecking] = useState(false);

  if (!mismatch && !unverified) return null;

  const handleRecheck = async () => {
    if (rechecking) return;
    setRechecking(true);
    try {
      await recheck();
    } finally {
      setRechecking(false);
    }
  };

  return (
    <E2EESelfKeyBannerView
      mismatch={mismatch}
      unverified={unverified}
      rechecking={rechecking}
      onOpenDialog={() => setDialogOpen(true)}
      onRecheck={() => void handleRecheck()}
      onDismissUnverified={() => setUnverified(null)}
    />
  );
}
