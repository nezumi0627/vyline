import { useEffect, useState } from "react";
import { api } from "../api/client.js";
import { useStore } from "./store.js";
import type { State } from "./store/state.js";

const MID_PATTERN = /^u[0-9a-f]{32}$/i;

export function resolveDiagnosticsMid(profileMid?: string, accountId?: string): string | undefined {
  if (profileMid && MID_PATTERN.test(profileMid)) return profileMid;
  if (accountId && MID_PATTERN.test(accountId)) return accountId;
  return undefined;
}

/**
 * store から値を読む最小の selector 型。既定は useStore。
 * mock.module("./store.js") は同一 bun test プロセス内の他ファイルにも漏れ、
 * store 系テストを useStore.setState is not a function で全滅させるため
 * （mock.restore() でも後続ファイルには戻らない）、フックはモジュール
 * モックではなくこの引数で store を差し替えられるようにする。
 */
export type DiagnosticsStoreSelector = <T>(selector: (state: State) => T) => T;

/**
 * 診断用 MID を解決する。store の self.mid / accountId から直ちに解決できなければ
 * プロフィール取得で補完する。diagnostics / handoff 両セクションで共用。
 */
export function useResolvedDiagnosticsMid(
  select: DiagnosticsStoreSelector = useStore,
): string | undefined {
  const mid = select((s) => s.self.mid);
  const accountId = select((s) => s.accountId);
  const updateSelf = select((s) => s.updateSelf);
  const [resolvedProfile, setResolvedProfile] = useState<{
    accountId: string;
    mid: string;
  } | null>(null);
  useEffect(() => {
    if (resolveDiagnosticsMid(mid ?? undefined, accountId ?? undefined)) {
      return;
    }
    if (!accountId) return;
    setResolvedProfile(null);
    let cancelled = false;
    void api.line
      .getProfile(accountId)
      .then((result) => {
        if (cancelled || !result.ok || !result.profile?.mid) return;
        setResolvedProfile({ accountId, mid: result.profile.mid });
        updateSelf({ mid: result.profile.mid });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [accountId, mid, updateSelf]);
  return resolveDiagnosticsMid(
    mid ?? (resolvedProfile?.accountId === accountId ? resolvedProfile.mid : undefined),
    accountId ?? undefined,
  );
}
