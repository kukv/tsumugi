import { expect, test } from "bun:test";
import { mainWindowOptions } from "./window";

test("窓は tsumugi の 1280x800 で、画面を views://mainview から読む", () => {
  const o = mainWindowOptions(false);
  expect(o.title).toBe("tsumugi");
  expect(o.url).toBe("views://mainview/index.html");
  expect(o.frame.width).toBe(1280);
  expect(o.frame.height).toBe(800);
});

test("信号ボタンは、画面の上端のボタンの列に揃える", () => {
  expect(mainWindowOptions(false).trafficLightOffset).toEqual({ x: 11, y: 11 });
});

test("macOS では、タイトルバーを隠して信号ボタンを残す", () => {
  expect(mainWindowOptions(false).titleBarStyle).toBe("hiddenInset");
});

test("Windows では、閉じるボタンなどが消えないように標準のタイトルバーを出す", () => {
  expect(mainWindowOptions(true).titleBarStyle).toBe("default");
});
