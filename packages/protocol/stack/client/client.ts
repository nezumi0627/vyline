import type { BaseClient } from "../base/mod.js";
import { Square, SquareChat } from "./features/square/mod.js";
import { continueRequest } from "../base/mod.js";
import { Chat } from "./features/chat/mod.js";
import { User } from "./features/user/mod.js";
import { TypedEventEmitter } from "../base/core/typed-event-emitter/index.js";
import { SquareMessage, TalkMessage } from "./features/message/mod.js";
import type * as LINETypes from "@vyline-dev/protocol/line-types";
import type {
  CompactMessageResponse,
  SendCompactMessageOptions,
} from "../base/service/talk/mod.ts";
import {
  getMyProfile,
  type MyProfileUpdate,
  updateMyProfile,
  uploadMyProfileBackground,
  uploadMyProfileImage,
} from "./features/profile.js";
import { createLiffClient, type LiffClient } from "./features/liff.js";
export * as liff from "./features/liff.js";
export * as voom from "./features/voom.js";
import {
  createVoomClient,
  VoomChannelId,
  type VoomClient,
  voomRest,
  type VoomRestOptions,
  type VoomRestResponse,
} from "./features/voom.js";
export { VoomChannelId };
export type { VoomClient, VoomRestOptions, VoomRestResponse };
export type { CompactMessageResponse, SendCompactMessageOptions };

const MIDS_PER_REQUEST = 100;
export * as call from "./features/call/mod.js";
export * as audio from "./features/call/audio.js";
import {
  type CallClient,
  type CancelCallEvent,
  createCallClient,
  type IncomingCallEvent,
  parseCancelCall,
  parseIncomingCall,
} from "./features/call/mod.js";
export type {
  CallClient,
  CallType,
  CancelCallEvent,
  IncomingCallEvent,
} from "./features/call/mod.js";
export { Chat, Square, SquareChat, SquareMessage, TalkMessage, User };
export { ProfileAttribute } from "./features/profile.js";
export type { MyProfileUpdate } from "./features/profile.js";
export interface ListenOptions {
  /**
   * A boolean of whether to enable receiving talk events.
   * @default true
   */
  talk?: boolean;

  /**
   * A boolean of whether to enable receiving square (OpenChat) events.
   * @default false
   */
  square?: boolean;

  /**
   * A AbortSignal to stop listening.
   */
  signal?: AbortSignal;
}
export type ClientEvents = {
  message: (message: TalkMessage) => void;
  event: (event: LINETypes.Operation) => void;
  "square:message": (message: SquareMessage) => void;
  "square:event": (event: LINETypes.SquareEvent) => void;
  "call:incoming": (event: IncomingCallEvent) => void;
  "call:cancel": (event: CancelCallEvent) => void;
};

function isApiNotCapable(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /API method not capable/i.test(msg);
}

/**
 * Fetch `items` in batches; a rejected batch is retried item by item so one
 * poisoned MID (deleted/forbidden chat or contact) cannot sink the whole sync.
 * Errors that mean the RPC itself is unavailable still abort immediately.
 */
async function fetchInBatches<T, R>(
  items: T[],
  batchSize: number,
  fetchBatch: (batch: T[]) => Promise<R[]>,
  onItemError?: (item: T, err: unknown) => R[] | undefined,
): Promise<R[]> {
  const out: R[] = [];
  let firstError: unknown;
  let succeeded = 0;
  for (let offset = 0; offset < items.length; offset += batchSize) {
    const batch = items.slice(offset, offset + batchSize);
    try {
      out.push(...(await fetchBatch(batch)));
      succeeded++;
    } catch (e) {
      if (isApiNotCapable(e)) throw e;
      firstError ??= e;
      for (const item of batch) {
        try {
          out.push(...(await fetchBatch([item])));
          succeeded++;
        } catch (itemErr) {
          if (isApiNotCapable(itemErr)) throw itemErr;
          firstError ??= itemErr;
          // Skip or stub the rejected MID, keep the rest of the batch.
          const fallback = onItemError?.(item, itemErr);
          if (fallback) out.push(...fallback);
        }
      }
    }
  }
  // Every call rejected is a systemic failure (auth, endpoint down), not a
  // handful of poisoned MIDs — rethrow so callers keep their cached fallback
  // instead of treating an empty list as a successful sync.
  if (!succeeded && firstError) throw firstError;
  return out;
}

export class Client extends TypedEventEmitter<ClientEvents> {
  readonly base: BaseClient;
  #liff?: LiffClient;
  constructor(base: BaseClient) {
    super();
    this.base = base;
  }

  get liff(): LiffClient {
    if (!this.#liff) this.#liff = createLiffClient(this);
    return this.#liff;
  }

  voomRest<T = unknown>(opts: VoomRestOptions): Promise<VoomRestResponse<T>> {
    return voomRest(this, opts);
  }

  #voom?: VoomClient;
  get voom(): VoomClient {
    if (!this.#voom) this.#voom = createVoomClient(this);
    return this.#voom;
  }

  #call?: CallClient;
  /** Call control-plane wrapper (#148 v3.0). Media plane TBD. */
  get call(): CallClient {
    if (!this.#call) this.#call = createCallClient(this);
    return this.#call;
  }

  /**
   * Listens events.
   * @param opts Options
   * @returns TypedEventEmitter
   */
  listen(opts: ListenOptions = { talk: true, square: true }): void {
    const polling = this.base.createPolling();
    const signal = opts.signal;
    signal &&
      signal.addEventListener("abort", () => {
        this.base.push.opStream.close();
        this.base.push.sqStream.close();
      });
    if (opts.talk) {
      (async () => {
        for await (const event of polling.listenTalkEvents()) {
          this.emit("event", event);
          if (event.type === "SEND_MESSAGE" || event.type === "RECEIVE_MESSAGE") {
            this.emit(
              "message",
              new TalkMessage({
                raw: await this.base.e2ee.decryptE2EEMessage(event.message),
                client: this,
              }),
            );
          } else if (event.type === "NOTIFIED_RECEIVED_CALL") {
            this.emit("call:incoming", parseIncomingCall(event));
          } else if (event.type === "CANCEL_CALL") {
            this.emit("call:cancel", parseCancelCall(event));
          }
        }
      })();
    }
    if (opts.square) {
      (async () => {
        for await (const event of polling.listenSquareEvents()) {
          this.emit("square:event", event);
          if (event.type === "NOTIFICATION_MESSAGE") {
            this.emit(
              "square:message",
              new SquareMessage({
                raw: event.payload.notificationMessage.squareMessage,
                client: this,
              }),
            );
          }
        }
      })();
    }
  }

  /** Gets auth token for LINE. */
  get authToken(): string {
    // NOTE: client is constructed when logined, so authToken is not undefined.
    return this.base.authToken as string;
  }

  /**
   * Sends a compact talk message through `/CA5` or `/ECA5`.
   * When `e2ee` is omitted, LINE E2EE retry errors fall back to compact E2EE.
   */
  sendCompactMessage(
    to: string,
    input: string | Omit<SendCompactMessageOptions, "to">,
  ): Promise<CompactMessageResponse> {
    if (typeof input === "string") {
      return this.base.talk.sendCompactMessage({ to, text: input });
    }
    return this.base.talk.sendCompactMessage({ ...input, to });
  }

  /** Returns the signed-in user's own profile. */
  getMyProfile(): Promise<LINETypes.Profile> {
    return getMyProfile(this);
  }

  /**
   * Updates one or more attributes on the signed-in user's profile.
   * @example client.updateMyProfile({ statusMessage: "今日も頑張る" })
   */
  updateMyProfile(update: MyProfileUpdate): Promise<void> {
    return updateMyProfile(this, update);
  }

  /** Convenience: rename the signed-in user. */
  updateMyDisplayName(displayName: string): Promise<void> {
    return updateMyProfile(this, { displayName });
  }

  /** Convenience: set the signed-in user's status message (ステメ). */
  updateMyStatusMessage(statusMessage: string): Promise<void> {
    return updateMyProfile(this, { statusMessage });
  }

  /**
   * Uploads a new profile picture for the signed-in user (the avatar
   * shown in chats).  Returns the OBS object id + hash.
   */
  uploadMyProfileImage(data: Blob): Promise<{ objId: string; objHash: string }> {
    return uploadMyProfileImage(this, data);
  }

  /**
   * Uploads a new profile background (the cover photo behind the
   * profile picture on the user's profile page).
   */
  uploadMyProfileBackground(data: Blob): Promise<{ objId: string; objHash: string }> {
    return uploadMyProfileBackground(this, data);
  }

  /**
   * Fetches all chat rooms the user joined.
   */
  async fetchJoinedChats(): Promise<Chat[]> {
    const joined = await this.base.talk.getAllChatMids({
      request: {
        withMemberChats: true,
      },
      syncReason: "INTERNAL",
    });
    const chats = await fetchInBatches(
      joined.memberChatMids,
      MIDS_PER_REQUEST,
      async (chatMids) => (await this.base.talk.getChats({ chatMids })).chats,
      // A rejected chat still gets a stub entry: the chat list is the
      // membership source of truth, and dropping the MID would silently
      // remove a group the user still belongs to from the roster.
      (chatMid) => [{ chatMid, chatName: "" } as LINETypes.Chat],
    );
    return chats.map((raw) => new Chat({ client: this, raw }));
  }

  /** Fetches all friends. V3→V2→getUser fallback for #71. */
  async fetchUsers(): Promise<User[]> {
    const { userFriendMids } = await this.base.relation.getUserFriendIds({
      request: { blockStatus: "ALL" },
    });
    if (!userFriendMids?.length) return [];
    try {
      const responses = await fetchInBatches(
        userFriendMids,
        MIDS_PER_REQUEST,
        async (mids) => (await this.base.relation.getContactsV3({ mids })).responses,
      );
      return responses.map((raw) => new User({ client: this, raw }));
    } catch (e) {
      if (!isApiNotCapable(e)) throw e;
    }
    try {
      const contactEntries = await fetchInBatches(
        userFriendMids,
        MIDS_PER_REQUEST,
        async (mids) =>
          Object.entries((await this.base.talk.getContactsV2({ mids })).contacts ?? {}),
      );
      const contacts = Object.fromEntries(contactEntries);
      // V2 returns { contacts: Record<mid, entry> }; shim to V3 shape.
      const out: User[] = [];
      for (const [mid, entry] of Object.entries(contacts)) {
        out.push(
          new User({
            client: this,
            raw: { ...(entry as object), targetUserMid: mid } as never,
          }),
        );
      }
      if (out.length) return out;
    } catch (e) {
      if (!isApiNotCapable(e)) throw e;
    }
    const out: User[] = [];
    for (const mid of userFriendMids) {
      try {
        out.push(await this.getUser(mid));
      } catch {
        /* skip unreachable */
      }
    }
    return out;
  }

  /**
   * Fetches all squares the user joined.
   */
  async fetchJoinedSquares(): Promise<Square[]> {
    const joined = await continueRequest({
      handler: (arg) => this.base.square.getJoinedSquares(arg),
      arg: { limit: 100 },
    });
    return joined.squares.map((raw) => new Square({ raw, client: this }));
  }
  /**
   * Fetches all square chats the user joined.
   */
  async fetchJoinedSquareChats(): Promise<SquareChat[]> {
    const response = await this.base.square.fetchMyEvents({
      limit: 200,
    });
    const squareChats: SquareChat[] = [];
    for (const event of response.events) {
      if (event.payload.notifiedCreateSquareChatMember) {
        squareChats.push(
          new SquareChat({
            client: this,
            raw: event.payload.notifiedCreateSquareChatMember.chat,
          }),
        );
      }
    }
    return squareChats;
  }

  /**
   * Gets user by mid.
   * @param mid User mid
   * @returns User
   */
  async getUser(mid: string): Promise<User> {
    const res = await this.base.relation.getContactsV3({
      mids: [mid],
    });
    const raw = res.responses[0];
    return new User({
      client: this,
      raw,
    });
  }

  /**
   * Gets chat by mid.
   * @param chatMid Chat mid
   * @returns Chat
   */
  async getChat(chatMid: string): Promise<Chat> {
    const raw = await this.base.talk.getChat({
      chatMid,
      withInvitees: true,
      withMembers: true,
    });
    // 退出・キック済みだと chats[0] が undefined になる
    if (!raw || typeof (raw as { chatMid?: string }).chatMid !== "string") {
      throw new Error(`getChat: chat not found (${chatMid})`);
    }
    return new Chat({ client: this, raw });
  }

  /**
   * Gets square by mid.
   * @param squareMid Square mid
   * @returns Square
   */
  async getSquare(squareMid: string): Promise<Square> {
    const raw = await this.base.square.getSquare({ squareMid });
    return new Square({ client: this, raw: raw.square });
  }

  /**
   * Gets square by mid.
   * @param squareChatMid Square chat mid
   * @returns SquareChat
   */
  async getSquareChat(squareChatMid: string): Promise<SquareChat> {
    const raw = await this.base.square.getSquareChat({ squareChatMid });
    return new SquareChat({ client: this, raw: raw.squareChat });
  }
}
