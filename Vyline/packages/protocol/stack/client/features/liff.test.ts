import { assertEquals } from "@vyline-dev/protocol/stack/assert";
import {
  flex,
  image,
  prepareSendMessage,
  sticker,
  text,
  withAttribution,
  withSender,
} from "./liff.ts";

Deno.test("liff.text — plain", () => {
  assertEquals(text("hi"), { type: "text", text: "hi" });
});

Deno.test("liff.text — with sentBy", () => {
  const m = text("hi", {
    label: "Bot",
    iconUrl: "https://example.test/icon.png",
    linkUrl: "https://example.test",
  });
  assertEquals(m, {
    type: "text",
    text: "hi",
    sentBy: {
      label: "Bot",
      iconUrl: "https://example.test/icon.png",
      linkUrl: "https://example.test",
    },
  });
});

Deno.test("liff.withSender — adds LIFF sender metadata without changing the source", () => {
  const source = text("Hello!");
  const message = withSender(source, {
    name: "Cony",
    iconUrl: "https://example.test/icon.png",
  });

  assertEquals(source, { type: "text", text: "Hello!" });
  assertEquals(message, {
    type: "text",
    text: "Hello!",
    sender: {
      name: "Cony",
      iconUrl: "https://example.test/icon.png",
    },
  });
});

Deno.test("liff.withAttribution — keeps the public sender input shape", () => {
  const source = text("Hello!");
  const message = withAttribution(source, {
    name: "Cony",
    iconUrl: "https://example.test/icon.png",
    linkUrl: "https://example.test/profile",
  });

  assertEquals(source, { type: "text", text: "Hello!" });
  assertEquals(message, {
    type: "text",
    text: "Hello!",
    sender: {
      name: "Cony",
      iconUrl: "https://example.test/icon.png",
      linkUrl: "https://example.test/profile",
    },
  });
});

Deno.test("liff.withAttribution — supports name-only sender metadata", () => {
  assertEquals(withAttribution(text("Hello!"), { name: "Cony" }), {
    type: "text",
    text: "Hello!",
    sender: { name: "Cony" },
  });
});

Deno.test("liff.sendLiff JSON shape — normalizes sender into LINE sentBy", () => {
  assertEquals(
    prepareSendMessage({
      type: "text",
      text: "Hello!",
      sender: {
        name: "Cony",
        iconUrl: "https://example.test/icon.png",
        linkUrl: "https://example.test/profile",
      },
    }),
    {
      type: "text",
      text: "Hello!",
      sentBy: {
        label: "Cony",
        iconUrl: "https://example.test/icon.png",
        linkUrl: "https://example.test/profile",
      },
    },
  );
});
Deno.test("liff.sticker", () => {
  assertEquals(sticker("11537", "52002734"), {
    type: "sticker",
    packageId: "11537",
    stickerId: "52002734",
  });
});

Deno.test("liff.image — preview defaults to original", () => {
  const m = image("https://example.test/a.jpg");
  assertEquals(m, {
    type: "image",
    originalContentUrl: "https://example.test/a.jpg",
    previewImageUrl: "https://example.test/a.jpg",
  });
});

Deno.test("liff.image — explicit preview", () => {
  const m = image("https://example.test/orig.jpg", "https://example.test/thumb.jpg");
  assertEquals(m.previewImageUrl, "https://example.test/thumb.jpg");
});

Deno.test("liff.flex — passes contents through", () => {
  const contents = { type: "bubble", body: { type: "box", layout: "vertical" } };
  const m = flex("alt", contents);
  assertEquals(m.type, "flex");
  assertEquals(m.altText, "alt");
  assertEquals(m.contents, contents);
});
