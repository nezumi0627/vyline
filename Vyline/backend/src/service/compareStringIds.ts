/**
 * 文字列 ID の昇順比較。数値として読める ID は BigInt で比べ、
 * 読めないものは localeCompare にフォールバックする。
 */
export function compareStringIds(left: string, right: string): number {
  try {
    const a = BigInt(left);
    const b = BigInt(right);
    return a === b ? 0 : a < b ? -1 : 1;
  } catch {
    return left.localeCompare(right);
  }
}
