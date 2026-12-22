import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  // bun test が拾う *.test.* / *.spec.* と分ける
  testMatch: "*.e2e.ts",
  outputDir: "../test-results",
  forbidOnly: Boolean(process.env.CI),
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    actionTimeout: 10_000,
    // GitHub の runner には Chrome が入っているので、ブラウザーを落とさずに使う
    ...(process.env.CI ? { channel: "chrome" } : {}),
    locale: "ja-JP",
    trace: "retain-on-failure",
  },
});
