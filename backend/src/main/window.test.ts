import { expect, test } from "bun:test";
import { mainWindowOptions } from "./window";

test("macOS では、タイトルバーを隠して信号ボタンを残す", () => {
  expect(mainWindowOptions(false).titleBarStyle).toBe("hiddenInset");
});

test("Windows では、閉じるボタンなどが消えないように標準のタイトルバーを出す", () => {
  expect(mainWindowOptions(true).titleBarStyle).toBe("default");
});
