import { expect, test } from "vitest";
import { drag, noDrag } from "./drag";

test("窓をつかむ所とつかまない所の定数は、Wails 版と Electrobun 版の両方の変数を持つ", () => {
  expect(drag).toEqual({ "--wails-draggable": "drag", "--electrobun-app-region": "drag" });
  expect(noDrag).toEqual({ "--wails-draggable": "no-drag", "--electrobun-app-region": "no-drag" });
});
