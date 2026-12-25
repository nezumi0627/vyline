/**
 * lineService/e2eeSelfKey.test.ts — #541 自己鍵イベントの status 再照合。
 *
 * イベントはログイン時の keychain 取り込みで発火するため backend リスナー
 * では拾えない場合がある。getSelfKeyStatusForAccount は保存鍵とサーバ登録
 * 鍵を再照合し、記録されたイベントと突き合わせて現在の状態を返す。
 * 暗号そのものの検証は protocol 側 (#541) の責務。ここでは照合結果の
 * 突き合わせロジックを、テストベクタの対応表で verify を代行して検証する。
 */

import { describe, expect, test } from "bun:test";
import { getSelfKeyStatusForAccount, recheckSelfKeyForAccount } from "./e2ee.js";
import { clearE2EEKeyEvents, recordE2EEKeyEvent } from "../../line/e2eeKeyEvents.js";

const MY_MID = "u-self00000000000000000000000000000";

// e2ee.test.ts と同じテストベクタ (秘密情報ではない)。
const KEY7 = {
  keyId: 7,
  privKey: "35RFIMrxl4hABha0D+invyX2OYhy231w50nuPe9zLZI=",
  pubKey: "k68xwWimMqMvClOAkk6nbxISWtojGIpzyT71BLZvmzE=",
};
const KEY8 = {
  keyId: 8,
  privKey: "u35CKg5N/46aojCd3scfwwJs6Xcte79YzIqrEwnF9CM=",
  pubKey: "bfSDhyWzaq+AvkCpySj23FCbLKl/4CljdJr4BB68K3E=",
};
const KEY11 = {
  keyId: 11,
  privKey: "HlJm1Q+trl6HEx7RY82jofDeHxftEZN+mscuS/hkF5Y=",
  pubKey: "ZnyCsxqMxoqgCcADRo40EKERq8rSvM6c2rPez+y4amg=",
};

/** 対応表による verify 代行。priv に対応する pub と等しいときだけ true。 */
const privToPub = new Map([KEY7, KEY8, KEY11].map((k) => [k.privKey, k.pubKey]));

function makeClient(opts: {
  serverKeys: Array<{ keyId: number; keyData: string }>;
  stored: Record<number, { privKey: string; pubKey: string }>;
  failServerKeys?: boolean;
}) {
  const store = new Map<string, string>();
  for (const [keyId, key] of Object.entries(opts.stored)) {
    store.set(`e2eeKeys:${keyId}`, JSON.stringify({ ...key, e2eeVersion: 1 }));
  }
  const client = {
    base: {
      profile: { mid: MY_MID },
      log: () => undefined,
      storage: {
        get: (k: string) => Promise.resolve(store.get(k) ?? null),
        set: (k: string, v: string) => {
          store.set(k, v);
          return Promise.resolve();
        },
        delete: (k: string) => {
          store.delete(k);
          return Promise.resolve();
        },
      },
      talk: {
        getE2EEPublicKeys: async () => {
          if (opts.failServerKeys) throw new Error("no auth yet");
          // 実 RPC と同じく keyData はバイナリ (Buffer) で返す。
          return opts.serverKeys.map((k) => ({
            keyId: k.keyId,
            keyData: Buffer.from(k.keyData, "base64"),
          }));
        },
        getProfile: async () => ({ mid: MY_MID }),
      },
      e2ee: {
        verifyE2EEKeyPair: (priv: Buffer, pub: Buffer) =>
          privToPub.get(priv.toString("base64")) === pub.toString("base64"),
      },
    },
  };
  return client as never;
}

describe("getSelfKeyStatusForAccount", () => {
  test("保存鍵がサーバと一致すれば mismatch なし・matched に入る", async () => {
    const client = makeClient({
      serverKeys: [{ keyId: 7, keyData: KEY7.pubKey }],
      stored: { 7: KEY7 },
    });
    const status = await getSelfKeyStatusForAccount(client, "self-key-match");
    expect(status.mismatches).toEqual([]);
    expect(status.unverified).toEqual([]);
    expect(status.serverKeyIds).toEqual([7]);
    expect(status.matchedKeyIds).toEqual([7]);
  });

  test("保存鍵の秘密鍵がサーバ公開鍵と違えば mismatch になる", async () => {
    const client = makeClient({
      serverKeys: [{ keyId: 7, keyData: KEY7.pubKey }],
      // keyId 7 の枠に別鍵の秘密鍵が入っている（すり替え・取り違え）
      stored: { 7: { privKey: KEY8.privKey, pubKey: KEY8.pubKey } },
    });
    const status = await getSelfKeyStatusForAccount(client, "self-key-mismatch");
    expect(status.mismatches).toEqual([
      { keyId: 7, reason: "privKey does not match server-registered pubKey" },
    ]);
    expect(status.matchedKeyIds).toEqual([]);
  });

  test("サーバに無い keyId の保存鍵だけでは mismatch にならない（旧鍵は正常）", async () => {
    const client = makeClient({
      serverKeys: [{ keyId: 11, keyData: KEY11.pubKey }],
      stored: { 7: KEY7, 11: KEY11 },
    });
    const status = await getSelfKeyStatusForAccount(client, "self-key-old-key");
    expect(status.mismatches).toEqual([]);
    expect(status.matchedKeyIds).toEqual([11]);
  });

  test("照合 RPC 失敗時は記録されたイベントだけを返す（serverKeyIds は null）", async () => {
    const accountId = "self-key-rpc-fail";
    recordE2EEKeyEvent(accountId, "e2ee:keyUnverified", {
      keyId: 8,
      reason: "server verification unavailable; deferred to post-login check",
    });
    const client = makeClient({ serverKeys: [], stored: {}, failServerKeys: true });
    const status = await getSelfKeyStatusForAccount(client, accountId);
    expect(status.serverKeyIds).toBeNull();
    expect(status.mismatches).toEqual([]);
    expect(status.unverified).toHaveLength(1);
    expect(status.unverified[0]?.keyId).toBe(8);
    clearE2EEKeyEvents(accountId);
  });

  test("記録された unverified は再照合で一致が確認できれば落とす", async () => {
    const accountId = "self-key-unverified-cleared";
    recordE2EEKeyEvent(accountId, "e2ee:keyUnverified", {
      keyId: 7,
      reason: "server verification unavailable; deferred to post-login check",
    });
    const client = makeClient({
      serverKeys: [{ keyId: 7, keyData: KEY7.pubKey }],
      stored: { 7: KEY7 },
    });
    const status = await getSelfKeyStatusForAccount(client, accountId);
    expect(status.unverified).toEqual([]);
    expect(status.matchedKeyIds).toEqual([7]);
    clearE2EEKeyEvents(accountId);
  });

  test("記録された mismatch は再照合で一致が確認できれば落とす", async () => {
    const accountId = "self-key-mismatch-cleared";
    recordE2EEKeyEvent(accountId, "e2ee:keyMismatch", {
      keyId: 7,
      reason: "privKey does not match server-registered pubKey",
    });
    const client = makeClient({
      serverKeys: [{ keyId: 7, keyData: KEY7.pubKey }],
      stored: { 7: KEY7 },
    });
    const status = await getSelfKeyStatusForAccount(client, accountId);
    expect(status.mismatches).toEqual([]);
    expect(status.matchedKeyIds).toEqual([7]);
    clearE2EEKeyEvents(accountId);
  });

  test("記録された mismatch はサーバがその keyId を登録している限り維持する", async () => {
    const accountId = "self-key-mismatch-kept";
    recordE2EEKeyEvent(accountId, "e2ee:keyMismatch", {
      keyId: 7,
      reason: "privKey does not match server-registered pubKey",
    });
    // 保存鍵が削除され再照合が判定不能でも、サーバ登録が残っていれば記録を維持する
    const client = makeClient({
      serverKeys: [{ keyId: 7, keyData: KEY7.pubKey }],
      stored: {},
    });
    const status = await getSelfKeyStatusForAccount(client, accountId);
    expect(status.mismatches).toEqual([
      { keyId: 7, reason: "privKey does not match server-registered pubKey" },
    ]);
    clearE2EEKeyEvents(accountId);
  });
});

describe("recheckSelfKeyForAccount", () => {
  test("再確認で送信鍵が選ばれ、status が返る（新規登録はしない）", async () => {
    const client = makeClient({
      serverKeys: [
        { keyId: 7, keyData: KEY7.pubKey },
        { keyId: 11, keyData: KEY11.pubKey },
      ],
      stored: { 7: KEY7, 11: KEY11 },
    });
    const { identity, status } = await recheckSelfKeyForAccount(client, "self-key-recheck");
    expect(identity.ok).toBe(true);
    expect(identity.keyId).toBe(11);
    expect(identity.matchedKeyIds).toEqual([7, 11]);
    expect(status.mismatches).toEqual([]);
    expect(status.matchedKeyIds).toEqual([7, 11]);
  });

  test("一致する鍵が無ければ ok=false で、新規登録はしない", async () => {
    const client = makeClient({
      serverKeys: [{ keyId: 7, keyData: KEY7.pubKey }],
      stored: { 7: { privKey: KEY8.privKey, pubKey: KEY8.pubKey } },
    });
    const { identity, status } = await recheckSelfKeyForAccount(client, "self-key-recheck-nomatch");
    expect(identity.ok).toBe(false);
    expect(identity.keyId).toBeNull();
    expect(status.mismatches).toHaveLength(1);
    expect(status.mismatches[0]?.keyId).toBe(7);
  });
});
