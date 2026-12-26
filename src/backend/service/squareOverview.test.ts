import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";

const account = "square-overview";
let dataDir: string;
let service: typeof import("./squareService.js");
let stores: typeof import("../storage/squareStore.js");

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "vyline-square-overview-"));
  process.env.VYLINE_DATA_DIR = dataDir;
  process.env.VYLINE_STORAGE_DIR = join(dataDir, "storage");
  stores = await import("../storage/squareStore.js");
  service = await import("./squareService.js");
});

afterAll(async () => {
  stores.closeSquareStore(account);
  await rm(dataDir, { recursive: true, force: true });
});

test("参加中のルームは、取得した直後も保存した一覧も id を持つ", async () => {
  const store = stores.getSquareStore(account);
  store.setEnabled(true);
  const chat = { squareChatMid: "m1", squareMid: "s1", name: "ルーム" };
  const client = {
    base: {
      square: {
        getJoinedSquares: async () => ({ squares: [{ mid: "s1", name: "広場" }] }),
        getJoinedSquareChats: async () => ({ chats: [chat], statuses: { m1: { unread: 1 } } }),
      },
    },
  } as unknown as Parameters<typeof service.loadSquareOverview>[1];

  const room = { id: "m1", name: "ルーム", parentSquareId: "s1" };
  expect((await service.loadSquareOverview(account, client)).rooms).toEqual([room]);
  expect(store.listRooms()).toEqual([expect.objectContaining(room)]);
});
