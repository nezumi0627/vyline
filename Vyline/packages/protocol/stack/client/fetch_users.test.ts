import { assert, assertEquals } from "@vyline-dev/protocol/stack/assert";
import { Client } from "./client.ts";

function buildClient(opts: {
  friendMids: string[];
  v3?: (req: { mids: string[] }) => Promise<unknown> | unknown;
  v2?: (req: { mids: string[] }) => Promise<unknown> | unknown;
}) {
  const base = {
    profile: { mid: "u-self" },
    relation: {
      getUserFriendIds: () => Promise.resolve({ userFriendMids: opts.friendMids }),
      getContactsV3:
        opts.v3 ??
        (() => {
          throw new Error("API method not capable: 'getContactsV3'");
        }),
    },
    talk: {
      getContactsV2:
        opts.v2 ??
        (() => {
          throw new Error("API method not capable: 'getContactsV2'");
        }),
    },
  };
  return new Client(base as never);
}

Deno.test("fetchUsers — empty friend list → empty result", async () => {
  const client = buildClient({ friendMids: [] });
  const users = await client.fetchUsers();
  assertEquals(users.length, 0);
});

Deno.test("fetchUsers — V3 path", async () => {
  const client = buildClient({
    friendMids: ["u-a", "u-b"],
    v3: () =>
      Promise.resolve({
        responses: [
          { targetUserMid: "u-a", displayName: "Alice" },
          { targetUserMid: "u-b", displayName: "Bob" },
        ],
      }),
  });
  const users = await client.fetchUsers();
  assertEquals(users.length, 2);
  assertEquals(users[0].mid, "u-a");
  assertEquals(users[1].mid, "u-b");
});

Deno.test("fetchUsers — V2 fallback when V3 not capable", async () => {
  const client = buildClient({
    friendMids: ["u-x"],
    v3: () => {
      throw new Error("API method not capable: 'getContactsV3'");
    },
    v2: () =>
      Promise.resolve({
        contacts: { "u-x": { displayName: "Xeno", userStatus: 0 } },
      }),
  });
  const users = await client.fetchUsers();
  assertEquals(users.length, 1);
  assertEquals(users[0].mid, "u-x");
});

Deno.test("fetchUsers — non-capability errors are rethrown", async () => {
  const client = buildClient({
    friendMids: ["u-z"],
    v3: () => {
      throw new Error("AUTHENTICATION_FAILED");
    },
  });
  let err: unknown;
  try {
    await client.fetchUsers();
  } catch (e) {
    err = e;
  }
  assert(err instanceof Error);
  assertEquals((err as Error).message, "AUTHENTICATION_FAILED");
});

Deno.test("fetchUsers — poisoned MID in a batch is skipped, not fatal", async () => {
  const client = buildClient({
    friendMids: ["u-a", "u-bad", "u-b"],
    v3: (req) => {
      if (req.mids.includes("u-bad")) {
        return Promise.reject(new Error("Request internal failed, getContactsV3(/RE4): INVALID_LENGTH"));
      }
      return Promise.resolve({
        responses: req.mids.map((mid) => ({ targetUserMid: mid })),
      });
    },
  });
  const users = await client.fetchUsers();
  assertEquals(users.map((u) => u.mid), ["u-a", "u-b"]);
});

Deno.test("fetchJoinedChats — poisoned chat MID in a batch returns a stub, not a drop", async () => {
  const base = {
    profile: { mid: "u-self" },
    talk: {
      getAllChatMids: () =>
        Promise.resolve({ memberChatMids: ["c-a", "c-bad", "c-b"] }),
      getChats: (req: { chatMids: string[] }) => {
        if (req.chatMids.includes("c-bad")) {
          return Promise.reject(new Error("Request internal failed, getChats(/S4): INVALID_LENGTH"));
        }
        return Promise.resolve({
          chats: req.chatMids.map((mid) => ({ chatMid: mid })),
        });
      },
    },
  };
  const client = new Client(base as never);
  const chats = await client.fetchJoinedChats();
  assertEquals(chats.map((c) => (c as unknown as { raw: { chatMid: string } }).raw.chatMid), [
    "c-a",
    "c-bad",
    "c-b",
  ]);
});

Deno.test("fetchJoinedChats — every MID rejected rethrows instead of returning empty", async () => {
  const base = {
    profile: { mid: "u-self" },
    talk: {
      getAllChatMids: () => Promise.resolve({ memberChatMids: ["c-a", "c-b"] }),
      getChats: () => Promise.reject(new Error("Request internal failed, getChats(/S4): INTERNAL_ERROR")),
    },
  };
  const client = new Client(base as never);
  let err: unknown;
  try {
    await client.fetchJoinedChats();
  } catch (e) {
    err = e;
  }
  assert(err instanceof Error);
});
