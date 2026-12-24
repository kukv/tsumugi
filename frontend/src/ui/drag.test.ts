import { afterEach, expect, test, vi } from "vitest";
import { drag, noDrag } from "./drag";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

test("窓をつかむ所とつかまない所の定数は、Wails 版と Electrobun 版の両方の変数を持つ", () => {
  expect(drag).toEqual({ "--wails-draggable": "drag", "--electrobun-app-region": "drag" });
  expect(noDrag).toEqual({ "--wails-draggable": "no-drag", "--electrobun-app-region": "no-drag" });
});

test("Electrobun 版のビルドでは、Wails の drag.js が反応しないよう --electrobun-app-region だけを持つ", async () => {
  vi.stubEnv("MODE", "electrobun");
  vi.resetModules();
  const electrobun = await import("./drag");
  expect(electrobun.drag).toEqual({ "--electrobun-app-region": "drag" });
  expect(electrobun.noDrag).toEqual({ "--electrobun-app-region": "no-drag" });
});
