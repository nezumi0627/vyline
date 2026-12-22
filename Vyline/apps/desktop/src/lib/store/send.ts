/**
 * 送信・編集・取り消し・再送 のスライス。
 */

import type { State, StoreGet, StoreSet } from "./state.js";
import { createSendContext } from "./send/context.js";
import { createTextActions } from "./send/text.js";
import { createStickerActions } from "./send/stickers.js";
import { createEmojiActions } from "./send/emoji.js";
import { createMediaActions } from "./send/media.js";
import { createManageActions } from "./send/manage.js";

export function createSendSlice(
  set: StoreSet,
  get: StoreGet,
): Pick<
  State,
  | "sendMessage"
  | "sendSticker"
  | "sendCombinationSticker"
  | "sendLineEmoji"
  | "sendImageFile"
  | "sendAudio"
  | "revokeMessage"
  | "editMessage"
  | "toggleShowOriginal"
  | "retryMessage"
  | "setPeerKeyChangePrompt"
  | "setPeerKeyChangeNotice"
> {
  const ctx = createSendContext(set, get);
  return {
    setPeerKeyChangePrompt: (v) => set({ peerKeyChangePrompt: v }),
    setPeerKeyChangeNotice: (v) => set({ peerKeyChangeNotice: v }),
    ...createTextActions(ctx),
    ...createStickerActions(ctx),
    ...createEmojiActions(ctx),
    ...createMediaActions(ctx),
    ...createManageActions(ctx),
  };
}
