import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  forbidOnly: !!process.env.CI,
  // 本物の git と claude の起動を待つので、既定(30 秒と 5 秒)より長くする
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  use: { trace: "retain-on-failure" },
  projects: [
    // 画面とバックエンドを、macOS の WKWebView に近い WebKit で通す
    { name: "webkit", testDir: "webkit", use: { ...devices["Desktop Safari"] } },
    // 配るのと同じビルドのアプリを、Windows でそのまま動かす。
    // trace は、つないだアプリが終わるのとぶつかって落ちるので取らない(原因はアプリの出力で追う)
    { name: "windows-app", testDir: "windows-app", use: { trace: "off" } },
  ],
});
