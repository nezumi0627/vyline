import { Hono } from "hono";
import type { AccountSettings } from "@vyline/types";
import { jsonBody } from "./jsonBody.js";
import {
  loadAccountSettings,
  saveAccountSettings,
  SETUP_TOTAL_STEPS,
  updateSetup,
} from "../service/accountSettingsService.js";

const MID = /^u[0-9a-f]{32}$/i;

export const accountSettingsRouter = new Hono()
  .get("/:mid", async (c) => {
    const mid = c.req.param("mid");
    if (!MID.test(mid)) return c.json({ ok: false, error: "invalid account MID" }, 422);
    return c.json({ ok: true, settings: await loadAccountSettings(mid) });
  })
  .put("/:mid", jsonBody<Partial<AccountSettings>>(), async (c) => {
    const mid = c.req.param("mid");
    if (!MID.test(mid)) return c.json({ ok: false, error: "invalid account MID" }, 422);
    const body = await c.req.json<Record<string, unknown>>();
    if (body.privacy && typeof body.privacy === "object")
      (body.privacy as Record<string, unknown>).includeMessageTextInLogs = false;
    return c.json({ ok: true, settings: await saveAccountSettings(mid, body) });
  })
  .patch(
    "/:mid/setup",
    jsonBody<{ step: number; settings: Partial<AccountSettings> }>(),
    async (c) => {
      const mid = c.req.param("mid");
      if (!MID.test(mid)) return c.json({ ok: false, error: "invalid account MID" }, 422);
      const body = await c.req.json<{ step?: number; settings?: Record<string, unknown> }>();
      if (
        !Number.isInteger(body.step) ||
        body.step == null ||
        body.step < 0 ||
        body.step > SETUP_TOTAL_STEPS
      )
        return c.json({ ok: false, error: "invalid setup step" }, 422);
      return c.json({ ok: true, settings: await updateSetup(mid, body.step, body.settings ?? {}) });
    },
  );
