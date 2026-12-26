/**
 * chats/chatbar.ts — 公式アカウントのチャットバー（リッチメニュー）取得。
 *
 * 手順: getBuddyDetailWithPersonal で richMenuId / richMenuRevision を取り、
 * getBuddyChatBarV2 で BuddyChatBar を取る（2段呼び）。
 * 取得失敗時はベストエフォートで chatBar: null を返し、
 * 呼び出し元（公式トークの表示）を壊さない。
 */

import type * as LINETypes from "@vyline-dev/protocol/line-types";
import { log, withTimeout } from "../runtime.js";
import type { LineClient } from "./types.js";

const CHATBAR_RPC_TIMEOUT_MS = 8_000;

export interface BuddyChatBarResult {
  /** 公式アカウントがリッチメニューを表示する設定か */
  showRichMenu: boolean;
  /** getBuddyDetailWithPersonal から取れた richMenuId（無ければ null） */
  richMenuId: string | null;
  /** BuddyChatBar（取得できなければ null）。1 件に入るのは rich・web・widgetList のどれか 1 つ */
  chatBar: { barItems: Partial<LINETypes.BuddyChatBar["barItems"][number]>[] } | null;
}

/**
 * 公式アカウントのチャットバーを取得する。RPC 失敗時は例外を投げず
 * chatBar: null を返す（ベストエフォート）。未ログインのときだけ
 * requireClient 由来の NotLoggedInError が呼び出し元へ伝わる。
 */
export async function fetchBuddyChatBar(
  client: LineClient,
  buddyMid: string,
): Promise<BuddyChatBarResult> {
  const empty: BuddyChatBarResult = { showRichMenu: false, richMenuId: null, chatBar: null };
  let detail: LINETypes.getBuddyDetailWithPersonal_result["success"];
  try {
    detail = await withTimeout(
      client.base.buddy.getBuddyDetailWithPersonal({
        buddyMid,
        attributeSet: ["RICH_MENU_ID"],
      }),
      CHATBAR_RPC_TIMEOUT_MS,
      "getBuddyDetailWithPersonal",
    );
  } catch (err) {
    log.debug({ buddyMid, err }, "getBuddyDetailWithPersonal failed, returning no chat bar");
    return empty;
  }
  const showRichMenu = detail.buddyDetail?.showRichMenu ?? false;
  const richMenuId = detail.personalDetail?.richMenuId || null;
  const richMenuRevision = detail.buddyDetail?.richMenuRevision ?? 0;
  // セカンダリからは showRichMenu が常に false で返るため、V2 を呼ぶかは
  // richMenuId の有無だけで判断する（live 確認 2026-12-26：公式アカウント
  // 58件全てで showRichMenu=false だった）。
  if (!richMenuId) return { showRichMenu, richMenuId, chatBar: null };
  try {
    const chatBar = await withTimeout(
      client.base.buddy.getBuddyChatBarV2({
        request: { buddyMid, chatBarRevision: richMenuRevision, richMenuId },
      }),
      CHATBAR_RPC_TIMEOUT_MS,
      "getBuddyChatBarV2",
    );
    return { showRichMenu, richMenuId, chatBar };
  } catch (err) {
    log.debug({ buddyMid, err }, "getBuddyChatBarV2 failed, returning no chat bar");
    return { showRichMenu, richMenuId, chatBar: null };
  }
}
