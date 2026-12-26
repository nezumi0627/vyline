/**
 * send/plainSend.ts — 平文（暗号化なし）での送信の許可・確認と、送ったメッセージの記録。
 */

import type { State } from "../state.js";

/** サーバーへ渡す平文の許可。unsupported は相手が非対応か、サーバー側で無効なときだけ。 */
export type AllowPlain = boolean | "unsupported";

interface SendResponse {
  ok: boolean;
  e2ee?: boolean;
  message?: { id: string } | null;
  messageId?: string;
  messageIds?: string[];
}

/** `accountId:messageId`。このセッションで平文で送ったもの。リロードで消える。 */
const plainSentIds = new Set<string>();

export function wasSentPlain(accountId: string, messageId: string): boolean {
  return plainSentIds.has(`${accountId}:${messageId}`);
}

/** 409 確認要求なら reason を返す（それ以外は undefined） */
function plainConfirmReason(res: object): string | undefined {
  const r = res as { plainSendRequiresConfirmation?: unknown; reason?: unknown };
  if (r.plainSendRequiresConfirmation !== true) return undefined;
  return typeof r.reason === "string" ? r.reason : "encrypt-failed";
}

/**
 * `accountId:chatId`。非対応か、サーバー側で無効だと確認して送ったチャット。リロードで消える。
 * ほかの理由での確認は覚えない。
 */
const confirmedChats = new Set<string>();

function plainConfirmText(reason: string): string {
  switch (reason) {
    case "peer-no-e2ee":
      return "この相手は暗号化（E2EE）に対応していません。暗号化なし（平文）で送信しますか？";
    case "server-disabled":
      return "このチャットはサーバー側で暗号化が無効になっています。暗号化なし（平文）で送信しますか？";
    case "multi-image":
      return "複数画像は暗号化なし（平文）で送信されます。このまま送信しますか？";
    default:
      return "暗号化に失敗しました。暗号化なし（平文）で送信しますか？";
  }
}

export const NOT_SENT = "暗号化できなかったため送信しませんでした";

/**
 * 暗号化して送り、できないときは利用者が確認したときだけ平文で送り直す。
 * 設定（plainSendAutoFallback）がオンか、このチャットで確認済みなら、相手が非対応か
 * サーバー側で暗号化が無効なときに限り、サーバーが確認なしでそのまま平文で送る。
 *
 * 途中でアカウントを切り替えても、送信は `doSend` のアカウントのまま終わらせる。
 * 確認が要るときは、別のアカウントの画面では尋ねず、送らなかったことを知らせる。
 */
export async function sendWithPlainFallback<T extends { ok: boolean }>(
  get: () => Pick<State, "accountId" | "settings" | "showNotice">,
  accountId: string,
  chatId: string,
  doSend: (allowPlain: AllowPlain) => Promise<T>,
): Promise<T> {
  const chatKey = `${accountId}:${chatId}`;
  // 設定はアカウントごとなので、切り替えた後の設定は使わない。
  const { accountId: current, settings } = get();
  const auto = current === accountId && settings.plainSendAutoFallback;
  let res = await doSend(auto || confirmedChats.has(chatKey) ? "unsupported" : false);
  const reason = plainConfirmReason(res);
  if (reason !== undefined) {
    const unsupported = reason === "peer-no-e2ee" || reason === "server-disabled";
    // 続けて送った別のメッセージで、応答を待つ間に確認が済んでいることがある。
    if (!unsupported || !confirmedChats.has(chatKey)) {
      if (get().accountId !== accountId) {
        get().showNotice(`切り替え前のアカウントのメッセージは、${NOT_SENT}`);
        return res;
      }
      if (!window.confirm(plainConfirmText(reason))) {
        get().showNotice(NOT_SENT);
        return { ...res, error: NOT_SENT };
      }
      if (unsupported) confirmedChats.add(chatKey);
    }
    res = await doSend(true);
  }
  const sent = res as SendResponse;
  if (sent.ok && sent.e2ee === false) {
    for (const id of [sent.message?.id, sent.messageId, ...(sent.messageIds ?? [])]) {
      if (id) plainSentIds.add(`${accountId}:${id}`);
    }
  }
  return res;
}

/** 一括送信の後の知らせ。`count` は履歴で確認できた件数。 */
export function mediaBatchNotice(
  total: number,
  res: { count: number; e2ee: boolean },
): string | undefined {
  if (res.count < total) {
    return `${total} 件中 ${res.count} 件だけ送信を確認できました。履歴を確認してください`;
  }
  return res.e2ee ? undefined : "暗号化なし（平文）で送信しました";
}
