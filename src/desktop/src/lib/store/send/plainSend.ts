/**
 * send/plainSend.ts — 平文（暗号化なし）での送信の許可・確認と、送ったメッセージの記録。
 */

import type { State } from "../state.js";

/** サーバーへ渡す平文の許可。unsupported は相手が非対応か、サーバー側で無効なときだけ。 */
export type AllowPlain = true | "unsupported";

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

const NOT_SENT = "暗号化できなかったため送信しませんでした";

/**
 * 暗号化して送る。相手が非対応か、サーバー側で暗号化が無効なら、サーバーがそのまま平文で送る。
 * それ以外の理由で暗号化できないときは、利用者が確認したときだけ平文で送り直す。
 * 確認はその 1 通だけに効く。
 *
 * 途中でアカウントを切り替えても、送信は `doSend` のアカウントのまま終わらせる。
 * 確認が要るときは、別のアカウントの画面では尋ねず、送らなかったことを知らせる。
 */
export async function sendWithPlainFallback<T extends { ok: boolean }>(
  get: () => Pick<State, "accountId" | "showNotice">,
  accountId: string,
  doSend: (allowPlain: AllowPlain) => Promise<T>,
): Promise<T> {
  let res = await doSend("unsupported");
  const reason = plainConfirmReason(res);
  if (reason !== undefined) {
    if (get().accountId !== accountId) {
      get().showNotice(`切り替え前のアカウントのメッセージは、${NOT_SENT}`);
      return res;
    }
    const question =
      reason === "multi-image"
        ? "複数画像は暗号化なし（平文）で送信されます。このまま送信しますか？"
        : "暗号化に失敗しました。暗号化なし（平文）で送信しますか？";
    if (!window.confirm(question)) {
      get().showNotice(NOT_SENT);
      return { ...res, error: NOT_SENT };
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
