import { tr as uiText } from "@/i18n";
import { useState } from "react";
import { createPortal } from "react-dom";
import { IconClose, IconShield } from "@/components/icons";
import { api } from "@/api/client";
import { useStore } from "@/lib/store";
import { formatKeyFingerprint } from "@/utils/keyFingerprint";

/**
 * 相手公開鍵の変更で送信が止まったときの確認ダイアログ (H2 TOFU ピンニング)。
 *
 * サーバが返す相手公開鍵が、初回に見たピン留め鍵と違うため送信を止めた。
 * 正当な理由 (相手の再インストール・機種変更) もあるため、新旧の
 * フィンガープリント (公開鍵の SHA-256、セーフティナンバー相当) を表示し、
 * ユーザーが帯域外で相手と照合したうえで新しい鍵を信頼できる。
 * [新しい鍵を信頼して再送信] を押すと accept API でピンを更新して再送信する。
 * [キャンセル] の場合は送信しないまま (後から吹き出しの再送でもう一度出る)。
 */
export function PeerKeyChangeDialog() {
  const prompt = useStore((s) => s.peerKeyChangePrompt);
  const chats = useStore((s) => s.chats);
  const setPrompt = useStore((s) => s.setPeerKeyChangePrompt);
  const retryMessage = useStore((s) => s.retryMessage);
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (typeof document === "undefined" || !prompt) return null;

  const chat = chats.find((c) => c.id === prompt.chatMid);
  const peerName = chat?.name && !chat.name.startsWith("u") ? chat.name : prompt.mid;

  const handleAccept = async () => {
    if (accepting) return;
    setAccepting(true);
    setError(null);
    try {
      const res = await api.line.acceptPeerKeyChange(
        prompt.accountId,
        prompt.mid,
        prompt.newFingerprint,
      );
      if (!res.ok) {
        setError(
          res.error || "鍵の受け入れに失敗しました。もう一度送信して最新の鍵を確認してください。",
        );
        setAccepting(false);
        return;
      }
      setPrompt(null);
      await retryMessage(prompt.messageId);
    } catch {
      setError("鍵の受け入れに失敗しました。通信状態を確認してから、もう一度お試しください。");
      setAccepting(false);
    }
  };

  const handleClose = () => {
    if (accepting) return;
    setPrompt(null);
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={uiText("相手の暗号化鍵が変わりました")}
    >
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
        onClick={handleClose}
      />

      <div className="vy-scale-in relative w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface)] shadow-2xl transition-all">
        <div className="flex items-center justify-between border-b border-[var(--vy-border)] px-5 py-3.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--vy-text)]">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[color-mix(in_oklab,#f59e0b_15%,transparent)] text-[#f59e0b]">
              <IconShield size={16} />
            </span>
            <span>{uiText("相手の暗号化鍵が変わりました")}</span>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg p-1.5 text-[var(--vy-text-dim)] hover:bg-[var(--vy-surface-muted)]"
            aria-label={uiText("閉じる")}
          >
            <IconClose size={16} />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4 text-sm text-[var(--vy-text)]">
          <p>
            {uiText("「{{name}}」の暗号化鍵が以前と違います。メッセージは送信していません。", {
              name: peerName,
            })}
          </p>
          <p className="text-[var(--vy-text-dim)]">
            {uiText(
              "相手の再インストールや機種変更でも鍵は変わりますが、サーバのなりすましでも変わります。相手と直接確認できる場合は、下の照合番号が一致するか比べてください。一致すれば新しい鍵を信頼してかまいません。",
            )}
          </p>

          <div className="space-y-3 rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface-muted)] p-3">
            <div>
              <div className="text-xs font-semibold text-[var(--vy-text-dim)]">
                {uiText("以前の鍵 (鍵 ID {{id}})", { id: String(prompt.oldKeyId) })}
              </div>
              <div className="mt-1 break-all font-mono text-xs leading-relaxed text-[var(--vy-text)]">
                {formatKeyFingerprint(prompt.oldFingerprint)}
              </div>
            </div>
            <div>
              <div className="text-xs font-semibold text-[var(--vy-text-dim)]">
                {uiText("新しい鍵 (鍵 ID {{id}})", { id: String(prompt.newKeyId) })}
              </div>
              <div className="mt-1 break-all font-mono text-xs leading-relaxed text-[var(--vy-text)]">
                {formatKeyFingerprint(prompt.newFingerprint)}
              </div>
            </div>
          </div>

          {error && (
            <p className="rounded-lg bg-[color-mix(in_oklab,var(--vy-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--vy-danger)]">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--vy-border)] px-5 py-3.5">
          <button
            type="button"
            onClick={handleClose}
            disabled={accepting}
            className="rounded-full border border-[var(--vy-border)] px-4 py-2 text-sm text-[var(--vy-text)] hover:bg-[var(--vy-surface-muted)] disabled:opacity-50"
          >
            {uiText("キャンセル")}
          </button>
          <button
            type="button"
            onClick={() => void handleAccept()}
            disabled={accepting}
            className="rounded-full bg-[var(--vy-accent)] px-4 py-2 text-sm font-semibold text-[var(--vy-on-accent)] disabled:opacity-50"
          >
            {accepting ? uiText("確認中…") : uiText("新しい鍵を信頼して再送信")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
