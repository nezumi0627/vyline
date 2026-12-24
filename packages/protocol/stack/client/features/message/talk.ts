import type { ContentType, Location, Message, MessageReactionType } from "@vyline-dev/protocol/line-types";
import type { Client } from "../../client.ts";

import type {
  ContactMeta,
  EmojiMeta,
  FlexMeta,
  MentionMeta,
  StickerMetadata,
} from "./internal-types.ts";
import type { DecorationsData, MentionTarget, Mid } from "./types.ts";
import { getTextDecorations, sticonUrl, stickerUrl } from "./messageHelpers.ts";
import { InternalError } from "../../../base/core/mod.js";

export interface TalkMessageInit {
  client: Client;
  raw: Message;
}

const hasContents = ["IMAGE", "VIDEO", "AUDIO", "FILE"];

export class TalkMessage {
  #client: Client;
  raw: Message;

  readonly isSquare = false;
  readonly isTalk = true;

  constructor(init: TalkMessageInit) {
    this.#client = init.client;
    this.raw = init.raw;
  }

  /**
   * Replies to the message.
   */
  async reply(
    input:
      | string
      | {
          e2ee?: boolean;
          text?: string;
          contentType?: ContentType;
          contentMetadata?: Record<string, string>;
        },
  ): Promise<void> {
    if (typeof input === "string") {
      return this.reply({
        text: input,
      });
    }

    let to: string;
    if (this.to.type === "GROUP" || this.to.type === "ROOM") {
      to = this.to.id; // this.to means it is group.
    } else {
      // Personal chats
      to = this.isMyMessage ? this.to.id : this.from.id;
    }
    await this.#client.base.talk.sendMessage({
      relatedMessageId: this.raw.id,
      text: input.text,
      to,
      e2ee: input.e2ee || Boolean(this.raw.chunks),
      contentType: input.contentType,
      contentMetadata: input.contentMetadata,
    });
  }

  /**
   * Sends to message.
   */
  async send(
    input:
      | string
      | {
          e2ee?: boolean;
          text?: string;
          contentType?: ContentType;
          contentMetadata?: Record<string, string>;
          relatedMessageId?: string;
          location?: Location;
        },
  ): Promise<void> {
    if (typeof input === "string") {
      return this.send({
        text: input,
      });
    }

    let to: string;
    if (this.to.type === "GROUP" || this.to.type === "ROOM") {
      to = this.to.id; // this.to means it is group.
    } else {
      // Personal chats
      to = this.isMyMessage ? this.to.id : this.from.id;
    }
    await this.#client.base.talk.sendMessage({
      ...input,
      to,
      e2ee: input.e2ee || Boolean(this.raw.chunks),
    });
  }

  /**
   * Reacts to message.
   */
  async react(type: MessageReactionType): Promise<void> {
    await this.#client.base.talk.react({
      id: BigInt(this.raw.id),
      reaction: type,
    });
  }

  /**
   * Read the message.
   */
  async read(): Promise<void> {
    await this.#client.base.talk.sendChatChecked({
      chatMid: this.isMyMessage ? this.to.id : this.from.id,
      lastMessageId: this.raw.id,
      seq: await this.#client.base.getReqseq(),
    });
  }

  /**
   * Pins the message.
   */
  async announce() {
    if (!this.raw.text) {
      throw new TypeError("The message is not text message.");
    }
    if (this.to.type !== "ROOM" && this.to.type !== "GROUP") {
      throw new TypeError("Cannot announce out of group.");
    }
    await this.#client.base.talk.createChatRoomAnnouncement({
      chatRoomMid: this.to.id,
      type: "MESSAGE",
      contents: {
        text: this.raw.text,
        link: `line://nv/chatMsg?chatId=${this.to.id}&messageId=${this.raw.id}`,
      },
    });
  }

  /**
   * Unsends the message.
   */
  async unsend() {
    if (!this.isMyMessage) {
      throw new TypeError("Cannot unsend the message which is not yours.");
    }
    await this.#client.base.talk.unsendMessage({
      messageId: this.raw.id,
    });
  }

  /**
   * Gets sticker URL.
   * @returns Stamp URL
   */
  getStickerURL(): string {
    if (this.raw.contentType !== "STICKER") {
      throw new TypeError("The message is not sticker.");
    }
    const stickerMetadata = this.raw.contentMetadata as unknown as StickerMetadata;
    const stickerId = stickerMetadata.CSSTKID ?? stickerMetadata.STKID;
    if (!stickerId) {
      throw new TypeError("The sticker ID is missing.");
    }
    return stickerUrl(stickerId, stickerMetadata.STKOPT === "A");
  }

  /**
   * Collects emoji URLs in the message.
   * @returns URLs of emoji
   */
  collectEmojiURLs(): string[] {
    if (this.raw.contentType !== "NONE") {
      throw new TypeError("The message is not text message.");
    }
    const emojiUrls: string[] = [];
    const emojiData = this.raw.contentMetadata;
    const replace = emojiData?.REPLACE
      ? (JSON.parse(emojiData?.REPLACE) as EmojiMeta["REPLACE"])
      : undefined;
    const emojiResources = replace?.sticon?.resources ?? [];
    for (const emoji of emojiResources) {
      emojiUrls.push(sticonUrl(emoji.productId, emoji.sticonId));
    }
    return emojiUrls;
  }

  /**
   * Gets mentions in the message.
   */
  getMentions(): MentionTarget[] {
    const content = this.#content;
    if (content.type !== "NONE") {
      throw new TypeError("Message has no text.");
    }
    const mentionees: MentionTarget[] = [];
    const mentionData = content.metadata;
    const mention = mentionData?.MENTION
      ? (JSON.parse(mentionData.MENTION) as MentionMeta["MENTION"])
      : undefined;
    const mentions = mention?.MENTIONEES ?? [];
    for (const mention of mentions) {
      mentionees.push(
        mention.A
          ? {
              all: true,
            }
          : {
              all: false,
              mid: mention.M as string,
            },
      );
    }
    return mentionees;
  }

  /**
   * Gets text decorations (emoji, mention)
   */
  getTextDecorations(): DecorationsData[] {
    const content = this.#content;
    if (content.type !== "NONE") {
      throw new TypeError("Message has no text.");
    }
    return getTextDecorations(this.raw.text, content.metadata);
  }

  /**
   * Gets a shared contact infomation from the message.
   */
  getSharedContact(): ContactMeta {
    if (this.#content.type !== "CONTACT") {
      throw new TypeError("The message does not share contact infomation.");
    }
    const contactData = this.#content.metadata as unknown as ContactMeta;
    return { mid: contactData.mid, displayName: contactData.displayName };
  }

  /**
   * Gets flex from the message.
   */
  getFlex(): {
    flexJson: Record<string, unknown>;
    altText: string;
    ver: string;
    tag: string | undefined;
  } {
    const content = this.#content;
    if (content.type !== "FLEX") {
      throw new TypeError("The message has no flex items.");
    }
    const flexData = content.metadata as unknown as FlexMeta;
    return {
      flexJson: flexData.FLEX_JSON,
      altText: flexData.ALT_TEXT,
      ver: flexData.FLEX_VER,
      tag: flexData.EFFECT_TAG,
    };
  }

  /**
   * Gets reply target.
   * If the message is reply, returns reply target id.
   */
  getReplyTarget(): UnresolvedTalkMessage | null {
    if (
      this.raw.relatedMessageId &&
      (this.raw.messageRelationType === 3 || this.raw.messageRelationType === "REPLY")
    ) {
      return new UnresolvedTalkMessage(this.raw.relatedMessageId, this.#client);
    }
    return null;
  }

  /**
   * @return {Blob} message data
   */
  async getData(preview?: boolean): Promise<Blob> {
    if (!hasContents.includes(this.#content.type as string)) {
      throw new TypeError("message have no contents");
    }
    if (this.raw.contentMetadata.DOWNLOAD_URL) {
      if (preview) {
        const r = await this.#client.base.fetch(this.raw.contentMetadata.PREVIEW_URL);
        return await r.blob();
      } else {
        const r = await this.#client.base.fetch(this.raw.contentMetadata.DOWNLOAD_URL);
        return await r.blob();
      }
    }
    if (this.raw.chunks) {
      const file = await this.#client.base.obs.downloadMediaByE2EE(this.raw);
      if (!file) {
        throw new InternalError("ObsError", "Download failed");
      }
      return file;
    } else {
      return await this.#client.base.obs.downloadMessageData({
        messageId: this.raw.id,
        isPreview: preview,
        isSquare: false,
      });
    }
  }
  get isMyMessage(): boolean {
    return this.#client.base.profile?.mid === this.from.id;
  }

  get to(): Mid {
    const message = this.raw;
    return {
      type: message.toType,
      id: message.to,
    };
  }
  get from(): Mid {
    const message = this.raw;
    return {
      type: "USER",
      id: message.from,
    };
  }
  get #content() {
    return {
      type: this.raw.contentType,
      metadata: this.raw.contentMetadata,
    };
  }
  get text(): string {
    return this.raw.text;
  }
  /*
	static fromSource(
		source: SourceEvent & { type: "talk" },
		client: Client,
	): Promise<TalkMessage> {
		return this.fromRawTalk(source.event.message, client);
	}
	*/
  static async fromRawTalk(raw: Message, client: Client): Promise<TalkMessage> {
    if (raw.contentMetadata.e2eeVersion) {
      raw = await client.base.e2ee.decryptE2EEMessage(raw);
    }
    return new TalkMessage({
      client,
      raw,
    });
  }
}

export class UnresolvedTalkMessage {
  readonly id: string;
  readonly #client: Client;
  constructor(id: string, client: Client) {
    this.id = id;
    this.#client = client;
  }
  then(_resolve: (value: TalkMessage) => void) {
    throw new Error("Method not implemented.");
  }
}
