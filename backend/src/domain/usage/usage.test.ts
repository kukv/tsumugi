import { describe, expect, test } from "bun:test";
import { Context } from "./usage";

describe("TestContextIsHigh", () => {
  test("閾値ちょうどは高くない", () => {
    expect(new Context({ percent: 80 }).isHigh()).toBe(false);
  });
  test("閾値を超えると高い", () => {
    expect(new Context({ percent: 81 }).isHigh()).toBe(true);
  });
});
