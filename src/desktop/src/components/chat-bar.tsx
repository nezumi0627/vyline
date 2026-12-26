/**
 * components/chat-bar.tsx — 公式アカウントのチャットバー（リッチメニュー）。
 *
 * #425。バックエンドは #632 で済み（GET /line/:accountId/chats/:chatMid/chatbar）。
 * 画面はチャット画面の下部（入力欄の直上）に、公式アカウントのときだけ表示する。
 *
 * barItems は 1 件ごとに rich・web・widgetList のいずれか 1 つ。
 * - web: { label, url } — タップで URL を開く。
 * - rich: { label, body, selected } — body はリッチメニューの定義。
 *   形式は実データ次第のため、extractRichAction で防御的に読む。
 *   明確なアクション（uri / message）が取れなければ何もしない（クラッシュしない）。
 * - widgetList: { label, widgets, selected } — v1 では表示のみ。タップ動作なし。
 */

import type { ChatBar, ChatBarItem } from "@/api/line/chats";

export interface ChatBarHandlers {
  onOpenUrl: (url: string) => void;
  onSendMessage: (text: string) => void;
}

/** 公式アカウントかつ barItems があるときだけチャットバーを表示する。 */
export function shouldShowChatBar(
  isOfficial: boolean | undefined,
  chatBar: ChatBar | null | undefined,
): boolean {
  return Boolean(isOfficial) && Array.isArray(chatBar?.barItems) && chatBar.barItems.length > 0;
}

type RichAction = { url?: string; text?: string } | null;

/** LINE のアクション（uri / message）を、パース済みの値から探す。深さは 5 まで。 */
function findAction(value: unknown, depth = 0): RichAction {
  if (value == null || depth > 5) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return /^https?:\/\//i.test(trimmed) ? { url: trimmed } : null;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findAction(entry, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  // LINE のアクション形式: { type: "uri", uri } / { type: "message", text }
  if (typeof obj.type === "string") {
    if (obj.type === "uri" && typeof obj.uri === "string" && obj.uri) {
      return { url: obj.uri };
    }
    if (obj.type === "message" && typeof obj.text === "string" && obj.text) {
      return { text: obj.text };
    }
    // postback など、メッセージとして送れないものは無視する。
    return null;
  }
  // action / areas を持つリッチメニュー定義をたどる。
  if (obj.action !== undefined) return findAction(obj.action, depth + 1);
  if (Array.isArray(obj.areas)) return findAction(obj.areas, depth + 1);
  if (typeof obj.url === "string" && obj.url) return { url: obj.url };
  if (typeof obj.uri === "string" && obj.uri) return { url: obj.uri };
  return null;
}

/**
 * rich 項目の body から実行できるアクションを取り出す。
 * 形式が不明・空・パースできない場合は null（何もしない）。例外を投げない。
 */
export function extractRichAction(body: string): RichAction {
  if (!body || typeof body !== "string") return null;
  try {
    return findAction(JSON.parse(body) as unknown);
  } catch {
    // JSON でなければ素の文字列として扱う。URL なら開く、それ以外は表示のみ。
    const trimmed = body.trim();
    return /^https?:\/\//i.test(trimmed) ? { url: trimmed } : null;
  }
}

/** 1 項目のタップ動作。web は URL を開き、rich は body のアクションを実行する。 */
export function handleChatBarTap(item: ChatBarItem, handlers: ChatBarHandlers): void {
  if (item.web) {
    if (item.web.url) handlers.onOpenUrl(item.web.url);
    return;
  }
  if (item.rich) {
    const action = extractRichAction(item.rich.body);
    if (action?.url) handlers.onOpenUrl(action.url);
    else if (action?.text) handlers.onSendMessage(action.text);
    return;
  }
  // widgetList: v1 ではタップ動作なし（表示のみ）。
}

function itemLabel(item: ChatBarItem): string {
  return item.web?.label ?? item.rich?.label ?? item.widgetList?.label ?? "";
}

function itemSelected(item: ChatBarItem): boolean {
  return item.rich?.selected ?? item.widgetList?.selected ?? false;
}

export function ChatBar({
  barItems,
  onOpenUrl,
  onSendMessage,
}: {
  barItems: ChatBarItem[];
  onOpenUrl: (url: string) => void;
  onSendMessage: (text: string) => void;
}) {
  if (!Array.isArray(barItems) || barItems.length === 0) return null;
  return (
    <div
      role="toolbar"
      aria-label="リッチメニュー"
      className="flex shrink-0 overflow-x-auto border-t border-[var(--vy-border)] bg-[var(--vy-surface)]"
    >
      {barItems.map((item, index) => {
        const label = itemLabel(item);
        const selected = itemSelected(item);
        return (
          <button
            key={`${label}-${index}`}
            type="button"
            aria-label={label}
            aria-pressed={selected || undefined}
            onClick={() => handleChatBarTap(item, { onOpenUrl, onSendMessage })}
            className={`min-h-[44px] min-w-[44px] flex-1 shrink-0 px-4 py-2 text-sm ${
              selected
                ? "bg-[var(--vy-accent-soft)] font-semibold text-[var(--vy-text)]"
                : "text-[var(--vy-text)]"
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
