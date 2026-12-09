/**
 * 送信結果不明時の「履歴による到着確認」の照合ロジック（純粋関数）。
 * send.ts の confirmDeliveryByHistory から使う。
 *
 * 過去の不具合（#500 Devin Review）:
 * - 同じ本文を続けて送ると、先の送信の履歴で後の送信まで誤確定していた。
 *   取り消し時に別のメッセージのサーバー ID を渡す事故にもつながる。
 * - スタンプ照合が URL の部分一致で、桁違いの別スタンプまで一致していた。
 * - 絵文字のみの本文は履歴側の種別が "emoji" になり、空白も履歴側だけ
 *   除かれるため、届いていても確認できなかった。
 */

import { lineStickerUrl } from "../../utils/lineMedia.js";
import type { Message } from "../store-types.js";

/**
 * 照合で許す時刻のずれ（サーバー発行 createdTime と端末時計の差）。
 * 以前は 15 秒許していたが、それだけだと直前の別送信まで候補に入る。
 * 送信開始時点の既知 ID 除外と併用しつつ 3 秒まで絞る。
 */
export const DELIVERY_MATCH_TIME_TOLERANCE_MS = 3_000;

/**
 * 送信開始時点で画面に確定済みだったメッセージ ID を集める。
 * これらは今回の送信より前から存在する履歴なので、到達確認の候補から外す。
 */
export function snapshotKnownMessageIds(messages: readonly Message[], chatId: string): Set<string> {
  const ids = new Set<string>();
  for (const m of messages) {
    if (m.chatId === chatId && m.id && !m.id.startsWith("pending_")) ids.add(m.id);
  }
  return ids;
}

type BaseCriteria = {
  /** 楽観バブルの作成時刻（送信開始時刻） */
  sentAt: number;
  /** 送信開始時点で既知だった履歴 ID */
  excludeIds: ReadonlySet<string>;
};

export type TextDeliveryCriteria = BaseCriteria & {
  type: "text";
  /** 送信した本文（未整形のまま） */
  text: string;
  relatedMessageId?: string;
};

export type StickerDeliveryCriteria = BaseCriteria & {
  type: "sticker";
  stickerId: string;
};

export type EmojiDeliveryCriteria = BaseCriteria & {
  type: "emoji";
  packageId: string;
  sticonId: string;
};

export type DeliveryCriteria =
  | TextDeliveryCriteria
  | StickerDeliveryCriteria
  | EmojiDeliveryCriteria;

function matchesBase(m: Message, c: BaseCriteria): boolean {
  if (m.authorId !== "me") return false;
  if (c.excludeIds.has(m.id)) return false;
  if (m.createdAt < c.sentAt - DELIVERY_MATCH_TIME_TOLERANCE_MS) return false;
  return true;
}

/** スタンプ画像 URL からスタンプ ID を正確に取り出す（部分一致はしない） */
export function stickerIdFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  // CDN プロキシ経由だと URL 全体がエンコードされているため、先に戻してから探す
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    /* デコードできない場合はそのまま使う */
  }
  const hit = decoded.match(/\/sticker\/(\d+)\//);
  return hit ? hit[1]! : null;
}

export function matchesDelivery(m: Message, c: DeliveryCriteria): boolean {
  if (!matchesBase(m, c)) return false;
  switch (c.type) {
    case "text": {
      // 履歴側の種別は、絵文字のみの本文だと "emoji" になる（mappers）。
      // 本文は履歴側で前後空白が除かれるため、送信側も trim して揃える。
      if (m.kind !== "text" && m.kind !== "emoji") return false;
      if ((m.text ?? "").trim() !== c.text.trim()) return false;
      // 返信先が食い違う候補は別のメッセージ。
      if ((m.replyToId ?? undefined) !== (c.relatedMessageId ?? undefined)) return false;
      return true;
    }
    case "sticker": {
      if (m.kind !== "sticker") return false;
      return (
        stickerIdFromUrl(m.sticker) === c.stickerId || m.sticker === lineStickerUrl(c.stickerId)
      );
    }
    case "emoji": {
      return (m.sticons ?? []).some(
        (s) => s.sticonId === c.sticonId && s.productId === c.packageId,
      );
    }
  }
}

/**
 * 候補から到達分を 1 件だけ特定する。複数一致する場合は「どの送信の結果か
 * 区別できない」ため確定せず、undefined を返す（バブルは結果不明のまま残る）。
 */
export function pickDeliveryMatch(
  candidates: readonly Message[],
  criteria: DeliveryCriteria,
): Message | undefined {
  const hits = candidates.filter((m) => matchesDelivery(m, criteria));
  return hits.length === 1 ? hits[0] : undefined;
}
