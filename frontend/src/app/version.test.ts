import { expect, test } from "vitest";
import { versionLabel } from "./version";

test("リリースの版は、タグの表記で出す", () => {
  expect(versionLabel("2026.12.27.002")).toBe("v2026.12.27.002");
  expect(versionLabel("2026.12.27.100")).toBe("v2026.12.27.100");
});

test("リポに置いた版は dev と出す", () => {
  expect(versionLabel(__APP_VERSION__)).toBe("dev");
});
