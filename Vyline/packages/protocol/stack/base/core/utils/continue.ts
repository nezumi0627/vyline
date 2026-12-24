import type { LooseType } from "@vyline-dev/protocol/loose-types";

export type Continuable = { continuationToken?: string; [k: string]: LooseType };

export async function continueRequest<
  P extends Continuable,
  R extends Continuable,
  H extends (param: P) => Promise<R>,
>(options: { handler: H; arg: P }): Promise<ReturnType<H>> {
  function objectSum<O>(base: O, add: O): O {
    for (const key in add) {
      // __proto__ / constructor / prototype は Object.prototype の汚染につながるため取り込まない
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      if (Object.prototype.hasOwnProperty.call(add, key)) {
        const value = add[key];
        if (typeof value === "object") {
          if (!base[key]) {
            base[key] = value;
          } else {
            if (Array.isArray(value)) {
              (base[key] as LooseType) = [...value, ...(base[key] as LooseType)] as LooseType;
            } else {
              base[key] = objectSum(base[key], value);
            }
          }
        } else {
          base[key] = value;
        }
      }
    }
    return base;
  }
  let responseSum: R | undefined;
  let continuationToken: string | undefined;
  while (true) {
    options.arg.continuationToken = continuationToken;
    const _response = await options.handler(options.arg);
    if (!responseSum) {
      responseSum = _response;
    } else {
      objectSum(responseSum, _response);
    }
    if (!_response.continuationToken) {
      return responseSum as LooseType;
    }
    continuationToken = _response.continuationToken;
  }
}
