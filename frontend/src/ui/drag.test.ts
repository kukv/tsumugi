import { expect, test } from "vitest";
import { drag, noDrag } from "./drag";

test("窓をつかむ所とつかまない所の定数は、--electrobun-app-region だけを持つ", () => {
  expect(drag).toEqual({ "--electrobun-app-region": "drag" });
  expect(noDrag).toEqual({ "--electrobun-app-region": "no-drag" });
});
