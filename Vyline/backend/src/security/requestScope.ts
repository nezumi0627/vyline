// LAN ゲートのアカウントスコープ判定。
//
// index.ts のゲートから切り出した純粋関数群。パスとメソッドだけで決まる
// ため、ここに置いて単体テストで振る舞いを固定する。セキュリティ
// ポリシーの正本は security/policies.ts 側 (isPublicPairingRequest 等)。

export function isSubdeviceAuthRequest(path: string, method: string): boolean {
  if (/^\/(?:api\/)?auth\/subdevices(?:\/|$)/.test(path)) return true;
  // #432: ペアリング直後の画面初期化で必要な一覧だけはサブデバイスにも開く。
  // 返す中身は auth ルーター側でそのデバイスのアカウント分に絞る。
  return method === "GET" && /^\/(?:api\/)?auth\/(?:accounts|sessions)$/.test(path);
}

export type AccountScope = { kind: "accountId" | "mid"; value: string };

export function scopedAccount(path: string): AccountScope | null {
  const accountMatch = path.match(/^\/(?:api\/)?(?:line|beta\/agent-i|push)\/([^/]+)(?:\/|$)/);
  const midMatch = path.match(
    /^\/api\/(?:settings\/accounts|handoff|diagnostics)\/([^/]+)(?:\/|$)/,
  );
  const match = accountMatch ?? midMatch;
  if (!match) return null;
  try {
    return {
      kind: accountMatch ? "accountId" : "mid",
      value: decodeURIComponent(match[1]!),
    };
  } catch {
    return { kind: accountMatch ? "accountId" : "mid", value: "" };
  }
}
