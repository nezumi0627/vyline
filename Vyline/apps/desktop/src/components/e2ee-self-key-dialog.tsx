import { tr as uiText } from "@/i18n";
import { useState } from "react";
import { createPortal } from "react-dom";
import { IconClose, IconShield } from "@/components/icons";
import { useStore } from "@/lib/store";

export type E2EESelfKeyDialogNote =
  | { kind: "remains"; senderKeyId: number | string }
  | { kind: "failed"; message: string };

export type E2EESelfKeyDialogMismatch = {
  keyId: number | string;
};

/**
 * 純粋表示。store を読まず portal も使わないため SSR テストで直接描ける。
 * recheck の成否は note として渡す。
 */
export function E2EESelfKeyDialogView(props: {
  mismatch: E2EESelfKeyDialogMismatch;
  rechecking: boolean;
  note: E2EESelfKeyDialogNote | null;
  onClose: () => void;
  onRecheck: () => void;
}) {
  const { mismatch, rechecking, note, onClose, onRecheck } = props;
  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={uiText("自分の暗号化鍵がサーバーと一致しません")}
    >
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
        onClick={onClose}
      />

      <div className="vy-scale-in relative w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface)] shadow-2xl transition-all">
        <div className="flex items-center justify-between border-b border-[var(--vy-border)] px-5 py-3.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--vy-text)]">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[color-mix(in_oklab,#f59e0b_15%,transparent)] text-[#f59e0b]">
              <IconShield size={16} />
            </span>
            <span>{uiText("自分の暗号化鍵がサーバーと一致しません")}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--vy-text-dim)] hover:bg-[var(--vy-surface-muted)]"
            aria-label={uiText("閉じる")}
          >
            <IconClose size={16} />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4 text-sm text-[var(--vy-text)]">
          <p>
            {uiText(
              "このアカウントの暗号化鍵（鍵 ID {{id}}）が、サーバーに登録されている公開鍵と一致しませんでした。この鍵は保存されていないため、送信にはサーバーと一致する別の鍵が使われます。一致する鍵がない場合、送信できないことがあります。",
              { id: String(mismatch.keyId) },
            )}
          </p>

          {note?.kind === "remains" && (
            <p className="rounded-lg bg-[color-mix(in_oklab,#f59e0b_12%,transparent)] px-3 py-2 text-xs text-[var(--vy-text)]">
              {uiText(
                "送信鍵として鍵 ID {{senderId}} を確認しましたが、鍵 ID {{id}} の不一致は残っています。LINE Desktop から鍵を再取り込みするか、再ログインしてください。",
                { senderId: String(note.senderKeyId), id: String(mismatch.keyId) },
              )}
            </p>
          )}
          {note?.kind === "failed" && (
            <p className="rounded-lg bg-[color-mix(in_oklab,var(--vy-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--vy-danger)]">
              {note.message}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--vy-border)] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            disabled={rechecking}
            className="rounded-full border border-[var(--vy-border)] px-4 py-2 text-sm text-[var(--vy-text)] hover:bg-[var(--vy-surface-muted)] disabled:opacity-50"
          >
            {uiText("閉じる")}
          </button>
          <button
            type="button"
            onClick={onRecheck}
            disabled={rechecking}
            className="rounded-full bg-[var(--vy-accent)] px-4 py-2 text-sm font-semibold text-[var(--vy-on-accent)] disabled:opacity-50"
          >
            {rechecking ? uiText("確認中…") : uiText("鍵の状態を再確認する")}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 自分の E2EE 鍵がサーバと不一致のときの確認ダイアログ (#541)。
 *
 * #541 のイベントは自分の keychain 鍵が対象で、相手 mid・フィンガープリントは
 * 無い。そのため #539 の相手鍵変更ダイアログと違い「新しい鍵を信頼して再送信」
 * は無く、代わりに [鍵の状態を再確認する] で送信鍵の選び直しを行う。
 * 新規鍵の登録はしないため、スマホ公式のレターシーリングを壊さない。
 * [閉じる] ではダイアログだけ閉じ、警告バナーは mismatch がある限り残る。
 */
export function E2EESelfKeyDialog() {
  const mismatch = useStore((s) => s.e2eeSelfKeyMismatch);
  const dialogOpen = useStore((s) => s.e2eeSelfKeyDialogOpen);
  const setDialogOpen = useStore((s) => s.setE2EESelfKeyDialogOpen);
  const recheck = useStore((s) => s.recheckE2EESelfKey);
  const [rechecking, setRechecking] = useState(false);
  const [note, setNote] = useState<E2EESelfKeyDialogNote | null>(null);

  if (typeof document === "undefined" || !dialogOpen || !mismatch) return null;

  const handleClose = () => {
    if (rechecking) return;
    setNote(null);
    setDialogOpen(false);
  };

  const handleRecheck = async () => {
    if (rechecking) return;
    setRechecking(true);
    setNote(null);
    try {
      const res = await recheck();
      if (!res.ok) {
        setNote({ kind: "failed", message: res.reason ?? "鍵の再確認に失敗しました" });
        return;
      }
      const current = useStore.getState().e2eeSelfKeyMismatch;
      if (!current) {
        // 不一致が解消された。バナーとダイアログが消えるのが合図。
        setDialogOpen(false);
        return;
      }
      if (res.senderKeyId != null) {
        setNote({ kind: "remains", senderKeyId: res.senderKeyId });
      } else {
        setNote({
          kind: "failed",
          message: uiText(
            "一致する鍵が見つかりませんでした。LINE Desktop から鍵を再取り込みするか、再ログインしてください。",
          ),
        });
      }
    } catch {
      setNote({ kind: "failed", message: "鍵の再確認に失敗しました" });
    } finally {
      setRechecking(false);
    }
  };

  return createPortal(
    <E2EESelfKeyDialogView
      mismatch={mismatch}
      rechecking={rechecking}
      note={note}
      onClose={handleClose}
      onRecheck={() => void handleRecheck()}
    />,
    document.body,
  );
}
