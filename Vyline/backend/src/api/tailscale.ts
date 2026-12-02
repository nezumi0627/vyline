// Tailscale 管理 API。サイドカーの制御は端末ローカル操作のため、LAN モード
// でもローカル以外からは到達不可 (scopedAccount の対象外)。
import { Hono } from "hono";
import {
  getTailscaleStatus,
  requestTailscaleLogin,
  setTailscaleUp,
} from "../tailscaleSidecar.js";

export const tailscaleApi = new Hono();

tailscaleApi.get("/status", async (c) => c.json(await getTailscaleStatus()));

tailscaleApi.post("/login", async (c) => {
  try {
    return c.json(await requestTailscaleLogin());
  } catch {
    return c.json({ error: "tailscale sidecar is not running" }, 502);
  }
});

tailscaleApi.post("/up", async (c) => {
  try {
    return c.json(await setTailscaleUp(true));
  } catch {
    return c.json({ error: "tailscale sidecar is not running" }, 502);
  }
});

tailscaleApi.post("/down", async (c) => {
  try {
    return c.json(await setTailscaleUp(false));
  } catch {
    return c.json({ error: "tailscale sidecar is not running" }, 502);
  }
});
