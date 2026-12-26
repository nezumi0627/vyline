/**
 * streamerDisplay.ts
 *
 * 配信者モードで一覧に表示する内容のマスク。プッシュ通知・画面内通知と
 * 同じ考え方で、配信者モード ON のときは相手の名前やメッセージ内容を
 * 画面に出さない。
 *
 * サイドバーのチャット一覧のプレビューは最新メッセージの本文（通知に
 * 準じる内容）なので、配信者モードだけで隠す（streamerMaskNames には
 * 依存しない）。名前の伏せ方そのものは store.ts の displayName /
 * memberDisplayName / shouldMaskStreamerAvatars に任せる。
 */
export function chatListPreviewText(
  preview: { text: string; time: number } | null,
  status: string | undefined,
  streamerMode: boolean,
): string {
  if (streamerMode) return "";
  return preview?.text || status || "";
}
