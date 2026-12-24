import { LINEStruct } from "@vyline-dev/protocol/stack/thrift";

/** protocolType=4 の Thrift RPC 汎用呼び出し（extraFeaturesService.ekbsRpc と同型） */
export async function backupRpc(
  base: unknown,
  method: string,
  args: unknown,
  path: string,
): Promise<unknown> {
  const structFn = (LINEStruct as unknown as Record<string, (p: unknown) => unknown>)[
    `${method}_args`
  ];
  if (!structFn) throw new Error(`unknown rpc: ${method}`);
  const req = base as {
    request: {
      request(a: unknown, n: string, p: number, flag: boolean, path: string): Promise<unknown>;
    };
  };
  return await req.request.request(structFn(args), method, 4, true, path);
}
