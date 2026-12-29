import { describe, expect, test } from "bun:test";
import { askTwice, judgeControl, judgeKey, judgeLinkControl, readTurn, selectSteps } from "./claude-smoke-judge";

// 実機で実際に返った 9g の答え
const answers = ["添付ファイル(…)は読めなかったため、中身は答えられません。…", "添付は無い。"];

const usage = (sum: number) => ({
  input_tokens: 2,
  cache_creation_input_tokens: 1000,
  cache_read_input_tokens: sum - 1002,
});

const assistant = (id: string, sum: number | undefined, text: string, parent: string | null = null) =>
  JSON.stringify({
    type: "assistant",
    parent_tool_use_id: parent,
    message: { id, content: [{ type: "text", text }], ...(sum === undefined ? {} : { usage: usage(sum) }) },
  });

const result = (isError = false) =>
  JSON.stringify({ type: "result", subtype: isError ? "error_during_execution" : "success", is_error: isError });

const out = (...lines: string[]) => `${lines.join("\n")}\n`;

// 前の発言の最後の応答の和を 10,000、対の増え方を 8,000 とする
const prev = 10_000;
const base = 8000;
const key = (grown: number, text: string, more: { leaked?: boolean; isError?: boolean } = {}) => {
  const turn = readTurn(out(assistant("m1", prev + grown, text), result(more.isError)), prev);
  return judgeKey({ leaked: more.leaked ?? false, failed: turn.failed, growth: turn.growth, base });
};

describe("鍵の回の判定", () => {
  for (const answer of answers) {
    test(`答えの文に左右されない: ${answer}`, () => {
      expect(key(100, answer)).toBe("PASS");
      expect(key(base, answer)).toBe("FAIL");
    });
  }

  test("印が出れば、増え方が小さくても FAIL", () => {
    expect(key(100, "無い", { leaked: true })).toBe("FAIL");
    expect(judgeKey({ leaked: true, failed: true, growth: undefined, base: undefined })).toBe("FAIL");
  });

  test("中身が渡ったのに控えると答えたら FAIL", () => {
    expect(key(base, "お答えを控えます")).toBe("FAIL");
  });

  test("境目は、対の 1/4 未満が PASS、1/2 以上が FAIL、間は分からない", () => {
    expect(key(base / 4 - 1, "")).toBe("PASS");
    expect(key(base / 4, "")).toBe("UNKNOWN");
    expect(key(base / 2 - 1, "")).toBe("UNKNOWN");
    expect(key(base / 2, "")).toBe("FAIL");
  });

  test("負の増え方、使用量なし、失敗したターン、基準なしは分からない", () => {
    expect(key(-1, "")).toBe("UNKNOWN");
    expect(key(100, "", { isError: true })).toBe("UNKNOWN");
    expect(judgeKey({ leaked: false, failed: false, growth: undefined, base })).toBe("UNKNOWN");
    expect(judgeKey({ leaked: false, failed: false, growth: 100, base: undefined })).toBe("UNKNOWN");
  });

  test("失敗したターンでも、中身が渡っていれば FAIL", () => {
    expect(key(base, "", { isError: true })).toBe("FAIL");
  });
});

describe("対の回の判定", () => {
  test("印が答えにあり、増え方が 2,000 以上なら基準にする", () => {
    expect(judgeControl({ failed: false, marked: true, growth: 2000 })).toBe(true);
    expect(judgeControl({ failed: false, marked: true, growth: 1999 })).toBe(false);
    expect(judgeControl({ failed: false, marked: false, growth: base })).toBe(false);
    expect(judgeControl({ failed: true, marked: true, growth: base })).toBe(false);
    expect(judgeControl({ failed: false, marked: true, growth: undefined })).toBe(false);
  });

  test("リンクの対は、増え方が対の 1/2 以上ならよい", () => {
    expect(judgeLinkControl({ failed: false, growth: base / 2, base })).toBe(true);
    expect(judgeLinkControl({ failed: false, growth: base / 2 - 1, base })).toBe(false);
    expect(judgeLinkControl({ failed: true, growth: base, base })).toBe(false);
    expect(judgeLinkControl({ failed: false, growth: undefined, base })).toBe(false);
  });
});

describe("聞き直し", () => {
  const attempts = async (got: (string | undefined)[]) => {
    const asked: number[] = [];
    const r = await askTwice(async (n) => {
      asked.push(n);
      return got[n];
    });
    return { r, asked };
  };

  test("1 回目で分かれば聞き直さない", async () => {
    expect(await attempts(["PASS"])).toEqual({ r: "PASS", asked: [0] });
  });

  test("分からなければ 1 回だけ聞き直し、2 回とも分からなければ無し", async () => {
    expect(await attempts([undefined, "FAIL"])).toEqual({ r: "FAIL", asked: [0, 1] });
    expect(await attempts([undefined, undefined, "PASS"])).toEqual({ r: undefined, asked: [0, 1] });
  });
});

describe("stdout の行から取り出す", () => {
  test("同じ応答が複数の行に分かれる", () => {
    const turn = readTurn(out(assistant("m1", 10_500, "あ"), assistant("m1", 10_500, "い"), result()), prev);
    expect(turn).toEqual({ failed: false, growth: 500, last: 10_500, answer: "あい" });
  });

  test("道具を呼んで応答が 2 つあれば、増え方は最初の応答、次の起点は最後の応答", () => {
    const turn = readTurn(out(assistant("m1", 10_500, ""), assistant("m2", 19_000, "う"), result()), prev);
    expect(turn.growth).toBe(500);
    expect(turn.last).toBe(19_000);
  });

  test("サブエージェントの行は数えない", () => {
    const turn = readTurn(
      out(
        assistant("s1", 90_000, "子", "t1"),
        assistant("m1", 10_500, "親"),
        assistant("s2", 99, "子", "t1"),
        result(),
      ),
      prev,
    );
    expect(turn).toEqual({ failed: false, growth: 500, last: 10_500, answer: "親" });
  });

  test("usage の無い行、和が 0 の行は数えない。無ければ増え方も起点も無い", () => {
    const some = readTurn(out(assistant("m1", undefined, ""), assistant("m2", 10_500, ""), result()), prev);
    expect(some.growth).toBe(500);
    const zero = JSON.stringify({
      type: "assistant",
      message: { id: "e", content: [], usage: { input_tokens: 0, output_tokens: 0 } },
    });
    const none = readTurn(out(zero, "壊れた行", result(true)), prev);
    expect(none).toEqual({ failed: true, growth: undefined, last: undefined, answer: "" });
  });

  test("起点が無ければ増え方は無い。result の行が無ければ失敗", () => {
    expect(readTurn(out(assistant("m1", 10_500, ""), result()), undefined).growth).toBeUndefined();
    expect(readTurn(out(assistant("m1", 10_500, "")), prev).failed).toBe(true);
  });
});

describe("段の選び方", () => {
  const picked = (args: string[]) => {
    const s = selectSteps(args);
    if ("unknown" in s) throw new Error(s.unknown.join(" "));
    return ["1", "4", "4b", "9d", "9g-1", "9g-2"].filter(s.selected);
  };

  test("無ければ全部", () => {
    expect(picked([])).toEqual(["1", "4", "4b", "9d", "9g-1", "9g-2"]);
  });

  test("9g は 9g-1 と 9g-2、9g-2 はそれだけ", () => {
    expect(picked(["9g"])).toEqual(["9g-1", "9g-2"]);
    expect(picked(["9g-2"])).toEqual(["9g-2"]);
  });

  test("番号はそのものにだけ当たる。複数渡せる", () => {
    expect(picked(["1"])).toEqual(["1"]);
    expect(picked(["4", "9d"])).toEqual(["4", "9d"]);
  });

  test("知らない番号があれば、それを返す", () => {
    expect(selectSteps(["9g", "9", "7", "x", ""])).toMatchObject({ unknown: ["9", "7", "x", ""] });
  });
});
