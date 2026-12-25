import { describe, expect, test } from "bun:test";
import { joinErrors } from "../internal/errors";
import { isQueued, QueuedError } from "./errors";

// 束ねたエラー(AggregateError)の中も見る(error-handling の「エラーの種類」)。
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
