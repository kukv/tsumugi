import { expect, test } from "bun:test";
import { Backoff } from "./backoff";

test("1 秒から倍に延ばして 60 秒で止まり、戻すと 1 秒になる", () => {
  const backoff = new Backoff();
  expect(Array.from({ length: 8 }, () => backoff.next())).toEqual([1, 2, 4, 8, 16, 32, 60, 60].map((s) => s * 1000));
  backoff.reset();
  expect(backoff.next()).toBe(1000);
});
