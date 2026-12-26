/**
 * lib/store/e2eeSelfKey.test.ts — #541 自己鍵イベントのフロント適用。
 *
 * backend の Talk Push バッファから fetchOperations で届いた
 * `e2ee:keyMismatch` / `e2ee:keyUnverified` を pollIncoming が store に
 * 反映することと、status 取得・再確認アクションを固定する。
 * ダイアログ自体の表示は components 側のテストで扱う。
 */

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { api } from "@/api/client.js";
import { useStore } from "@/lib/store";

// diagnosticsMid.test.ts は以前 mock.module("./store.js") で useStore を差し替え、
// bun test の同一プロセス内では他ファイルの store import にも漏れていたが、
// selector 引数での差し替えに置き換えられたため本物の store が取れるはず。
// それでも本物が取れない実行では skip し、単独実行で検証する。
const hasRealStore = typeof (useStore as unknown as { getState?: unknown }).getState === "function";

// store はフルスイート実行時に他ファイルとの干渉で初期化が遅れることがある
// (store.test.ts と同じ既知の干渉)。トップレベルで useStore に触ると
// 読み込み時エラーになるため、初期状態は beforeAll で遅延取得する。
let initialState: ReturnType<typeof useStore.getState> | null = null;

beforeAll(() => {
  if (hasRealStore) initialState = useStore.getState();
});
const originalFetchOperations = api.line.fetchOperations;
const originalGetSelfKeyStatus = api.line.getSelfKeyStatus;
const originalRecheckSelfKey = api.line.recheckSelfKey;

afterEach(() => {
  api.line.fetchOperations = originalFetchOperations;
  api.line.getSelfKeyStatus = originalGetSelfKeyStatus;
  api.line.recheckSelfKey = originalRecheckSelfKey;
  if (initialState) useStore.setState(initialState);
});

function setAccount(accountId: string) {
  useStore.setState({
    accountId,
    demoMode: false,
    activeChatId: null,
    e2eeSelfKeyMismatch: null,
    e2eeSelfKeyDialogOpen: false,
    e2eeSelfKeyUnverified: null,
  });
}

describe("pollIncoming — e2ee self key events", () => {
  test.skipIf(!hasRealStore)("keyMismatch で警告状態が立ち、ダイアログが開く", async () => {
    setAccount("acct-mismatch");
    api.line.fetchOperations = (async () => ({
      ok: true,
      cursor: 1,
      seq: 1,
      reset: false,
      events: [
        {
          kind: "e2ee:keyMismatch",
          seq: 1,
          keyId: 7,
          reason: "privKey does not match server-registered pubKey",
        },
      ],
    })) as typeof api.line.fetchOperations;

    await useStore.getState().pollIncoming();

    const state = useStore.getState();
    expect(state.e2eeSelfKeyMismatch).toMatchObject({
      accountId: "acct-mismatch",
      keyId: 7,
      reason: "privKey does not match server-registered pubKey",
    });
    expect(state.e2eeSelfKeyDialogOpen).toBe(true);
  });

  test.skipIf(!hasRealStore)(
    "同じ keyId の mismatch 再送では閉じたダイアログを開き直さない",
    async () => {
      setAccount("acct-mismatch-repeat");
      useStore.setState({
        e2eeSelfKeyMismatch: {
          accountId: "acct-mismatch-repeat",
          keyId: 7,
          reason: "privKey does not match server-registered pubKey",
          detectedAt: 1,
        },
        e2eeSelfKeyDialogOpen: false,
      });
      api.line.fetchOperations = (async () => ({
        ok: true,
        cursor: 1,
        seq: 1,
        reset: false,
        events: [{ kind: "e2ee:keyMismatch", seq: 1, keyId: 7, reason: "mismatch" }],
      })) as typeof api.line.fetchOperations;

      await useStore.getState().pollIncoming();

      expect(useStore.getState().e2eeSelfKeyMismatch?.keyId).toBe(7);
      expect(useStore.getState().e2eeSelfKeyDialogOpen).toBe(false);
    },
  );

  test.skipIf(!hasRealStore)(
    "keyUnverified は控えめな表示だけ立ち、ダイアログは開かない",
    async () => {
      setAccount("acct-unverified");
      api.line.fetchOperations = (async () => ({
        ok: true,
        cursor: 1,
        seq: 1,
        reset: false,
        events: [
          {
            kind: "e2ee:keyUnverified",
            seq: 1,
            keyId: 8,
            reason: "server verification unavailable; deferred to post-login check",
          },
        ],
      })) as typeof api.line.fetchOperations;

      await useStore.getState().pollIncoming();

      const state = useStore.getState();
      expect(state.e2eeSelfKeyUnverified).toMatchObject({
        accountId: "acct-unverified",
        keyId: 8,
      });
      expect(state.e2eeSelfKeyMismatch).toBeNull();
      expect(state.e2eeSelfKeyDialogOpen).toBe(false);
    },
  );
});

describe("syncE2EESelfKeyStatus / recheckE2EESelfKey", () => {
  test.skipIf(!hasRealStore)("status 取得で mismatch が立ち、unverified が立つ", async () => {
    setAccount("acct-sync");
    api.line.getSelfKeyStatus = (async () => ({
      ok: true,
      mismatches: [{ keyId: 7, reason: "privKey does not match server-registered pubKey" }],
      unverified: [{ keyId: 8, reason: "deferred", at: 123 }],
      serverKeyIds: [7, 8],
      matchedKeyIds: [8],
    })) as typeof api.line.getSelfKeyStatus;

    await useStore.getState().syncE2EESelfKeyStatus();

    const state = useStore.getState();
    expect(state.e2eeSelfKeyMismatch?.keyId).toBe(7);
    expect(state.e2eeSelfKeyDialogOpen).toBe(true);
    expect(state.e2eeSelfKeyUnverified?.keyId).toBe(8);
  });

  test.skipIf(!hasRealStore)("status が空なら警告は消える", async () => {
    setAccount("acct-sync-clear");
    useStore.setState({
      e2eeSelfKeyMismatch: {
        accountId: "acct-sync-clear",
        keyId: 7,
        reason: "mismatch",
        detectedAt: 1,
      },
      e2eeSelfKeyDialogOpen: true,
      e2eeSelfKeyUnverified: {
        accountId: "acct-sync-clear",
        keyId: 8,
        reason: "deferred",
        detectedAt: 1,
      },
    });
    api.line.getSelfKeyStatus = (async () => ({
      ok: true,
      mismatches: [],
      unverified: [],
      serverKeyIds: [7],
      matchedKeyIds: [7],
    })) as typeof api.line.getSelfKeyStatus;

    await useStore.getState().syncE2EESelfKeyStatus();

    const state = useStore.getState();
    expect(state.e2eeSelfKeyMismatch).toBeNull();
    expect(state.e2eeSelfKeyDialogOpen).toBe(false);
    expect(state.e2eeSelfKeyUnverified).toBeNull();
  });

  test.skipIf(!hasRealStore)("再確認で mismatch が解消されればダイアログが閉じる", async () => {
    setAccount("acct-recheck");
    useStore.setState({
      e2eeSelfKeyMismatch: {
        accountId: "acct-recheck",
        keyId: 7,
        reason: "mismatch",
        detectedAt: 1,
      },
      e2eeSelfKeyDialogOpen: true,
    });
    api.line.recheckSelfKey = (async () => ({
      ok: true,
      identity: {
        ok: true,
        repaired: false,
        keyId: 11,
        matchedKeyIds: [11],
        serverLatestKeyId: 11,
        reason: "sender=11",
      },
      mismatches: [],
      unverified: [],
      serverKeyIds: [11],
      matchedKeyIds: [11],
    })) as typeof api.line.recheckSelfKey;

    const res = await useStore.getState().recheckE2EESelfKey();

    expect(res.ok).toBe(true);
    expect(res.senderKeyId).toBe(11);
    expect(useStore.getState().e2eeSelfKeyMismatch).toBeNull();
    expect(useStore.getState().e2eeSelfKeyDialogOpen).toBe(false);
  });

  test.skipIf(!hasRealStore)("再確認の失敗は状態を変えず理由を返す", async () => {
    setAccount("acct-recheck-fail");
    useStore.setState({
      e2eeSelfKeyMismatch: {
        accountId: "acct-recheck-fail",
        keyId: 7,
        reason: "mismatch",
        detectedAt: 1,
      },
      e2eeSelfKeyDialogOpen: true,
    });
    api.line.recheckSelfKey = (async () => ({
      ok: false,
      error: "boom",
    })) as typeof api.line.recheckSelfKey;

    const res = await useStore.getState().recheckE2EESelfKey();

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("boom");
    expect(useStore.getState().e2eeSelfKeyMismatch?.keyId).toBe(7);
    expect(useStore.getState().e2eeSelfKeyDialogOpen).toBe(true);
  });
});
