import { expect, test } from "bun:test";
import { lineStickerUrl } from "../../utils/lineMedia.js";
import type { Message } from "../store-types.js";
import {
  pickDeliveryMatch,
  snapshotKnownMessageIds,
  stickerIdFromUrl,
  type DeliveryCriteria,
} from "./deliveryMatch.js";

const CHAT = "c123";
const SENT_AT = 1_700_000_100_000;

function msg(partial: Partial<Message> & { id: string }): Message {
  return {
    chatId: CHAT,
    authorId: "me",
    kind: "text",
    createdAt: SENT_AT + 1_000,
    status: "sent",
    read: false,
    messageState: "normal",
    ...partial,
  };
}

function textCriteria(
  partial: Partial<Extract<DeliveryCriteria, { type: "text" }>> = {},
): DeliveryCriteria {
  return {
    type: "text",
    text: "了解",
    sentAt: SENT_AT,
    excludeIds: new Set(),
    ...partial,
  };
}

test("snapshotKnownMessageIds collects confirmed ids of the chat only", () => {
  const ids = snapshotKnownMessageIds(
    [
      msg({ id: "100" }),
      msg({ id: "pending_text_1", status: "sending" }),
      msg({ id: "200", chatId: "c999" }),
      msg({ id: "300" }),
    ],
    CHAT,
  );
  expect([...ids].sort()).toEqual(["100", "300"]);
});

test("a previous identical text already known at send start is not a match", () => {
  // 同じ本文を 5 秒前に送って確定済み → 今回の到達分ではない
  const prev = msg({ id: "100", text: "了解", createdAt: SENT_AT - 5_000 });
  const hit = pickDeliveryMatch([prev], textCriteria({ excludeIds: new Set(["100"]) }));
  expect(hit).toBeUndefined();
});

test("an identical text older than the tolerance window is not a match", () => {
  // 既知 ID でなくても、送信開始より十分前の履歴は候補にしない
  const old = msg({ id: "101", text: "了解", createdAt: SENT_AT - 10_000 });
  expect(pickDeliveryMatch([old], textCriteria())).toBeUndefined();
});

test("a new identical text after send start matches", () => {
  const fresh = msg({ id: "102", text: "了解", createdAt: SENT_AT + 2_000 });
  expect(pickDeliveryMatch([fresh], textCriteria())?.id).toBe("102");
});

test("two indistinguishable candidates are not confirmed", () => {
  const a = msg({ id: "103", text: "了解", createdAt: SENT_AT + 1_000 });
  const b = msg({ id: "104", text: "了解", createdAt: SENT_AT + 2_000 });
  expect(pickDeliveryMatch([a, b], textCriteria())).toBeUndefined();
});

test("whitespace-padded sent text matches the trimmed history text", () => {
  const fresh = msg({ id: "105", text: "了解" });
  expect(pickDeliveryMatch([fresh], textCriteria({ text: "  了解  " }))?.id).toBe("105");
});

test("unicode emoji-only text matches the emoji-kind history entry", () => {
  const fresh = msg({ id: "106", kind: "emoji", text: "😊" });
  expect(pickDeliveryMatch([fresh], textCriteria({ text: "😊" }))?.id).toBe("106");
});

test("sticon-only text matches when the sticon identity agrees", () => {
  const fresh = msg({
    id: "107",
    kind: "emoji",
    text: "￼",
    sticons: [{ productId: "p1", sticonId: "s1" }],
  });
  const hit = pickDeliveryMatch(
    [fresh],
    textCriteria({ text: "￼", sticons: [{ productId: "p1", sticonId: "s1" }] }),
  );
  expect(hit?.id).toBe("107");
});

test("a different LINE emoji in history does not confirm an uncertain send", () => {
  // 絵文字 A が結果不明のまま、続けて送った絵文字 B だけが履歴に載るケース。
  // 本文はどちらも同じ置換文字だが、識別情報が違うので確定しない。
  const emojiB = msg({
    id: "120",
    kind: "emoji",
    text: "￼",
    sticons: [{ productId: "p1", sticonId: "sB" }],
  });
  const criteria = textCriteria({
    text: "￼",
    sticons: [{ productId: "p1", sticonId: "sA" }],
  });
  expect(pickDeliveryMatch([emojiB], criteria)).toBeUndefined();
});

test("a LINE emoji send without identity on either side is not confirmed", () => {
  const hist = msg({
    id: "121",
    kind: "emoji",
    text: "￼",
    sticons: [{ productId: "p1", sticonId: "s1" }],
  });
  // 送信側に識別情報が無い
  expect(pickDeliveryMatch([hist], textCriteria({ text: "￼" }))).toBeUndefined();
  // 履歴側に識別情報が無い
  const bare = msg({ id: "122", kind: "emoji", text: "￼" });
  const criteria = textCriteria({
    text: "￼",
    sticons: [{ productId: "p1", sticonId: "s1" }],
  });
  expect(pickDeliveryMatch([bare], criteria)).toBeUndefined();
});

test("sticon order and positions must agree, not just the set of emojis", () => {
  const criteria = textCriteria({
    text: "￼と￼",
    sticons: [
      { productId: "p1", sticonId: "s1" },
      { productId: "p1", sticonId: "s2" },
    ],
  });
  const swapped = msg({
    id: "123",
    kind: "text",
    text: "￼と￼",
    sticons: [
      { productId: "p1", sticonId: "s2" },
      { productId: "p1", sticonId: "s1" },
    ],
  });
  expect(pickDeliveryMatch([swapped], criteria)).toBeUndefined();
  const same = msg({
    id: "124",
    kind: "text",
    text: "￼と￼",
    sticons: [
      { productId: "p1", sticonId: "s1" },
      { productId: "p1", sticonId: "s2" },
    ],
  });
  expect(pickDeliveryMatch([same], criteria)?.id).toBe("124");
  // 同じ絵文字の組でも並び（レイアウト）が違えば別のメッセージ
  const moved = msg({
    id: "125",
    kind: "text",
    text: "と￼￼",
    sticons: [
      { productId: "p1", sticonId: "s1" },
      { productId: "p1", sticonId: "s2" },
    ],
  });
  expect(pickDeliveryMatch([moved], criteria)).toBeUndefined();
  // メタデータの絵文字数と本文のプレースホルダ数が食い違う候補は確定しない
  const inconsistent = msg({
    id: "128",
    kind: "text",
    text: "￼と",
    sticons: [
      { productId: "p1", sticonId: "s1" },
      { productId: "p1", sticonId: "s2" },
    ],
  });
  expect(pickDeliveryMatch([inconsistent], criteria)).toBeUndefined();
});

test("sticon positions are normalized against the trimmed text", () => {
  // 送信側は前後空白付き、履歴側は trim 済み。位置はずらさず一致する。
  const hist = msg({
    id: "126",
    kind: "emoji",
    text: "￼",
    sticons: [{ productId: "p1", sticonId: "s1" }],
  });
  const criteria = textCriteria({
    text: "  ￼  ",
    sticons: [{ productId: "p1", sticonId: "s1" }],
  });
  expect(pickDeliveryMatch([hist], criteria)?.id).toBe("126");
});

test("history that differs only in the emoji is rejected even with same text and reply target", () => {
  const other = msg({
    id: "127",
    kind: "emoji",
    text: "￼",
    replyToId: "555",
    sticons: [{ productId: "p1", sticonId: "sB" }],
  });
  const criteria = textCriteria({
    text: "￼",
    relatedMessageId: "555",
    sticons: [{ productId: "p1", sticonId: "sA" }],
  });
  expect(pickDeliveryMatch([other], criteria)).toBeUndefined();
});

test("a candidate with a different reply target is not a match", () => {
  const other = msg({ id: "108", text: "了解", replyToId: "999" });
  expect(pickDeliveryMatch([other], textCriteria({ relatedMessageId: "555" }))).toBeUndefined();
  const same = msg({ id: "109", text: "了解", replyToId: "555" });
  expect(pickDeliveryMatch([same], textCriteria({ relatedMessageId: "555" }))?.id).toBe("109");
  // 返信なしの送信に、返信付きの候補は一致しない
  const withReply = msg({ id: "110", text: "了解", replyToId: "555" });
  expect(pickDeliveryMatch([withReply], textCriteria())).toBeUndefined();
});

test("sticker match requires the exact sticker id, not a substring", () => {
  const criteria: DeliveryCriteria = {
    type: "sticker",
    stickerId: "1234",
    sentAt: SENT_AT,
    excludeIds: new Set(),
  };
  // 12345 は 1234 を部分文字列として含むが別スタンプ
  const other = msg({ id: "200", kind: "sticker", sticker: lineStickerUrl("12345") });
  expect(pickDeliveryMatch([other], criteria)).toBeUndefined();
  const same = msg({ id: "201", kind: "sticker", sticker: lineStickerUrl("1234") });
  expect(pickDeliveryMatch([same], criteria)?.id).toBe("201");
});

test("stickerIdFromUrl extracts the id segment exactly", () => {
  expect(stickerIdFromUrl(lineStickerUrl("987"))).toBe("987");
  expect(stickerIdFromUrl("https://example.com/sticker/42/android/sticker.png")).toBe("42");
  expect(stickerIdFromUrl("🧩")).toBeNull();
  expect(stickerIdFromUrl(undefined)).toBeNull();
});

test("emoji match requires the same product and sticon ids", () => {
  const criteria: DeliveryCriteria = {
    type: "emoji",
    packageId: "pkg1",
    sticonId: "stk1",
    sentAt: SENT_AT,
    excludeIds: new Set(),
  };
  const wrong = msg({
    id: "300",
    kind: "emoji",
    text: "￼",
    sticons: [{ productId: "pkg1", sticonId: "stk2" }],
  });
  expect(pickDeliveryMatch([wrong], criteria)).toBeUndefined();
  const same = msg({
    id: "301",
    kind: "emoji",
    text: "￼",
    sticons: [{ productId: "pkg1", sticonId: "stk1" }],
  });
  expect(pickDeliveryMatch([same], criteria)?.id).toBe("301");
});

test("messages from other authors never match", () => {
  const theirs = msg({ id: "400", authorId: "u999", text: "了解" });
  expect(pickDeliveryMatch([theirs], textCriteria())).toBeUndefined();
});
