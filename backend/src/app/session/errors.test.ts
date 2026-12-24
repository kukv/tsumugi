import { describe, expect, test } from "bun:test";
import { joinErrors } from "../internal/errors";
import { isQueued, QueuedError } from "./errors";

// Go に無いテスト(Go の errors.Is は errors.Join の中も見る。ts-app の「エラー」)。
describe("isQueued", () => {
  test("束ねたエラーの中の QueuedError も見分ける", () => {
    const queued = new QueuedError({ cause: new Error("broken pipe") });
    const joined = joinErrors([new Error("undo failed"), queued]);
    expect(joined).toBeInstanceOf(AggregateError);
    expect(isQueued(joined)).toBe(true);
    // 束ねたものを cause に包んでいても見分ける
    expect(isQueued(new Error("wrapped", { cause: joined }))).toBe(true);
  });

  test("束ねたエラーに QueuedError が無ければ false", () => {
    expect(isQueued(joinErrors([new Error("a"), new Error("b")]))).toBe(false);
  });

  test("cause が輪になっていても止まる", () => {
    const a = new Error("a");
    const b = new AggregateError([a], "b");
    a.cause = b;
    expect(isQueued(a)).toBe(false);
  });
});
