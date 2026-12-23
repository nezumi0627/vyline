/**
 * 相手公開鍵のフィンガープリント (SHA-256 hex) の表示整形。
 * protocol 側の formatKeyFingerprint と同じ規則 (4 文字ずつ空白区切り)。
 * フロントは @vyline-dev/protocol を runtime import しないため、純粋関数としてここに置く。
 */
export function formatKeyFingerprint(fingerprint: string): string {
  const hex = fingerprint.replace(/[^0-9a-f]/gi, "").toLowerCase();
  return hex.replace(/(.{4})(?=.)/g, "$1 ").trim();
}

/** フィンガープリントの短縮表示 (先頭 16 文字 = 4 グループ)。一覧・バナー用。 */
export function shortKeyFingerprint(fingerprint: string): string {
  return formatKeyFingerprint(fingerprint.slice(0, 16));
}
