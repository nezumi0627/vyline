import { expect, test } from "bun:test";
import type { Client } from "../../client.ts";
import { TMoreCompactProtocol } from "../../../base/thrift/readwrite/tmc.ts";
import { SquareMessage, SquareThreadMessage } from "./square.ts";
import { TalkMessage } from "./talk.ts";

function createClient() {
  const sentTalkMessages: unknown[] = [];
  const announcements: unknown[] = [];
  const unsentMessages: unknown[] = [];
  let squareAuthor = "author";
  const client = {
    base: {
      profile: { mid: "self" },
      talk: {
        sendMessage: async (message: unknown) => sentTalkMessages.push(message),
      },
      square: {
        createSquareChatAnnouncement: async (message: unknown) => announcements.push(message),
        getSquareChat: async () => ({ squareChatMember: { squareMemberMid: squareAuthor } }),
        unsendMessage: async (message: unknown) => unsentMessages.push(message),
      },
    },
  } as unknown as Client;
  return {
    client,
    sentTalkMessages,
    announcements,
    unsentMessages,
    setSquareAuthor: (mid: string) => {
      squareAuthor = mid;
    },
  };
}

test("TalkMessage.send forwards input and sends strings without reply metadata", async () => {
  const { client, sentTalkMessages } = createClient();
  const message = new TalkMessage({
    client,
    raw: { id: "source", to: "group", toType: "GROUP", from: "other" } as never,
  });

  await message.send("plain text");
  expect(sentTalkMessages[0]).toMatchObject({ text: "plain text", to: "group" });
  expect(sentTalkMessages[0]).not.toHaveProperty("relatedMessageId");

  const location = { latitude: 1, longitude: 2 };
  await message.send({
    text: "forwarded",
    contentType: "TEXT" as never,
    contentMetadata: { key: "value" },
    relatedMessageId: "reply-to",
    location: location as never,
  });
  expect(sentTalkMessages[1]).toMatchObject({
    text: "forwarded",
    contentType: "TEXT",
    contentMetadata: { key: "value" },
    relatedMessageId: "reply-to",
    location,
    to: "group",
  });
});

test("TalkMessage.reply forwards contentType", async () => {
  const { client, sentTalkMessages } = createClient();
  const message = new TalkMessage({
    client,
    raw: { id: "source", to: "group", toType: "GROUP", from: "other" } as never,
  });

  await message.reply({ text: "reply", contentType: "TEXT" as never });
  expect(sentTalkMessages[0]).toMatchObject({ relatedMessageId: "source", contentType: "TEXT" });
});

test("Square unsend guards evaluate the async author check", async () => {
  const { client, unsentMessages, setSquareAuthor } = createClient();
  const raw = {
    message: { id: "message", to: "square", toType: "SQUARE", from: "author" },
    squareMessage: { message: { id: "message", text: "text", createdTime: 1 } },
    threadInfo: { chatThreadMid: "thread" },
  } as never;
  setSquareAuthor("someone-else");

  await expect(new SquareMessage({ client, raw }).unsend()).rejects.toThrow("Cannot unsend");
  await expect(new SquareThreadMessage({ client, raw }).unsend()).rejects.toThrow("Cannot unsend");
  expect(unsentMessages).toHaveLength(0);
});

test("SquareThreadMessage.announce calls the Square announcement RPC", async () => {
  const { client, announcements } = createClient();
  const raw = {
    message: { id: "message", to: "square", toType: "SQUARE", from: "author" },
    squareMessage: { message: { id: "message", text: "pin me", createdTime: 1 } },
  } as never;

  await new SquareThreadMessage({ client, raw }).announce();
  expect(announcements[0]).toMatchObject({
    squareChatMid: "square",
    messageId: "message",
    text: "pin me",
  });
});

test("TMoreCompactProtocol rejects missing string-table references", () => {
  const protocol = new TMoreCompactProtocol();
  protocol.data = Buffer.from([0]);

  expect(() => protocol.readDataByType(17)).toThrow(RangeError);
});

test("TalkMessage decorations do not add reversed text for overlapping ranges", () => {
  const { client } = createClient();
  const message = new TalkMessage({
    client,
    raw: {
      id: "message",
      to: "group",
      toType: "GROUP",
      from: "other",
      text: "abcdef",
      contentType: "NONE",
      contentMetadata: {
        MENTION: JSON.stringify({ MENTIONEES: [{ S: "1", E: "4", M: "u123" }] }),
        REPLACE: JSON.stringify({
          sticon: { resources: [{ S: 2, E: 3, productId: "p", sticonId: "s" }] },
        }),
      },
    } as never,
  });

  expect(message.getTextDecorations().map((part) => part.text)).toEqual(["a", "bcd", "c", "ef"]);
});

test("SquareMessage uses the shared text decoration parser", () => {
  const { client } = createClient();
  const message = new SquareMessage({
    client,
    raw: {
      message: {
        id: "message",
        to: "square",
        toType: "SQUARE",
        from: "other",
        text: "abcdef",
        contentType: "NONE",
        contentMetadata: {
          MENTION: JSON.stringify({ MENTIONEES: [{ S: "1", E: "4", M: "u123" }] }),
          REPLACE: JSON.stringify({
            sticon: { resources: [{ S: 2, E: 3, productId: "p", sticonId: "s" }] },
          }),
        },
      },
    } as never,
  });

  expect(message.getTextDecorations().map((part) => part.text)).toEqual(["a", "bcd", "c", "ef"]);
});
