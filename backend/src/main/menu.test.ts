import { expect, test } from "bun:test";
import { applicationMenu } from "./menu";

test("macOS では、tsumugi と編集のメニューを出す", () => {
  expect(applicationMenu(false)).toEqual([
    {
      label: "tsumugi",
      submenu: [
        { label: "tsumugi を隠す", role: "hide", accelerator: "h" },
        { type: "separator" },
        { label: "tsumugi を終了", role: "quit", accelerator: "q" },
      ],
    },
    {
      label: "編集",
      submenu: [
        { label: "取り消す", role: "undo" },
        { label: "やり直す", role: "redo" },
        { type: "separator" },
        { label: "カット", role: "cut" },
        { label: "コピー", role: "copy" },
        { label: "ペースト", role: "paste" },
        { label: "すべてを選択", role: "selectAll" },
      ],
    },
  ]);
});

test("Windows では、窓にメニューバーが出ないよう何も出さない", () => {
  expect(applicationMenu(true)).toEqual([]);
});
