import { describe, expect, test } from "bun:test";
import { joinErrors, runAll, undoThenThrow } from "./errors";

// 投げたものを返す。投げなければ落とす。
async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("投げなかった");
}

// Go に無いテスト(Go の errors.Join に当たる補助なので、Go のテスト関数は無い)。
describe("joinErrors", () => {
  test("1 つならそのまま返す", () => {
    const a = new Error("a");
    expect(joinErrors([a])).toBe(a);
  });

  test("2 つ以上なら AggregateError にし、文を改行でつなぐ", () => {
    const a = new Error("a");
    const got = joinErrors([a, "b"]);
    expect(got).toBeInstanceOf(AggregateError);
    expect((got as AggregateError).errors).toEqual([a, "b"]);
    expect((got as AggregateError).message).toBe("a\nb");
  });
});

describe("runAll", () => {
  test("どれも投げなければ何もしない", async () => {
    const log: number[] = [];
    await runAll([async () => log.push(1), async () => log.push(2)]);
    expect(log).toEqual([1, 2]);
  });

  test("途中で投げても残りを動かし、投げたものを束ねる", async () => {
    const log: number[] = [];
    const a = new Error("a");
    const b = new Error("b");
    const got = await caught(
      runAll([
        async () => {
          log.push(1);
          throw a;
        },
        async () => log.push(2),
        async () => {
          log.push(3);
          throw b;
        },
      ]),
    );
    expect(log).toEqual([1, 2, 3]);
    expect((got as AggregateError).errors).toEqual([a, b]);
  });

  test("1 つだけ投げたら、それをそのまま投げる", async () => {
    const a = new Error("a");
    expect(await caught(runAll([async () => {}, async () => Promise.reject(a)]))).toBe(a);
  });
});

describe("undoThenThrow", () => {
  test("片づけが通れば、元のエラーをそのまま投げる", async () => {
    const err = new Error("err");
    let undone = false;
    const got = await caught(
      undoThenThrow(err, async () => {
        undone = true;
      }),
    );
    expect(got).toBe(err);
    expect(undone).toBe(true);
  });

  test("片づけも投げたら、2 つを束ねる", async () => {
    const err = new Error("err");
    const undo = new Error("undo");
    const got = await caught(undoThenThrow(err, async () => Promise.reject(undo)));
    expect((got as AggregateError).errors).toEqual([err, undo]);
    expect((got as AggregateError).message).toBe("err\nundo");
  });
});
