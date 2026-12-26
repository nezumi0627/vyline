import { afterAll, beforeAll, expect, test } from "bun:test";

const values = new Map<string, string>();
const originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
let storage: typeof import("./indexedDbStorage.js");

beforeAll(async () => {
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: undefined });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    },
  });
  storage = await import("./indexedDbStorage.js");
});

afterAll(() => {
  if (originalIndexedDb) Object.defineProperty(globalThis, "indexedDB", originalIndexedDb);
  else Reflect.deleteProperty(globalThis, "indexedDB");
  if (originalLocalStorage) Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

test("reads the legacy browser value but does not keep writing to localStorage", async () => {
  values.set("vyline:test", "legacy-value");
  expect(await storage.getPersistedRaw("vyline:test")).toBe("legacy-value");
  await expect(storage.setPersistedRaw("vyline:test", "updated-value")).rejects.toThrow();
  expect(values.get("vyline:test")).toBe("legacy-value");
});

test("reads JSON saved by older versions into the structured persistence shape", async () => {
  values.set("vyline:auth", JSON.stringify({ state: { activeAccountId: "offline" }, version: 0 }));
  expect(await storage.indexedDbStorage.getItem("vyline:auth")).toEqual({
    state: { activeAccountId: "offline" },
    version: 0,
  });
  await storage.indexedDbStorage.setItem("vyline:auth", {
    state: { activeAccountId: "next" },
    version: 0,
  });
  expect(JSON.parse(values.get("vyline:auth")!).state.activeAccountId).toBe("offline");
});

test("removes a legacy localStorage value only after IndexedDB accepts the migration", async () => {
  const records = new Map<string, unknown>();
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: () => {
      const tx: any = {
        objectStore: () => ({
          get: (key: string) => {
            const request: any = {};
            queueMicrotask(() => {
              request.result = records.get(key);
              request.onsuccess?.();
            });
            return request;
          },
          put: (value: unknown, key: string) => {
            records.set(key, value);
            queueMicrotask(() => tx.oncomplete?.());
          },
          delete: (key: string) => {
            records.delete(key);
            queueMicrotask(() => tx.oncomplete?.());
          },
        }),
      };
      return tx;
    },
  };
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open: () => {
        const request: any = {};
        queueMicrotask(() => {
          request.result = db;
          request.onsuccess?.();
        });
        return request;
      },
    },
  });

  values.set("vyline:migrated", "legacy");
  expect(await storage.getPersistedRaw("vyline:migrated")).toBe("legacy");
  expect(records.get("vyline:migrated")).toBe("legacy");
  expect(values.has("vyline:migrated")).toBe(false);
});
