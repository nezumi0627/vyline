/**
 * E2EE 自己鍵の状態 (#541) のスライス。
 *
 * `e2ee:keyMismatch` / `e2ee:keyUnverified` は自分の keychain 鍵の照合結果で、
 * 相手 mid が無いためアカウント単位で保持する。mismatch は警告バナー＋
 * ダイアログ、unverified は控えめな表示のみで送信は止めない。
 */

import type { State, StoreGet, StoreSet } from "./state.js";
import { api } from "../../api/client.js";

type SelfKeyStatusPayload = {
  mismatches?: Array<{ keyId: number | string; reason: string }>;
  unverified?: Array<{ keyId: number | string; reason: string; at: number }>;
};

export function createE2EESelfKeySlice(
  set: StoreSet,
  get: StoreGet,
): Pick<
  State,
  | "setE2EESelfKeyMismatch"
  | "setE2EESelfKeyDialogOpen"
  | "setE2EESelfKeyUnverified"
  | "syncE2EESelfKeyStatus"
  | "recheckE2EESelfKey"
> {
  const applyStatus = (accountId: string, payload: SelfKeyStatusPayload): void => {
    if (get().accountId !== accountId) return;
    const current = get();
    const mismatch = payload.mismatches?.[0];
    if (mismatch) {
      const next = {
        accountId,
        keyId: mismatch.keyId,
        reason: mismatch.reason,
        detectedAt: Date.now(),
      };
      const prev = current.e2eeSelfKeyMismatch;
      set({
        e2eeSelfKeyMismatch: next,
        // 新しい keyId の mismatch が来たときだけダイアログを開く。
        // 閉じたあとの再取得で開き直さない。
        e2eeSelfKeyDialogOpen:
          prev?.keyId === mismatch.keyId ? current.e2eeSelfKeyDialogOpen : true,
      });
    } else {
      set({ e2eeSelfKeyMismatch: null, e2eeSelfKeyDialogOpen: false });
    }
    const firstUnverified = payload.unverified?.[0];
    set({
      e2eeSelfKeyUnverified: firstUnverified
        ? {
            accountId,
            keyId: firstUnverified.keyId,
            reason: firstUnverified.reason,
            detectedAt: firstUnverified.at ?? Date.now(),
          }
        : null,
    });
  };

  return {
    setE2EESelfKeyMismatch: (v) => set({ e2eeSelfKeyMismatch: v }),

    setE2EESelfKeyDialogOpen: (open) => set({ e2eeSelfKeyDialogOpen: open }),

    setE2EESelfKeyUnverified: (v) => set({ e2eeSelfKeyUnverified: v }),

    syncE2EESelfKeyStatus: async () => {
      const { accountId, demoMode } = get();
      if (!accountId || demoMode) return;
      try {
        const res = await api.line.getSelfKeyStatus(accountId);
        if (get().accountId !== accountId) return;
        if (!res.ok) return;
        applyStatus(accountId, res);
      } catch {
        /* silent */
      }
    },

    recheckE2EESelfKey: async () => {
      const { accountId, demoMode } = get();
      if (!accountId || demoMode) return { ok: false, reason: "not logged in" };
      try {
        const res = await api.line.recheckSelfKey(accountId);
        if (!res.ok) {
          return { ok: false, reason: res.error ?? "鍵の再確認に失敗しました" };
        }
        if (get().accountId !== accountId) return { ok: false, reason: "account changed" };
        applyStatus(accountId, res);
        return {
          ok: true,
          reason: res.identity?.reason,
          senderKeyId: res.identity?.keyId ?? null,
        };
      } catch {
        return { ok: false, reason: "鍵の再確認に失敗しました" };
      }
    },
  };
}
