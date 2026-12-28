import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "scenarios",
  globalSetup: "./fakes/warm-up.ts",
  forbidOnly: !!process.env.CI,
  // アプリも画面も 1 つなので、1 本ずつ流す
  workers: 1,
  // アプリの起動、本物の git と claude の起動を待つので、既定(30 秒と 5 秒)より長くする
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  // trace は、つないだアプリが終わるのとぶつかって落ちるので取らない。失敗の記録は app/app.ts が残す
  use: { trace: "off" },
});
