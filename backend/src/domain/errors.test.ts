import { describe, expect, test } from "bun:test";
import { ConflictError, DomainError, findError, NotFoundError, quote, ValidationError } from "./errors";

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

// Go に無いテスト(Go の errors.As は errors.Join の中も見る。ts-app の「エラー」)。
describe("findError", () => {
  // app の NeedBaseError と同じく、ConflictError の子で値を持つエラー
  class NeedBase extends ConflictError {
    readonly candidates: readonly string[];
    constructor(candidates: readonly string[]) {
      super("選んでください");
      this.candidates = candidates;
    }
  }

  test("束ねたエラーの中のものを見つける", () => {
    const nb = new NeedBase(["develop"]);
    const joined = new AggregateError([new Error("undo failed"), nb], "x");
    const got = findError(joined, NeedBase);
    expect(got).toEqual({ ok: true, value: nb });
    if (got.ok) expect(got.value.candidates).toEqual(["develop"]);
    // 子のクラスは親のクラスでも見つかる(Go の errors.Is(err, ErrConflict))
    expect(findError(joined, ConflictError)).toEqual({ ok: true, value: nb });
    // 束ねたものを cause に包んでいても見つける
    expect(findError(new Error("wrapped", { cause: joined }), NeedBase)).toEqual({ ok: true, value: nb });
  });

  test("cause で包んだものを見つける", () => {
    const v = new ValidationError("ブランチ名が空です");
    const wrapped = new Error("作れません", { cause: new Error("中", { cause: v }) });
    expect(findError(wrapped, ValidationError)).toEqual({ ok: true, value: v });
  });

  test("e そのものが当たれば e を返す", () => {
    const nf = new NotFoundError("task 1");
    expect(findError(nf, NotFoundError)).toEqual({ ok: true, value: nf });
  });

  test("深さ優先で、先に見つかったものを返す", () => {
    const first = new ValidationError("1");
    const second = new ValidationError("2");
    const e = new AggregateError([new Error("a", { cause: first }), second], "x", { cause: new ValidationError("3") });
    expect(findError(e, ValidationError)).toEqual({ ok: true, value: first });
  });

  test("輪になっていても止まる", () => {
    const a = new Error("a");
    const b = new AggregateError([a], "b");
    a.cause = b;
    expect(findError(a, ValidationError)).toEqual({ ok: false });
  });

  test("無ければ ok が false", () => {
    expect(findError(new AggregateError([new Error("a"), new ConflictError("b")], "x"), NotFoundError)).toEqual({
      ok: false,
    });
    // Error でない値はたどらない
    expect(findError("文字列", ValidationError)).toEqual({ ok: false });
    expect(findError(undefined, ValidationError)).toEqual({ ok: false });
    expect(findError(new Error("x", { cause: "文字列" }), ValidationError)).toEqual({ ok: false });
  });
});
