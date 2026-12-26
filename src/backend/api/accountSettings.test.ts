import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { exportHandoff } from "../service/handoffService.js";
import { accountSettingsRouter } from "./accountSettings.js";
import { handoffRouter } from "./handoff.js";

const mid = "u1234567890abcdef1234567890abcdef";
const previous = process.env.VYLINE_DATA_DIR;
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "vyline-settings-"));
  process.env.VYLINE_DATA_DIR = dir;
});
afterAll(async () => {
  if (previous === undefined) delete process.env.VYLINE_DATA_DIR;
  else process.env.VYLINE_DATA_DIR = previous;
  await rm(dir, { recursive: true, force: true });
});

/** 選択肢に無い値・型の違う値と、合う値・知らない項目が混ざった設定 */
const broken = {
  displayName: "Alice",
  theme: { preset: "mint", mode: "sepia", accent: "red" },
  layout: { initialTab: "album", compact: true },
  privacy: { showReadReceipts: false, includeMessageTextInLogs: true },
  debug: "on",
  auth: { tokenRefreshLeadSeconds: "60" },
  setup: { completed: false, step: 2 },
  future: { a: 1 },
};
const repaired = {
  displayName: "Alice",
  theme: { preset: "mint", mode: "system", accent: "red" },
  layout: { initialTab: "home", compact: true },
  privacy: { showReadReceipts: false, includeMessageTextInLogs: false },
  debug: { enabled: true, retentionDays: 14, level: "info", allowAutoShare: false },
  auth: { tokenRefreshLeadSeconds: 604800 },
  future: { a: 1 },
};

/** 画面と同じに、受けた設定を丸ごと送り返す。 */
async function passSetup() {
  const loaded = await accountSettingsRouter.request(`/${mid}`);
  const { settings } = (await loaded.json()) as { settings: object };
  expect(settings).toMatchObject(repaired);
  const saved = await accountSettingsRouter.request(`/${mid}/setup`, {
    method: "PATCH",
    body: JSON.stringify({ step: 3, settings }),
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({
    settings: { ...repaired, setup: { completed: false, step: 3 } },
  });
}

test("形に合わない値が保存されていても、その項目だけを既定値にして初期設定を続けられる", async () => {
  const path = join(dir, "accounts", mid, "settings.json");
  await mkdir(join(dir, "accounts", mid), { recursive: true });
  await Bun.write(path, JSON.stringify(broken));
  await accountSettingsRouter.request(`/${mid}`);
  expect(await Bun.file(path).json()).toEqual(broken); // 読むだけでは書き換えない
  await passSetup();
});

test.each(["overwrite", "merge"])(
  "引き継ぎ (%s) で形に合わない値を取り込んでも続けられる",
  async (mode) => {
    const { manifest } = await exportHandoff(mid);
    const data = Buffer.from(JSON.stringify(broken));
    const sha256 = createHash("sha256").update(data).digest("hex");
    const files = [{ path: "settings.json", sha256, size: data.byteLength }];
    const archive = await new Bun.Archive(
      { "manifest.json": JSON.stringify({ ...manifest, files }), "settings.json": data },
      { format: "zip" },
    ).bytes();
    const imported = await handoffRouter.request(`/${mid}/import`, {
      method: "POST",
      body: JSON.stringify({ archiveBase64: Buffer.from(archive).toString("base64"), mode }),
    });
    expect(imported.status).toBe(200);
    await passSetup();
  },
);
