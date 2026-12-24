import { describe, expect, test } from "bun:test";
import {
  mapDesktopMessageRow,
  mergeRestoredDesktopChat,
  parseDesktopMessageChunks,
} from "./desktopHistoryRestore.js";

describe("Desktop history normalization", () => {
  test("maps Desktop message rows without inventing read state", () => {
    const message = mapDesktopMessageRow(
      {
        _chatId: "c-group",
        _id: 123,
        _from: "u-sender",
        _to: null,
        _createdTime: 1_700_000_000_000,
        _text: "fixture only",
        _contentType: 0,
        _contentMetadata: '{"MENTION":"fixture"}',
      },
      "u-self",
      "2026-11-03T00:00:00.000Z",
    );

    expect(message).toMatchObject({
      id: "123",
      chatMid: "c-group",
      from: "u-sender",
      to: "c-group",
      contentType: "NONE",
      isMyMessage: false,
      contentMetadata: { MENTION: "fixture" },
    });
    expect(message).not.toHaveProperty("seen");
    expect(message).not.toHaveProperty("readCount");
    expect(message).not.toHaveProperty("readBy");
  });

  test("rejects malformed rows instead of storing under an unknown chat", () => {
    expect(
      mapDesktopMessageRow(
        {
          _chatId: "",
          _id: null,
          _from: "u-sender",
          _to: null,
          _createdTime: -1,
          _text: "ignored",
          _contentType: 0,
          _contentMetadata: null,
        },
        "u-self",
        "2026-11-03T00:00:00.000Z",
      ),
    ).toBeNull();
  });

  test("parses bounded Desktop message chunks from Buffer JSON and base64", () => {
    const serializedBuffer = Buffer.from(JSON.stringify([Buffer.from([1, 2, 3])]), "utf8");
    expect(parseDesktopMessageChunks(serializedBuffer).map((chunk) => [...chunk])).toEqual([
      [1, 2, 3],
    ]);
    expect(parseDesktopMessageChunks(JSON.stringify(["AQID"])).map((chunk) => [...chunk])).toEqual([
      [1, 2, 3],
    ]);
    expect(parseDesktopMessageChunks("x".repeat(2_000_001))).toEqual([]);
    expect(parseDesktopMessageChunks([Buffer.alloc(1_100_000), Buffer.alloc(1_000_001)])).toEqual(
      [],
    );
  });

  test("marks encrypted rows without readable text as unavailable", () => {
    expect(
      mapDesktopMessageRow(
        {
          _chatId: "c-group",
          _id: "123",
          _from: "u-sender",
          _to: null,
          _createdTime: 1_700_000_000_000,
          _text: null,
          _contentType: 0,
          _contentMetadata: null,
          _chunks: JSON.stringify([[1, 2, 3]]),
        },
        "u-self",
        "2026-11-03T00:00:00.000Z",
      ),
    ).toMatchObject({ text: null, contentType: "E2EE_UNAVAILABLE" });
  });

  test("keeps current chat identity and unread state while marking restored history", () => {
    const chat = mergeRestoredDesktopChat(
      {
        mid: "u-peer",
        name: "Current name",
        kind: "direct",
        hasMessages: true,
        lastMessageTime: 2_000,
        lastMessageId: "20",
        thumbnailUrl: "current-avatar",
        unreadCount: 3,
      },
      { mid: "u-peer", name: "Old name", kind: "direct" },
      { id: "10", createdTime: 1_000, text: "old preview", contentType: "NONE" },
      "2026-11-03T00:00:00.000Z",
    );

    expect(chat).toMatchObject({
      name: "Current name",
      thumbnailUrl: "current-avatar",
      unreadCount: 3,
      lastMessageTime: 2_000,
      lastMessageId: "20",
      restoredHistory: true,
    });
  });

  test("repairs a placeholder preview when the latest restored message is decrypted", () => {
    expect(
      mergeRestoredDesktopChat(
        {
          mid: "c-group",
          name: "Current group",
          kind: "group",
          hasMessages: true,
          lastMessageTime: 2_000,
          lastMessageId: "20",
          lastMessagePreview: "[E2EE_UNAVAILABLE]",
          unreadCount: 3,
        },
        { mid: "c-group", name: "Old name", kind: "group" },
        { id: "20", createdTime: 2_000, text: "decrypted text", contentType: "TEXT" },
        "2026-11-03T00:00:00.000Z",
      ),
    ).toMatchObject({
      lastMessageId: "20",
      lastMessagePreview: "decrypted text",
      unreadCount: 3,
    });
  });
});
