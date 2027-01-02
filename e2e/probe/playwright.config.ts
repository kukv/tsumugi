// 一時の試し。マージ前に消す
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  outputDir: "../test-results",
  globalSetup: "../fakes/warm-up.ts",
  workers: 1,
  timeout: 600_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  use: { trace: "off" },
});
