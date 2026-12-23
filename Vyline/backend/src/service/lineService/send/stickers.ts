/**
 * lineService/send/stickers.ts — 送信系: スタンプ・コンビネーションスタンプ。
 *
 * lineService/send.ts から挙動を変えずに切り出したもの。
 */

import { runSendRpc } from "../../../line/clientManager.js";
import { encryptLetterSealingMessage } from "@vyline-dev/protocol";
import { assertChatUnlocked, log, requireClient, resolveMyMid } from "../runtime.js";
import {
  e2eeChatCacheKey,
  ensureE2EEIdentityCached,
  isPeerKeyBlockedError,
  markNoE2eePeer,
  noE2eePeers,
  PlainSendConfirmRequiredError,
} from "../e2ee.js";
import { invalidateBoxCursorCache, invalidateMessageBoxesCache } from "../chatCache.js";
import { getBlockedContactIdsForSend } from "../groups.js";
import { SEND_BLOCKED_CHECK_TIMEOUT_MS, rememberSentRaw } from "./shared.js";
import type { SendResult } from "./shared.js";

type CombinationStickerLayoutInfo = {
  width: number;
  height: number;
  rotation: number;
  x: number;
  y: number;
};

type CombinationStickerStickerInfo = {
  stickerId: number;
  productId: number;
  stickerHash: string;
  stickerOptions: string;
  stickerVersion: number;
};

type CombinationStickerLayout = {
  layoutInfo: CombinationStickerLayoutInfo;
  stickerInfo: CombinationStickerStickerInfo;
};

type CombinationStickerMetadata = {
  version: number;
  canvasWidth: number;
  canvasHeight: number;
  stickerLayouts: CombinationStickerLayout[];
};

type CombinationStickerStickerData = {
  packageId: string;
  stickerId: string;
  version: number;
};

export async function sendSticker(
  accountId: string,
  chatMid: string,
  opts?: {
    packageId?: string;
    stickerId?: string;
    isPremium?: boolean;
    /** 平文フォールバックの明示許可。なしの場合は確認要求エラーを投げる (fail-closed)。 */
    allowPlain?: boolean;
  },
): Promise<SendResult> {
  await assertChatUnlocked(accountId, chatMid);
  if (chatMid.startsWith("u")) {
    const blocked = await getBlockedContactIdsForSend(accountId, {
      timeoutMs: SEND_BLOCKED_CHECK_TIMEOUT_MS,
    });
    if (blocked.includes(chatMid)) {
      log.info({ accountId, chatMid }, "sendSticker blocked: user is blocked");
      return { message: null, e2ee: true };
    }
  }
  return runSendRpc(accountId, async () =>
    sendStickerMessage(
      accountId,
      chatMid,
      async () => {
        const packageId = String(opts?.packageId ?? "11537");
        const stickerId = String(opts?.stickerId ?? "52002734");
        // Premium sticker: STKVER=100, 所持チェック不要
        const premium = Boolean(opts?.isPremium);
        const stkver = premium ? "100" : "1";
        const contentMetadata: Record<string, string> = {
          STKPKGID: packageId,
          STKID: stickerId,
          STKVER: stkver,
          STKTXT: "[スタンプ]",
        };
        if (premium) {
          contentMetadata.STKOPT = "A";
        }
        return {
          contentMetadata,
        };
      },
      { ...(opts?.allowPlain ? { allowPlain: true } : {}) },
    ),
  );
}

type CombinationStickerInput = {
  packageId: string;
  stickerId: string;
  x?: number;
  y?: number;
  size?: number;
};

/** frontend sticker-emoji-panel の正規座標空間 (COMBO_EDITOR_SIZE) と同期 */
const COMBO_EDITOR_SPACE = 240;

function buildCombinationStickerLayouts(items: CombinationStickerInput[]): {
  metadata: CombinationStickerMetadata;
  stickers: CombinationStickerStickerData[];
} {
  const canvasWidth = 512;
  const canvasHeight = 512;
  const count = Math.max(1, items.length);

  const toLayoutInfo = (index: number): CombinationStickerLayoutInfo => {
    const item = items[index];
    if (item?.x != null && item?.y != null && item?.size != null) {
      const scale = canvasWidth / COMBO_EDITOR_SPACE;
      const size = Math.max(40, Math.min(canvasWidth, Math.round(item.size * scale)));
      return {
        width: size,
        height: size,
        rotation: 0,
        x: Math.max(0, Math.min(canvasWidth - size, Math.round(item.x * scale))),
        y: Math.max(0, Math.min(canvasHeight - size, Math.round(item.y * scale))),
      };
    }
    switch (count) {
      case 1:
        return { width: 352, height: 352, rotation: 0, x: 80, y: 80 };
      case 2:
        return {
          width: 216,
          height: 216,
          rotation: 0,
          x: index === 0 ? 40 : 256,
          y: 148,
        };
      case 3:
        return index === 0
          ? { width: 240, height: 240, rotation: 0, x: 136, y: 20 }
          : {
              width: 200,
              height: 200,
              rotation: 0,
              x: index === 1 ? 44 : 268,
              y: 248,
            };
      case 4: {
        const col = index % 2;
        const row = Math.floor(index / 2);
        return { width: 192, height: 192, rotation: 0, x: 48 + col * 224, y: 48 + row * 224 };
      }
      case 5:
        if (index < 2) {
          return { width: 176, height: 176, rotation: 0, x: 68 + index * 204, y: 56 };
        }
        return { width: 160, height: 160, rotation: 0, x: 48 + (index - 2) * 148, y: 292 };
      case 6: {
        const col = index % 3;
        const row = Math.floor(index / 3);
        return {
          width: 140,
          height: 140,
          rotation: 0,
          x: 38 + col * 158,
          y: 86 + row * 168,
        };
      }
      default: {
        const cols = count <= 8 ? 3 : 4;
        const rows = Math.ceil(count / cols);
        const cellW = Math.floor((canvasWidth - 72) / cols);
        const cellH = Math.floor((canvasHeight - 72) / rows);
        const col = index % cols;
        const row = Math.floor(index / cols);
        const size = Math.min(cellW, cellH) - 10;
        return {
          width: size,
          height: size,
          rotation: 0,
          x: 36 + col * cellW + Math.floor((cellW - size) / 2),
          y: 36 + row * cellH + Math.floor((cellH - size) / 2),
        };
      }
    }
  };

  const metadata: CombinationStickerMetadata = {
    version: 1,
    canvasWidth,
    canvasHeight,
    stickerLayouts: items.map((item, index) => ({
      layoutInfo: toLayoutInfo(index),
      stickerInfo: {
        stickerId: Number(item.stickerId),
        productId: Number(item.packageId),
        stickerHash: "",
        stickerOptions: "",
        stickerVersion: 1,
      },
    })),
  };

  return {
    metadata,
    stickers: items.map((item) => ({
      packageId: item.packageId,
      stickerId: item.stickerId,
      version: 1,
    })),
  };
}

export async function canCreateCombinationSticker(
  accountId: string,
  packageIds: string[],
): Promise<{ canCreate: boolean; usablePackageIds: string[] }> {
  const client = requireClient(accountId);
  const shop = (
    client.base as unknown as {
      shop: {
        canCreateCombinationSticker: (input: {
          request: { packageIds: string[] };
        }) => Promise<{ canCreate: boolean; usablePackageIds: string[] }>;
      };
    }
  ).shop;
  return await shop.canCreateCombinationSticker({
    request: {
      packageIds,
    },
  });
}

export async function isStickerAvailableForCombinationSticker(
  accountId: string,
  packageId: string,
): Promise<{ availableForCombinationSticker: boolean }> {
  const client = requireClient(accountId);
  const shop = (
    client.base as unknown as {
      shop: {
        isStickerAvailableForCombinationSticker: (input: {
          request: { packageId: string };
        }) => Promise<{ availableForCombinationSticker: boolean }>;
      };
    }
  ).shop;
  return await shop.isStickerAvailableForCombinationSticker({
    request: {
      packageId,
    },
  });
}

export async function createCombinationSticker(
  accountId: string,
  items: CombinationStickerInput[],
  opts?: { idOfPreviousVersionOfCombinationSticker?: string },
): Promise<{ id: string }> {
  if (items.length === 0) {
    throw new Error("at least one sticker is required");
  }
  return await runSendRpc(accountId, async () => {
    return await createCombinationStickerCore(accountId, items, opts);
  });
}

async function createCombinationStickerCore(
  accountId: string,
  items: CombinationStickerInput[],
  opts?: { idOfPreviousVersionOfCombinationSticker?: string },
): Promise<{ id: string }> {
  const client = requireClient(accountId);
  const payload = buildCombinationStickerLayouts(items);
  const shop = (
    client.base as unknown as {
      shop: {
        createCombinationSticker: (input: {
          request: typeof payload & { idOfPreviousVersionOfCombinationSticker: string };
        }) => Promise<{ id: string | number | null | undefined }>;
      };
    }
  ).shop;
  const result = await shop.createCombinationSticker({
    request: {
      ...payload,
      idOfPreviousVersionOfCombinationSticker: opts?.idOfPreviousVersionOfCombinationSticker ?? "",
    },
  });
  return { id: String(result?.id ?? "") };
}

async function sendStickerMessage(
  accountId: string,
  chatMid: string,
  build: (
    client: ReturnType<typeof requireClient>,
    myMid: string,
  ) => Promise<{
    contentMetadata: Record<string, string>;
  }>,
  opts?: { allowPlain?: boolean },
): Promise<SendResult> {
  const client = requireClient(accountId);
  const e2eeKey = e2eeChatCacheKey(accountId, chatMid);
  const myMid = await resolveMyMid(client, accountId);
  const built = await build(client, myMid);

  const sendPlain = async () =>
    client.base.talk.sendMessage({
      to: chatMid,
      contentType: "STICKER",
      contentMetadata: built.contentMetadata,
      e2ee: false,
    });

  let sent: unknown;
  let e2ee: boolean;
  if (noE2eePeers.has(e2eeKey)) {
    // fail-closed: 明示の allowPlain なしに平文では送らない。
    if (!opts?.allowPlain) {
      throw new PlainSendConfirmRequiredError("peer-no-e2ee");
    }
    sent = await sendPlain();
    e2ee = false;
  } else {
    try {
      await ensureE2EEIdentityCached(client, accountId);
      const envelope = await encryptLetterSealingMessage(client, {
        to: chatMid,
        from: myMid,
        contentType: 7, // STICKER
        payload: {},
      });
      sent = await client.base.talk.sendMessage({
        to: chatMid,
        contentType: "STICKER",
        contentMetadata: { ...built.contentMetadata, ...envelope.contentMetadata },
        chunks: envelope.chunks,
        e2ee: true,
      });
      e2ee = true;
    } catch (err) {
      // TOFU ピンと違うか不正な相手公開鍵では送信を止める。平文フォールバックへは落とさない。
      if (isPeerKeyBlockedError(err)) throw err;
      const errMsg = err instanceof Error ? err.message : String(err);
      markNoE2eePeer(accountId, chatMid, err);
      // fail-closed: 明示の allowPlain なしに平文では送らない。
      if (!opts?.allowPlain) {
        throw new PlainSendConfirmRequiredError("encrypt-failed");
      }
      log.warn({ accountId, chatMid, errMsg }, "e2ee sticker send failed, trying plain");
      sent = await sendPlain();
      e2ee = false;
    }
  }

  invalidateMessageBoxesCache(accountId);
  invalidateBoxCursorCache(accountId, chatMid);
  if (sent && typeof sent === "object") {
    const raw = sent as Record<string, unknown>;
    const meta = (raw.contentMetadata ?? {}) as Record<string, string>;
    raw.contentMetadata = { ...built.contentMetadata, ...meta };
    raw.contentType = raw.contentType ?? "STICKER";
  }
  const remembered = await rememberSentRaw(accountId, chatMid, myMid, sent);
  return { message: remembered, e2ee };
}

export async function sendCombinationSticker(
  accountId: string,
  chatMid: string,
  items: CombinationStickerInput[],
  opts?: {
    idOfPreviousVersionOfCombinationSticker?: string;
    /** 平文フォールバックの明示許可。なしの場合は確認要求エラーを投げる (fail-closed)。 */
    allowPlain?: boolean;
  },
): Promise<SendResult> {
  await assertChatUnlocked(accountId, chatMid);
  if (chatMid.startsWith("u")) {
    const blocked = await getBlockedContactIdsForSend(accountId, {
      timeoutMs: SEND_BLOCKED_CHECK_TIMEOUT_MS,
    });
    if (blocked.includes(chatMid)) {
      log.info({ accountId, chatMid }, "sendCombinationSticker blocked: user is blocked");
      return { message: null, e2ee: true };
    }
  }
  if (!items.length) {
    throw new Error("at least one sticker is required");
  }
  return runSendRpc(accountId, async () => {
    const created = await createCombinationStickerCore(accountId, items, opts);
    const { message: remembered, e2ee } = await sendStickerMessage(
      accountId,
      chatMid,
      async () => ({
        contentMetadata: { CSSTKID: created.id },
      }),
      { ...(opts?.allowPlain ? { allowPlain: true } : {}) },
    );
    const sentMeta = (remembered?.contentMetadata ?? null) as Record<string, unknown> | null;
    log.info(
      {
        accountId,
        chatMid,
        combinationStickerId: created.id,
        count: items.length,
        sentMetaKeys: sentMeta ? Object.keys(sentMeta) : null,
        sentMetaHasCsstk: typeof sentMeta?.CSSTKID === "string" && sentMeta.CSSTKID.length > 0,
      },
      "combination sticker sent",
    );
    return { message: remembered, e2ee };
  });
}

/** LINE 絵文字 (sticon) 送信 */
