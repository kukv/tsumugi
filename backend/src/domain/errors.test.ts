import { describe, expect, test } from "bun:test";
import { ConflictError, DomainError, NotFoundError, quote, ValidationError } from "./errors";

describe("errors", () => {
  test("message は Go の err.Error() と同じく「種類: 詳細」になる", () => {
    expect(new ValidationError("ブランチ名が空です").message).toBe("入力が正しくありません: ブランチ名が空です");
    expect(new NotFoundError("タスク").message).toBe("見つかりません: タスク");
    expect(new ConflictError("未コミットがあります").message).toBe("いまの状態ではできません: 未コミットがあります");
  });

  test("詳細が無ければ種類だけ(Go の domain.ErrXxx そのもの)", () => {
    expect(new NotFoundError().message).toBe("見つかりません");
  });

  test("種類は instanceof で見分けられ、どれも DomainError の子", () => {
    const e = new ValidationError("x");
    expect(e).toBeInstanceOf(ValidationError);
    expect(e).toBeInstanceOf(DomainError);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(NotFoundError);
    expect(new NotFoundError()).not.toBeInstanceOf(ConflictError);
  });

  test("元のエラーを cause で持つ", () => {
    const cause = new Error("元");
    expect(new ConflictError("x", { cause }).cause).toBe(cause);
  });
});

// 期待値は Go の strconv.Quote(fmt の %q)の結果をそのまま写したもの。
describe("quote", () => {
  const cases: [string, string][] = [
    ["", `""`],
    ["relative", `"relative"`],
    ["a\tb", `"a\\tb"`],
    ["\x7f", `"\\x7f"`],
    ["日本語", `"日本語"`],
    ["🍣-修正", `"🍣-修正"`],
    ['a"b\\c', `"a\\"b\\\\c"`],
    ["\x00\x07\b\f\n\r\v", `"\\x00\\a\\b\\f\\n\\r\\v"`],
    ["\u3000", `"\\u3000"`],
    ["\u00a0", `"\\u00a0"`],
    ["\u200d", `"\\u200d"`],
    ["\ufeff", `"\\ufeff"`],
    ["\u{e0001}", `"\\U000e0001"`],
    ["é", `"é"`],
  ];
  for (const [raw, want] of cases) {
    test(JSON.stringify(raw), () => {
      expect(quote(raw)).toBe(want);
    });
  }
});
