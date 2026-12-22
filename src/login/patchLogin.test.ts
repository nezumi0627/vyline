import { describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { x25519 } from "@noble/curves/ed25519.js";
import { E2EE } from "@vyline/protocol/stack/base/e2ee";
import { patchDesktopLogin } from "./patchLogin.js";

/**
 * M4: patchLogin の decodeE2EEKeyV1 ラッパーは、keychain エントリを保存する前に
 * サーバ登録公開鍵と照合する。不一致は保存しない。照合不能時は未検証として
 * 保存し、事後検証に委譲する。
 *
 * decryptKeyChain（primitives、実関数）は 32B のゼロ暗号文を復号してゴミを
 * 返すだけにし、thrift 読み取りをスタブして keychain エントリを注入する。
 */

function makePair(keyId: number) {
  const seed = new Uint8Array(32).map((_, i) => (keyId + i * 13 + 1) % 256);
  const pair = x25519.keygen(seed);
  return {
    keyId,
    privBuf: Buffer.from(pair.secretKey),
    pubBuf: Buffer.from(pair.publicKey),
    privKey: Buffer.from(pair.secretKey).toString("base64"),
    pubKey: Buffer.from(pair.publicKey).toString("base64"),
  };
}

function makeBase(talkOverrides: Record<string, unknown> = {}) {
  const store = new Map<string, string>();
  const logs: Array<{ type: string; data: unknown }> = [];
  const emitted: Array<{ event: string; payload: unknown }> = [];
  const base: Record<string, unknown> = {
    profile: { mid: "u-self00000000000000000000000000000" },
    storage: {
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string) => {
        store.set(k, v);
      },
      delete: async (k: string) => {
        store.delete(k);
      },
    },
    talk: {
      getE2EEPublicKeys: async () => [],
      ...talkOverrides,
    },
    getToType: () => 0,
    log: (type: string, data: unknown) => {
      logs.push({ type, data });
    },
    emit: (event: string, payload: unknown) => {
      emitted.push({ event, payload });
    },
    thrift: {
      readThriftStruct: () => {
        throw new Error("thrift stub replaced per test");
      },
    },
    loginProcess: {
      qrCodeLoginV2ForSecure: async () => ({}),
    },
    request: {
      request: async () => {
        throw new Error("request unused in this test");
      },
    },
  };
  const e2ee = new E2EE(base as never);
  base.e2ee = e2ee;
  return { base, e2ee, store, logs, emitted };
}

describe("patchDesktopLogin decodeE2EEKeyV1 — server verification (M4)", () => {
  function setup(serverKeys: unknown[] | Error, pair: ReturnType<typeof makePair>) {
    const { base, e2ee, store, emitted } = makeBase({
      getE2EEPublicKeys: async () => {
        if (serverKeys instanceof Error) throw serverKeys;
        return serverKeys;
      },
    });
    (base.thrift as { readThriftStruct: unknown }).readThriftStruct = () => ({
      1: [{ 2: pair.keyId, 4: pair.pubBuf, 5: pair.privBuf }],
    });
    patchDesktopLogin(base as never);
    return { base, e2ee, store, emitted, pair };
  }

  const keychainData = (pair: ReturnType<typeof makePair>) => ({
    encryptedKeyChain: Buffer.alloc(32).toString("base64"),
    keyId: pair.keyId,
    publicKey: pair.pubKey,
    e2eeVersion: 1,
  });

  test("不一致の keychain エントリは保存しない", async () => {
    const self = makePair(7);
    const other = makePair(99);
    const { base, store, emitted } = setup([{ keyId: 7, keyData: other.pubBuf }], self);
    const res = await (base.e2ee as E2EE).decodeE2EEKeyV1(keychainData(self), Buffer.alloc(32));
    expect(res).toBeUndefined();
    expect(store.get("e2eeKeys:7")).toBeUndefined();
    expect(emitted.some((e) => e.event === "e2ee:keyMismatch")).toBe(true);
  });

  test("一致すれば保存する", async () => {
    const self = makePair(7);
    const { base, store, emitted } = setup([{ keyId: 7, keyData: self.pubBuf }], self);
    const res = await (base.e2ee as E2EE).decodeE2EEKeyV1(keychainData(self), Buffer.alloc(32));
    expect(res?.keyId).toBe(7);
    expect(store.get("e2eeKeys:7")).toContain(self.privKey);
    expect(emitted.some((e) => e.event === "e2ee:keyMismatch")).toBe(false);
  });

  test("照合不能時は保存して keyUnverified を emit する", async () => {
    const self = makePair(7);
    const { base, store, emitted } = setup(new Error("no auth yet"), self);
    const res = await (base.e2ee as E2EE).decodeE2EEKeyV1(keychainData(self), Buffer.alloc(32));
    expect(res?.keyId).toBe(7);
    expect(store.get("e2eeKeys:7")).toContain(self.privKey);
    expect(emitted.some((e) => e.event === "e2ee:keyUnverified")).toBe(true);
  });
});
