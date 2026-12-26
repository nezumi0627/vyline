type ClassValue = string | false | 0 | null | undefined | ClassValue[];

/** クラスをつなげる。同じ性質のクラスは後のものが勝つとは限らないので、呼び出し側で 1 つだけ渡す。 */
export function cn(...inputs: ClassValue[]): string {
  return inputs
    .map((input) => (Array.isArray(input) ? cn(...input) : input))
    .filter(Boolean)
    .join(" ");
}
