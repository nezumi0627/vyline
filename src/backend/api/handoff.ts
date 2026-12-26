import { childLogger } from "../logger.js";
import { exportHandoff, importHandoff, inspectHandoff } from "../service/handoffService.js";
import {
  AccountMid,
  createRoute,
  createRouter,
  errors,
  fail,
  jsonBody,
  okWith,
  oneOf,
  required,
  success,
  type Result,
} from "./openapi.js";

const log = childLogger("bff:handoff");

export const handoffRouter = createRouter()
  .openapi(
    createRoute({
      method: "post",
      path: "/{mid}/export",
      operationId: "exportHandoff",
      summary: "別の端末へ引き継ぐファイルを作る",
      description: "`X-Vyline-Platform` ヘッダーで端末の種類を伝えられる。",
      tags: ["handoff"],
      request: { params: AccountMid },
      responses: { 200: okWith<Result<typeof exportHandoff>>("作ったファイル"), ...errors },
    }),
    async (c) => {
      const { mid } = c.req.valid("param");
      try {
        return success(c, { ...(await exportHandoff(mid, c.req.header("x-vyline-platform"))) });
      } catch (error) {
        log.warn({ err: error, mid }, "handoff export failed");
        return fail(c, 400, "handoff export failed");
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{mid}/inspect",
      operationId: "inspectHandoff",
      summary: "引き継ぎファイルの中身を確かめる",
      tags: ["handoff"],
      request: { params: AccountMid, body: jsonBody({ archiveBase64: required() }) },
      responses: { 200: okWith<Result<typeof inspectHandoff>>("ファイルの内容"), ...errors },
    }),
    async (c) => {
      const { mid } = c.req.valid("param");
      const body = c.req.valid("json");
      try {
        return success(c, { ...(await inspectHandoff(mid, body.archiveBase64)) });
      } catch (error) {
        log.warn({ err: error, mid }, "handoff archive inspection failed");
        return fail(c, 400, "invalid handoff archive");
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{mid}/import",
      operationId: "importHandoff",
      summary: "引き継ぎファイルを取り込む",
      description: "`mode` を省くか `cancel` にすると取り込まない。",
      tags: ["handoff"],
      request: {
        params: AccountMid,
        body: jsonBody({
          archiveBase64: required(),
          mode: oneOf(["overwrite", "merge", "cancel"]),
        }),
      },
      responses: { 200: okWith<Result<typeof importHandoff>>("取り込んだ内容"), ...errors },
    }),
    async (c) => {
      const { mid } = c.req.valid("param");
      const body = c.req.valid("json");
      try {
        return success(c, { ...(await importHandoff(mid, body.archiveBase64, body.mode)) });
      } catch (error) {
        if (error instanceof Error && error.message === "import cancelled") {
          return fail(c, 400, "import cancelled");
        }
        log.warn({ err: error, mid }, "handoff import failed");
        return fail(c, 400, "handoff import failed");
      }
    },
  );
