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
 *
 * 追加の不具合（#502 Devin Review）:
 * - 入力欄から送る LINE 絵文字は本文がすべて同じ置換文字になるため、
 *   本文だけの照合では別の絵文字の履歴で誤確定していた。照合条件に
 *   送信ペイロードの sticon 識別情報を持たせ、履歴側と突き合わせる。
 *   識別情報がどちらかで取れない絵文字送信は確定しない（安全側）。
 */

import { lineStickerUrl } from "../../utils/lineMedia.js";
import type { SticonResource } from "../../utils/lineSticon.js";
import type { Message } from "../store-types.js";

/** LINE 絵文字が本文中に置かれるプレースホルダ文字 */
const STICON_PLACEHOLDER = "\uFFFC";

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
  /** 送信ペイロードに含まれていた LINE 絵文字（本文の出現順） */
  sticons?: readonly SticonResource[];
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

/** 本文中の sticon プレースホルダの出現位置（UTF-16 code units）を返す */
export function sticonPlaceholderPositions(text: string): number[] {
  const positions: number[] = [];
  let idx = text.indexOf(STICON_PLACEHOLDER);
  while (idx !== -1) {
    positions.push(idx);
    idx = text.indexOf(STICON_PLACEHOLDER, idx + 1);
  }
  return positions;
}

/**
 * LINE 絵文字（sticon）の照合。本文のプレースホルダはどの絵文字でも同じ
 * 文字になるため、本文一致だけでは別絵文字を区別できない。絵文字を含む
 * 送信については、送信側・履歴側双方の識別情報（productId / sticonId と
 * 出現位置）が完全に一致する場合だけ認める。どちらかで識別情報が取れ
 * ない場合は確定しない。
 *
 * 位置は trim 済み本文同士でプレースホルダの出現位置として比べる。
 * メタデータの S は未整形本文基準の値で、履歴側の原本文は手元に無い
 * ため、位置の正規化はこちらで完結させる。
 */
function matchesSticons(m: Message, c: TextDeliveryCriteria): boolean {
  const sent = c.sticons ?? [];
  const hist = m.sticons ?? [];
  const involves =
    sent.length > 0 ||
    hist.length > 0 ||
    c.text.includes(STICON_PLACEHOLDER) ||
    (m.text ?? "").includes(STICON_PLACEHOLDER);
  if (!involves) return true;
  if (sent.length === 0 || hist.length === 0) return false;
  if (sent.length !== hist.length) return false;
  const sentPos = sticonPlaceholderPositions(c.text.trim());
  const histPos = sticonPlaceholderPositions((m.text ?? "").trim());
  if (sentPos.length !== sent.length || histPos.length !== hist.length) return false;
  for (let i = 0; i < sent.length; i++) {
    if (sent[i]!.productId !== hist[i]!.productId) return false;
    if (sent[i]!.sticonId !== hist[i]!.sticonId) return false;
    if (sentPos[i] !== histPos[i]) return false;
  }
  return true;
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
      // LINE 絵文字を含む場合は識別情報まで一致しなければ確定しない。
      if (!matchesSticons(m, c)) return false;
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
