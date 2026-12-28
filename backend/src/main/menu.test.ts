import { expect, test } from "bun:test";
import { applicationMenu } from "./menu";

test("Windows では、窓にメニューバーが出ないよう何も出さない", () => {
  expect(applicationMenu(true)).toEqual([]);
});
