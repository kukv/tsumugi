import { describe, expect, it } from "vitest";
import { workspaceColors } from "./workspaceOrder";

describe("workspaceColors", () => {
  it("名前の色を基本にし、重なったら空いている次の色。6 個までは重ならない", () => {
    // どれも文字コードの和を 6 で割った余りが同じ名前
    expect(workspaceColors(["a", "g", "m"])).toEqual([1, 2, 3]);
    expect(new Set(workspaceColors(["a", "g", "m", "s", "y", "ab"])).size).toBe(6);
    // 空いている色が無くなったら、名前の色に戻る
    expect(workspaceColors(["a", "b", "c", "d", "e", "f", "g"])[6]).toBe(1);
  });
});
