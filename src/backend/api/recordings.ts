import type { CallRecording, RecordingPreferences, RecordingTarget } from "@vyline/types";
import type { MiddlewareHandler } from "hono";
import { Readable } from "node:stream";
import { statfs } from "node:fs/promises";
import * as service from "../service/callRecordingService.js";
import {
  getCallRecordingStore,
  RecordingError,
  RECORDING_CHUNK_BYTES,
} from "../storage/callRecordingStore.js";
import { getRecordingSettings } from "../storage/recordingSettings.js";
import { readWebDavRecording, testWebDavConnection } from "../storage/recordingWebDav.js";
import { parseMediaByteRange } from "./mediaByteRange.js";
import {
  Account,
  binary,
  createRoute,
  createRouter,
  errors,
  fail,
  flag,
  jsonBody,
  object,
  ok,
  optional,
  param,
  queryText,
  rawBody,
  success,
  typed,
  z,
} from "./openapi.js";
import { isMalformedJsonError } from "./requestLimits.js";

/** UTC の YYYY-MM-DD（ファイル名用）。引数の日時を変換し、現在時刻は使わない。 */
function formatDateYYYYMMDD(date: Date): string {
  return date.toISOString().slice(0, 10);
}

async function boundedBody(request: Request, limit: number): Promise<Uint8Array> {
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
    await request.body?.cancel();
    throw new RecordingError("送信データが大きすぎます", 413);
  }
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const buffer = new Uint8Array(limit);
  let count = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RecordingError("送信がタイムアウトしました", 409)), 15_000);
  });
  try {
    while (true) {
      const { done, value } = await Promise.race([reader.read(), deadline]);
      if (done) break;
      if (count + value.length > limit) throw new RecordingError("送信データが大きすぎます", 413);
      buffer.set(value, count);
      count += value.length;
    }
    return buffer.subarray(0, count);
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}
/** 検査で本文を読む前に、大きさと時間を制限する。 */
const limitJson: MiddlewareHandler = async (c, next) => {
  c.req.raw = new Request(c.req.raw, {
    body: (await boundedBody(c.req.raw, 16 * 1024)) as Uint8Array<ArrayBuffer>,
  });
  await next();
};

const Recording = Account.extend({ id: param("記録の ID") });
const Target = Account.extend({ targetId: param("保存先の ID") });
const recording = { recording: typed<CallRecording>() };
const preferences = typed<RecordingPreferences>();
const route = <const T extends Omit<Parameters<typeof createRoute>[0], "tags">>(config: T) =>
  createRoute({ tags: ["recordings"], ...config });
let receiving = 0;
let mutating = 0;
function createRecordingRouter() {
  const router = createRouter();
  router.use("*", async (c, next) => {
    const body = ["POST", "PUT", "PATCH"].includes(c.req.method);
    const mutation = body || c.req.method === "DELETE";
    if ((body && receiving >= 4) || (mutation && mutating >= 16)) {
      await c.req.raw.body?.cancel();
      return fail(c, 429, "記録データを処理中です。再試行してください");
    }
    if (body) receiving++;
    if (mutation) mutating++;
    try {
      await service.initializeCallRecordings();
      await next();
    } finally {
      if (body) receiving--;
      if (mutation) mutating--;
    }
  });
  router.onError((error, c) => {
    if (error instanceof RecordingError) return fail(c, error.status, error.message);
    if (isMalformedJsonError(error)) return fail(c, 400, "JSON形式の入力が正しくありません");
    if (error.name === "MediaStorageCapacityError")
      return fail(c, 507, "保存先の空き容量が不足しています。既存データは保持されています");
    return fail(c, 500, "通話記録を処理できませんでした。保存先とサーバーの状態を確認してください");
  });
  router.openapi(
    route({
      method: "get",
      path: "/",
      operationId: "listRecordings",
      summary: "通話の記録の一覧",
      request: { params: Account, query: object({ cursor: queryText("前の応答の `nextCursor`") }) },
      responses: {
        200: ok("新しい順に 50 件", {
          items: z.array(typed<CallRecording>()),
          nextCursor: z.string().nullable(),
        }),
        ...errors,
      },
    }),
    (c) =>
      success(
        c,
        getCallRecordingStore().list(c.req.valid("param").accountId, c.req.valid("query").cursor),
      ),
  );
  router.openapi(
    route({
      method: "get",
      path: "/settings",
      operationId: "getRecordingSettings",
      summary: "記録の設定と保存先",
      request: { params: Account },
      responses: {
        200: ok("設定", {
          preferences,
          targets: z.array(typed<RecordingTarget>()),
          roots: z.array(
            z.object({ path: z.string(), available: z.boolean(), freeBytes: z.number() }),
          ),
          credentialProtection: z.string(),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const { accountId } = c.req.valid("param");
      const settings = getRecordingSettings();
      const roots = await Promise.all(
        settings.roots.map(async (path) => {
          try {
            const info = await statfs(path);
            return { path, available: true, freeBytes: Number(info.bavail) * Number(info.bsize) };
          } catch {
            return { path, available: false, freeBytes: 0 };
          }
        }),
      );
      return success(c, {
        preferences: settings.get(accountId),
        targets: settings.targets(accountId),
        roots,
        credentialProtection:
          process.platform === "win32" ? "Windows DPAPI" : "サーバー内の所有者専用ファイル（0600）",
      });
    },
  );
  router.openapi(
    route({
      method: "get",
      path: "/paths",
      operationId: "suggestRecordingPaths",
      summary: "保存先のフォルダーの候補",
      request: { params: Account, query: object({ prefix: queryText("入力中のパス") }) },
      responses: {
        200: ok("候補", { items: z.array(z.string()), truncated: z.boolean() }),
        ...errors,
      },
    }),
    async (c) =>
      success(c, await getRecordingSettings().suggestPaths(c.req.valid("query").prefix ?? "")),
  );
  router.openapi(
    route({
      method: "put",
      path: "/settings",
      operationId: "saveRecordingSettings",
      summary: "記録の設定を保存",
      middleware: limitJson,
      request: {
        params: Account,
        body: jsonBody({
          automatic: z.boolean(),
          kind: z.enum(["audio", "video"]),
          retentionDays: z.int().openapi({ description: "残す日数 (0〜3650)" }),
          targetId: z.string().nullable(),
          consentAccepted: z.boolean(),
        }),
      },
      responses: { 200: ok("保存後の設定", { preferences }), ...errors },
    }),
    (c) =>
      success(c, {
        preferences: getRecordingSettings().save(
          c.req.valid("param").accountId,
          c.req.valid("json"),
        ),
      }),
  );
  router.openapi(
    route({
      method: "post",
      path: "/targets",
      operationId: "addRecordingTarget",
      summary: "保存先を足す",
      middleware: limitJson,
      request: {
        params: Account,
        body: jsonBody({
          name: z.string(),
          kind: z.enum(["local", "webdav"]),
          path: z.string().openapi({ description: "サーバー内の絶対パスか WebDAV の URL" }),
          username: optional(z.string()),
          password: optional(z.string()),
          allowPrivateNetwork: optional(z.boolean()),
          allowInsecureHttp: optional(z.boolean()),
        }),
      },
      responses: { 201: ok("足した保存先", { target: typed<RecordingTarget>() }), ...errors },
    }),
    async (c) =>
      success(
        c,
        {
          target: await getRecordingSettings().addTarget(
            c.req.valid("param").accountId,
            c.req.valid("json"),
          ),
        },
        201,
      ),
  );
  router.openapi(
    route({
      method: "post",
      path: "/targets/{targetId}/test",
      operationId: "testRecordingTarget",
      summary: "保存先に書き込めるか確かめる",
      request: { params: Target },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const { accountId, targetId } = c.req.valid("param");
      const settings = getRecordingSettings();
      if (settings.target(accountId, targetId).kind === "local")
        await settings.localDirectory(accountId, targetId);
      else await testWebDavConnection(await settings.connection(accountId, targetId));
      return success(c);
    },
  );
  router.openapi(
    route({
      method: "delete",
      path: "/targets/{targetId}",
      operationId: "removeRecordingTarget",
      summary: "保存先を外す",
      request: { params: Target },
      responses: { 200: ok("結果"), ...errors },
    }),
    (c) => {
      const { accountId, targetId } = c.req.valid("param");
      getRecordingSettings().removeTarget(accountId, targetId);
      return success(c);
    },
  );
  router.openapi(
    route({
      method: "post",
      path: "/start",
      operationId: "startRecording",
      summary: "接続中の通話の記録を始める",
      middleware: limitJson,
      request: {
        params: Account,
        body: jsonBody({
          sessionId: z.string(),
          title: z.string(),
          kind: z.enum(["audio", "video"]),
          mimeType: z.string(),
          consentAccepted: z
            .boolean()
            .openapi({ description: "相手の同意を確認済みなら `true`。`false` では始まらない" }),
        }),
      },
      responses: { 201: ok("始めた記録", recording), ...errors },
    }),
    async (c) =>
      success(
        c,
        {
          recording: await service.startCallRecording(
            c.req.valid("param").accountId,
            c.req.valid("json"),
          ),
        },
        201,
      ),
  );
  router.openapi(
    route({
      method: "put",
      path: "/{id}/chunks",
      operationId: "appendRecording",
      summary: "記録の続きを送る",
      request: {
        params: Recording,
        headers: z.object({
          "x-recording-offset": z
            .string("記録の送信位置が正しくありません")
            .regex(/^(0|[1-9]\d{0,15})$/, "記録の送信位置が正しくありません")
            .openapi({ description: "送信済みのバイト数" }),
        }),
        body: rawBody("application/octet-stream"),
      },
      responses: { 200: ok("記録", recording), ...errors },
    }),
    async (c) => {
      const { accountId, id } = c.req.valid("param");
      return success(c, {
        recording: await service.appendCallRecording(
          accountId,
          id,
          Number(c.req.valid("header")["x-recording-offset"]),
          await boundedBody(c.req.raw, RECORDING_CHUNK_BYTES),
        ),
      });
    },
  );
  router.openapi(
    route({
      method: "post",
      path: "/{id}/finish",
      operationId: "finishRecording",
      summary: "記録を終える",
      middleware: limitJson,
      request: {
        params: Recording,
        body: jsonBody({ durationMs: z.number(), interrupted: optional(z.boolean()) }),
      },
      responses: { 200: ok("記録", recording), ...errors },
    }),
    async (c) => {
      const { accountId, id } = c.req.valid("param");
      const { durationMs, interrupted } = c.req.valid("json");
      return success(c, {
        recording: await service.finishCallRecording(accountId, id, durationMs, interrupted),
      });
    },
  );
  router.openapi(
    route({
      method: "post",
      path: "/{id}/retry",
      operationId: "retryRecordingTransfer",
      summary: "保存先への転送をやり直す",
      request: { params: Recording },
      responses: { 202: ok("記録", recording), ...errors },
    }),
    (c) => {
      const { accountId, id } = c.req.valid("param");
      return success(c, { recording: service.requestCallRecordingTransfer(accountId, id) }, 202);
    },
  );
  router.openapi(
    route({
      method: "get",
      path: "/{id}",
      operationId: "getRecording",
      summary: "記録の状態",
      request: { params: Recording },
      responses: { 200: ok("記録", recording), ...errors },
    }),
    (c) => {
      const { accountId, id } = c.req.valid("param");
      return success(c, { recording: getCallRecordingStore().get(accountId, id) });
    },
  );
  router.openapi(
    route({
      method: "delete",
      path: "/{id}",
      operationId: "removeRecording",
      summary: "記録を消す",
      request: { params: Recording },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const { accountId, id } = c.req.valid("param");
      await service.removeCallRecording(accountId, id);
      return success(c);
    },
  );
  router.openapi(
    route({
      method: "get",
      path: "/{id}/file",
      operationId: "getRecordingFile",
      summary: "記録のファイル",
      description: "`Range` と `HEAD` を受ける。",
      request: { params: Recording, query: object({ download: flag("ファイルとして保存させる") }) },
      responses: {
        200: binary("ファイル"),
        206: binary("`Range` で求めた部分"),
        416: { description: "範囲が正しくない" },
        ...errors,
      },
    }),
    async (c) => {
      const { accountId: owner, id } = c.req.valid("param");
      const store = getCallRecordingStore();
      const row = store.get(owner, id);
      const remote = row.transfer === "complete";
      const local = remote ? null : await store.checkedFile(owner, id);
      const size = local?.size ?? row.bytes;
      const range = parseMediaByteRange(c.req.header("range"), size);
      const extension = row.mimeType.includes("mp4") ? "mp4" : "webm";
      const headers: Record<string, string> = {
        "Content-Type": row.mimeType,
        "Cache-Control": "private, no-store",
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": `${c.req.valid("query").download ? "attachment" : "inline"}; filename="vyline-call-${formatDateYYYYMMDD(new Date(row.createdAt))}-${id}.${extension}"`,
      };
      if (typeof range === "string")
        return new Response(null, {
          status: 416,
          headers: { ...headers, "Content-Range": `bytes */${size}` },
        });
      const start = range?.start ?? 0;
      const end = range?.end ?? size - 1;
      const length = end - start + 1;
      headers["Content-Length"] = String(length);
      if (range) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
      if (c.req.method === "HEAD")
        return new Response(null, { status: range ? 206 : 200, headers });
      if (local)
        return new Response(Bun.file(local.path).slice(start, end + 1), {
          status: range ? 206 : 200,
          headers,
        });
      const response = await readWebDavRecording(
        await getRecordingSettings().connection(owner, row.targetId!),
        owner,
        id,
        extension,
        range ? `bytes=${start}-${end}` : undefined,
      );
      if (
        response.statusCode !== (range ? 206 : 200) ||
        (range && response.headers["content-range"] !== headers["Content-Range"]) ||
        (response.headers["content-length"] !== undefined &&
          Number(response.headers["content-length"]) !== length)
      ) {
        response.destroy();
        throw new RecordingError("WebDAVから記録の指定範囲を取得できません", 409);
      }
      let read = 0;
      const bounded = (
        Readable.toWeb(response) as unknown as ReadableStream<Uint8Array>
      ).pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            read += chunk.length;
            if (read > length) throw new Error("recording size mismatch");
            controller.enqueue(chunk);
          },
          flush() {
            if (read !== length) throw new Error("recording ended early");
          },
        }),
      );
      return new Response(bounded, { status: range ? 206 : 200, headers });
    },
  );
  return router;
}
export const recordingRouter = createRecordingRouter();
