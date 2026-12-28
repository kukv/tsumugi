import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  forbidOnly: !!process.env.CI,
  // 本物の git と子の起動を待つので、既定(30 秒と 5 秒)より長くする
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  use: { trace: "retain-on-failure" },
  // macOS の WKWebView に近い WebKit だけで流す
  projects: [{ name: "webkit", use: { ...devices["Desktop Safari"] } }],
});
