/**
 * 平文フォールバックの画面側。暗号化できない理由ごとの確認、再送しないこと、
 * アカウントを切り替えたときの送信元、「暗号化なし」の目印の保持を確かめる。
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mapMessage } from "../../mappers.js";
import { useStore } from "../../store.js";
import { type AllowPlain, mediaBatchNotice, sendWithPlainFallback } from "./plainSend.js";

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;
const originalSettings = useStore.getState().settings;
const CHAT = `u${"1".repeat(32)}`;
const A = "account-a";
const B = "account-b";

type Sent = { url: string; body: Record<string, unknown> };
let sent: Sent[] = [];
let confirms: string[] = [];
let answer = false;
let reply: (request: Sent) => Response | Promise<Response>;
let history: unknown[] = [];

const needsConfirm = (reason: string) =>
  Response.json(
    { ok: false, error: "x", plainSendRequiresConfirmation: true, reason },
    { status: 409 },
  );
const lineMessage = (id: string, extra: object = {}) => ({
  id,
  from: "me",
  to: CHAT,
  text: "hello",
  contentType: "NONE",
  createdTime: Date.now(),
  isMyMessage: true,
  ...extra,
});
const setAuto = (plainSendAutoFallback: boolean) =>
  useStore.setState({ settings: { ...originalSettings, plainSendAutoFallback } });
const own = () => useStore.getState().messages.filter((m) => m.authorId === "me");
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(5);
  expect(done()).toBe(true);
}

beforeEach(() => {
  sent = [];
  confirms = [];
  answer = false;
  history = [];
  globalThis.window = {
    confirm: (text: string) => {
      confirms.push(text);
      return answer;
    },
    alert: () => {},
  } as never;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!/\/send(Message|-sticker|-emoji|-media|-combination-sticker)/.test(url)) {
      return Response.json({ ok: true, messages: history });
    }
    const request = { url, body: JSON.parse(String(init?.body)) as Record<string, unknown> };
    sent.push(request);
    return reply(request);
  }) as unknown as typeof fetch;
  useStore.setState({
    accountId: A,
    demoMode: false,
    activeChatId: CHAT,
    chats: [],
    messages: [],
    blockedMids: [],
    notice: null,
  });
  setAuto(true);
});

afterEach(() => {
  useStore.setState({ settings: originalSettings });
  useStore.setState({ accountId: null, activeChatId: null, chats: [], messages: [], notice: null });
  globalThis.fetch = originalFetch;
  globalThis.window = originalWindow;
});

test("設定がオンなら、最初の要求から非対応の相手だけの平文を許可し、送信後に知らせる", async () => {
  reply = () => Response.json({ ok: true, e2ee: false, message: lineMessage("p1") });
  await useStore.getState().sendMessage(CHAT, "hello");
  await until(() => own()[0]?.id === "p1");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.body.allowPlain).toBe("unsupported");
  expect(confirms).toHaveLength(0);
  expect(useStore.getState().notice).toContain("暗号化なし");
});

test("encrypt-failed は確認し、断られたら送らない", async () => {
  reply = () => needsConfirm("encrypt-failed");
  await useStore.getState().sendMessage(CHAT, "hello");
  await until(() => own()[0]?.status === "failed");
  expect(confirms).toHaveLength(1);
  expect(sent).toHaveLength(1);
  expect(own()[0]?.deliveryError).toContain("送信しませんでした");
});

test("encrypt-failed の確認は、その 1 通だけに効く", async () => {
  answer = true;
  reply = ({ body }) =>
    body.allowPlain === true
      ? Response.json({ ok: true, e2ee: false })
      : needsConfirm("encrypt-failed");
  await useStore.getState().sendSticker(CHAT, "1", "2");
  await until(() => own()[0]?.status === "sent");
  await useStore.getState().sendLineEmoji(CHAT, "1", "3");
  await until(() => own().every((m) => m.status === "sent") && own().length === 2);
  expect(sent.map((s) => s.body.allowPlain)).toEqual(["unsupported", true, "unsupported", true]);
  expect(confirms).toHaveLength(2);
});

test("結果不明と送信制限では、送り直さず状態だけを出す", async () => {
  for (const [deliveryStatus, status] of [
    ["unknown", "uncertain"],
    ["restricted", "restricted"],
  ] as const) {
    for (const send of [
      () => useStore.getState().sendSticker(CHAT, "1", "2"),
      () => useStore.getState().sendLineEmoji(CHAT, "1", "3"),
      () => useStore.getState().sendCombinationSticker(CHAT, [{ packageId: "1", stickerId: "2" }]),
    ]) {
      sent = [];
      useStore.setState({ messages: [] });
      reply = () => Response.json({ ok: false, error: "x", deliveryStatus }, { status: 502 });
      await send();
      await until(() => own()[0]?.status === status);
      expect(sent).toHaveLength(1);
      expect(confirms).toHaveLength(0);
    }
  }
});

test("送信中に切り替えても、元のアカウントから 1 回だけ送り、別のアカウントの画面は変えない", async () => {
  let respond!: (response: Response) => void;
  reply = () => new Promise<Response>((resolve) => (respond = resolve));
  await useStore.getState().sendMessage(CHAT, "hello");
  await until(() => sent.length === 1);
  useStore.getState().setAccountId(B);
  respond(Response.json({ ok: true, e2ee: false, message: lineMessage("p-switch") }));
  await Bun.sleep(20);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.url).toContain(`/${A}/`);
  expect(useStore.getState().messages).toEqual([]);
  expect(useStore.getState().notice).toBeNull();
});

test("切り替えた後に確認が要ると分かったら、尋ねも送りもせずに知らせる", async () => {
  answer = true;
  let respond!: (response: Response) => void;
  reply = () => new Promise<Response>((resolve) => (respond = resolve));
  await useStore.getState().sendMessage(CHAT, "hello");
  await until(() => sent.length === 1);
  useStore.getState().setAccountId(B);
  respond(needsConfirm("encrypt-failed"));
  await until(() => useStore.getState().notice !== null);
  expect(useStore.getState().notice).toContain("送信しませんでした");
  expect(confirms).toHaveLength(0);
  expect(sent).toHaveLength(1);
});

test("「暗号化なし」の目印は、履歴を取り直しても残る", async () => {
  reply = () => Response.json({ ok: true, e2ee: false, message: lineMessage("p-mark") });
  await useStore.getState().sendMessage(CHAT, "hello");
  await until(() => own()[0]?.id === "p-mark");
  history = [lineMessage("p-other"), lineMessage("p-mark")];
  await useStore.getState().refreshMessages(CHAT, { force: true });
  const byId = new Map(own().map((m) => [m.id, m.e2ee]));
  expect(byId.get("p-mark")).toBe(false);
  expect(byId.get("p-other")).toBeUndefined();
});

test("画像・複数画像の目印も、同じアカウントの履歴にだけ付く", async () => {
  const image = (id: string) => lineMessage(id, { contentType: "IMAGE", text: null }) as never;
  const get = () => useStore.getState();
  await sendWithPlainFallback(get, A, CHAT, async () => ({
    ok: true,
    e2ee: false,
    messageId: "i1",
  }));
  await sendWithPlainFallback(get, A, CHAT, async () => ({
    ok: true,
    e2ee: false,
    messageIds: ["i2", "i3"],
  }));
  await sendWithPlainFallback(get, A, CHAT, async () => ({
    ok: true,
    e2ee: true,
    messageId: "i4",
  }));
  for (const id of ["i1", "i2", "i3"]) {
    expect(mapMessage(image(id), CHAT, A).e2ee).toBe(false);
    expect(mapMessage(image(id), CHAT, B).e2ee).toBeUndefined();
  }
  expect(mapMessage(image("i4"), CHAT, A).e2ee).toBeUndefined();
});

test("複数画像は、暗号化できないことを確認してから送る", async () => {
  const get = () => useStore.getState();
  const modes: unknown[] = [];
  const send = async (allowPlain: unknown): Promise<{ ok: boolean }> => {
    modes.push(allowPlain);
    return allowPlain === true
      ? { ok: true }
      : ({ ok: false, plainSendRequiresConfirmation: true, reason: "multi-image" } as never);
  };
  expect((await sendWithPlainFallback(get, A, CHAT, send)).ok).toBe(false);
  expect(modes).toEqual(["unsupported"]);
  answer = true;
  expect((await sendWithPlainFallback(get, A, CHAT, send)).ok).toBe(true);
  expect(modes).toEqual(["unsupported", "unsupported", true]);
  expect(confirms[0]).toContain("複数画像");
});

/** サーバーの代わり。allowPlain が足りなければ、理由を付けて 409 と同じ形で返す。 */
function fakeSend(reason: string) {
  const modes: AllowPlain[] = [];
  const send = async (allowPlain: AllowPlain): Promise<{ ok: boolean }> => {
    modes.push(allowPlain);
    const unsupported = reason === "peer-no-e2ee" || reason === "server-disabled";
    return allowPlain === true || (allowPlain === "unsupported" && unsupported)
      ? { ok: true }
      : ({ ok: false, plainSendRequiresConfirmation: true, reason } as never);
  };
  return { modes, send };
}

test("設定がオフなら、非対応の相手でも確認し、確認したアカウントとチャットだけを覚える", async () => {
  setAuto(false);
  answer = true;
  const get = () => useStore.getState();
  for (const [reason, text] of [
    ["peer-no-e2ee", "対応していません"],
    ["server-disabled", "サーバー側で暗号化が無効"],
  ] as const) {
    confirms = [];
    useStore.setState({ accountId: A });
    const { modes, send } = fakeSend(reason);
    await sendWithPlainFallback(get, A, reason, send);
    await sendWithPlainFallback(get, A, reason, send);
    expect(modes).toEqual([false, true, "unsupported"]);
    expect(confirms).toHaveLength(1);
    expect(confirms[0]).toContain(text);

    useStore.setState({ accountId: B });
    await sendWithPlainFallback(get, B, reason, send);
    expect(modes.slice(3)).toEqual([false, true]);
  }
});

test("設定がオフのとき、断った確認と、暗号化の失敗・複数画像の確認は覚えない", async () => {
  setAuto(false);
  const get = () => useStore.getState();
  const declined = fakeSend("peer-no-e2ee");
  await sendWithPlainFallback(get, A, "c-declined", declined.send);
  await sendWithPlainFallback(get, A, "c-declined", declined.send);
  expect(declined.modes).toEqual([false, false]);

  answer = true;
  for (const reason of ["encrypt-failed", "multi-image"]) {
    const { modes, send } = fakeSend(reason);
    await sendWithPlainFallback(get, A, reason, send);
    await sendWithPlainFallback(get, A, reason, send);
    expect(modes).toEqual([false, true, false, true]);
  }
});

test("送る前にアカウントが切り替わっていたら、切り替え後の設定を使わない", async () => {
  useStore.setState({ accountId: B });
  const { modes, send } = fakeSend("peer-no-e2ee");
  await sendWithPlainFallback(() => useStore.getState(), A, "c-other", send);
  expect(modes).toEqual([false]);
  expect(confirms).toHaveLength(0);
});

test("keepDraft なら、書きかけの文と返信先を残し、返信にしない", async () => {
  reply = () => Response.json({ ok: true, e2ee: true, message: lineMessage("p-menu") });
  useStore.getState().setDraft(CHAT, "書きかけ");
  useStore.setState({ replyToId: "r1" });
  const drafts = useStore.getState().drafts;
  await useStore.getState().sendMessage(CHAT, "メニュー", { keepDraft: true });
  await until(() => own()[0]?.id === "p-menu");
  expect(sent[0]!.body.relatedMessageId).toBeUndefined();
  expect(useStore.getState().drafts).toEqual(drafts);
  expect(useStore.getState().replyToId).toBe("r1");
  useStore.setState({ replyToId: null, drafts: {} });
});

test("一括送信で確認できた件数が足りなければ、件数を知らせる", () => {
  expect(mediaBatchNotice(3, { count: 0, e2ee: false })).toContain("3 件中 0 件");
  expect(mediaBatchNotice(3, { count: 2, e2ee: false })).toContain("3 件中 2 件");
  expect(mediaBatchNotice(3, { count: 3, e2ee: false })).toContain("暗号化なし");
  expect(mediaBatchNotice(3, { count: 3, e2ee: true })).toBeUndefined();
});

test("設定がオフで 2 通続けて送っても、確認は 1 回だけ出す", async () => {
  setAuto(false);
  answer = true;
  const get = () => useStore.getState();
  for (const [reason, count] of [
    ["peer-no-e2ee", 1],
    ["server-disabled", 1],
    ["encrypt-failed", 2],
  ] as const) {
    confirms = [];
    const { modes, send } = fakeSend(reason);
    const results = await Promise.all([
      sendWithPlainFallback(get, A, `c-pair-${reason}`, send),
      sendWithPlainFallback(get, A, `c-pair-${reason}`, send),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(modes.filter((m) => m === true)).toHaveLength(2);
    expect(confirms).toHaveLength(count);
  }
});

test("画像を送れなかったら、内部のエラー文を出さずに知らせる", async () => {
  useStore.setState({ settings: { ...originalSettings, highQualityImages: true } });
  const file = new File([new Uint8Array(4)], "a.mp4", { type: "video/mp4" });
  reply = () => Response.json({ ok: false, error: "internal detail" }, { status: 500 });
  await useStore.getState().sendImageFile(CHAT, file);
  await until(() => useStore.getState().notice !== null);
  expect(sent).toHaveLength(1);
  expect(own()).toEqual([]);
  expect(useStore.getState().notice).toBe("動画を送信できませんでした");
});
