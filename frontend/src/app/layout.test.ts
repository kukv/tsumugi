import { expect, test } from "vitest";
import { fitLayout } from "./layout";

const both = { list: true, panel: true };

test.each<[number, typeof both, typeof both]>([
  [1154, both, both],
  [1153, both, { list: true, panel: false }],
  [858, both, { list: true, panel: false }],
  // 右のパネル、一覧の順にたたむので、一覧をたたむ幅ではパネルも出さない
  [857, both, { list: false, panel: false }],
  [2000, { list: false, panel: false }, { list: false, panel: false }],
  // 一覧を閉じていれば、その分だけ狭くてもパネルが入る
  [848, { list: false, panel: true }, { list: false, panel: true }],
  [847, { list: false, panel: true }, { list: false, panel: false }],
])("幅 %i で %o を望むと %o", (width, want, fitted) => {
  expect(fitLayout(width, want)).toEqual(fitted);
});
