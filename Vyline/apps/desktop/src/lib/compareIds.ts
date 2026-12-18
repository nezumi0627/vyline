/**
 * 文字列 ID の比較。数値化できる ID は BigInt で、できないものは localeCompare で比較する。
 * 失敗時のフォールバックも含め、呼び出し元の 4 箇所で同じ意味になるよう一本化したもの。
 */

/** 文字列 ID の昇順比較 */
export function compareStringIds(left: string, right: string): number {
  if (left === right) return 0;
  try {
    const a = BigInt(left);
    const b = BigInt(right);
    return a < b ? -1 : 1;
  } catch {
    return left.localeCompare(right);
  }
}

/** 文字列 ID の降順比較（compareStringIds の符号反転） */
export function compareStringIdsDescending(left: string, right: string): number {
  // -0 を 0 に正規化する（-compareStringIds は等値で -0 を返す）
  return -compareStringIds(left, right) || 0;
}
