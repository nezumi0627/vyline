import { describe, expect, test } from "bun:test";
import {
  InflightCache,
  KeyedSet,
  TtlCache,
  clearRegisteredAccountCaches,
  registeredAccountCacheCount,
} from "./cache.js";

describe("TtlCache", () => {
  test("evicts the least recently inserted key when the cache reaches its cap", () => {
    const cache = new TtlCache<number>({ ttlMs: null, maxSize: 2 });
    cache.set("old", 1);
    cache.set("newer", 2);
    cache.set("latest", 3);
    expect(cache.get("old")).toBeUndefined();
    expect(cache.get("newer")).toBe(2);
    expect(cache.get("latest")).toBe(3);
  });

  test("fresh reads expire after TTL while peek still returns stale values", () => {
    const cache = new TtlCache<string>({ ttlMs: 100, maxSize: 8 });
    cache.set("k", "v", { at: 1_000 });
    expect(cache.get("k", 1_050)).toBe("v");
    expect(cache.get("k", 1_100)).toBeUndefined();
    expect(cache.peek("k")).toBe("v");
    expect(cache.freshEntry("k", 1_100)).toBeUndefined();
    expect(cache.has("k", 1_100)).toBe(false);
  });

  test("per-entry TTL overrides the default", () => {
    const cache = new TtlCache<string>({ ttlMs: 100, maxSize: 8 });
    cache.set("short", "v", { at: 1_000, ttlMs: 10 });
    cache.set("long", "v", { at: 1_000, ttlMs: 10_000 });
    expect(cache.get("short", 1_050)).toBeUndefined();
    expect(cache.get("long", 1_050)).toBe("v");
  });

  test("ttlMs null never expires", () => {
    const cache = new TtlCache<number>({ ttlMs: null, maxSize: 8 });
    cache.set("k", 1, { at: 0 });
    expect(cache.get("k", Number.MAX_SAFE_INTEGER)).toBe(1);
  });

  test("clearAccount removes bare-account keys and account-prefixed keys only", () => {
    const cache = new TtlCache<number>({ ttlMs: null, maxSize: 32 });
    cache.set("acc1", 1);
    cache.set("acc1:chatA", 2);
    cache.set("acc1:chatB", 3);
    cache.set("acc2:chatA", 4);
    cache.set("stk:11537", 5);
    cache.clearAccount("acc1");
    expect(cache.get("acc1")).toBeUndefined();
    expect(cache.get("acc1:chatA")).toBeUndefined();
    expect(cache.get("acc1:chatB")).toBeUndefined();
    expect(cache.get("acc2:chatA")).toBe(4);
    expect(cache.get("stk:11537")).toBe(5);
  });

  test("deleteByPrefix removes only keys under the prefix and reports the count", () => {
    const cache = new TtlCache<number>({ ttlMs: null, maxSize: 32 });
    cache.set("acc1:chatA:1", 1);
    cache.set("acc1:chatA:2", 2);
    cache.set("acc1:chatB:1", 3);
    cache.set("acc2:chatA:1", 4);
    expect(cache.deleteByPrefix("acc1:chatA:")).toBe(2);
    expect(cache.get("acc1:chatA:1")).toBeUndefined();
    expect(cache.get("acc1:chatA:2")).toBeUndefined();
    expect(cache.get("acc1:chatB:1")).toBe(3);
    expect(cache.get("acc2:chatA:1")).toBe(4);
    expect(cache.deleteByPrefix("acc1:chatA:")).toBe(0);
  });
});

describe("KeyedSet", () => {
  test("tracks membership and clears per account", () => {
    const set = new KeyedSet();
    set.add("acc1:x");
    set.add("acc2:x");
    expect(set.has("acc1:x")).toBe(true);
    set.clearAccount("acc1");
    expect(set.has("acc1:x")).toBe(false);
    expect(set.has("acc2:x")).toBe(true);
  });
});

describe("InflightCache", () => {
  test("dedups concurrent factories into one promise", async () => {
    const inflight = new InflightCache<number>();
    let calls = 0;
    const factory = async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return 42;
    };
    const [a, b] = await Promise.all([inflight.dedup("k", factory), inflight.dedup("k", factory)]);
    expect(a).toBe(42);
    expect(b).toBe(42);
    expect(calls).toBe(1);
    expect(inflight.size).toBe(0);
  });

  test("failures clean up so the next call retries", async () => {
    const inflight = new InflightCache<number>();
    let calls = 0;
    const failing = async (): Promise<number> => {
      calls++;
      throw new Error("boom");
    };
    await expect(inflight.dedup("k", failing)).rejects.toThrow("boom");
    expect(inflight.size).toBe(0);
    await expect(inflight.dedup("k", failing)).rejects.toThrow("boom");
    expect(calls).toBe(2);
  });
});

describe("registry", () => {
  test("clearRegisteredAccountCaches sweeps every registered cache kind", async () => {
    const ttl = new TtlCache<number>({ ttlMs: null, maxSize: 8 });
    const keyed = new KeyedSet();
    const inflight = new InflightCache<number>();
    ttl.set("accX:k", 1);
    keyed.add("accX:k");
    inflight.dedup("accX:k", () => new Promise<number>(() => {}));

    expect(registeredAccountCacheCount()).toBeGreaterThan(0);
    clearRegisteredAccountCaches("accX");
    expect(ttl.size).toBe(0);
    expect(keyed.size).toBe(0);
    expect(inflight.size).toBe(0);
  });
});
