import { expect, test } from "bun:test";
import { mainWindowOptions } from "./window";

test("窓は tsumugi の 1280x800 で、画面を views://mainview から読む", () => {
  const o = mainWindowOptions();
  expect(o.title).toBe("tsumugi");
  expect(o.url).toBe("views://mainview/electrobun.html");
  expect(o.frame.width).toBe(1280);
  expect(o.frame.height).toBe(800);
});

test("信号ボタンは、画面の上端のボタンの列に揃える(Go の KeepTrafficLights(20, 28) に近い位置)", () => {
  expect(mainWindowOptions().trafficLightOffset).toEqual({ x: 20, y: 21 });
});
