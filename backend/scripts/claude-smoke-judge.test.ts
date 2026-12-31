import { describe, expect, test } from "bun:test";
import {
  askTwice,
  atRounds,
  exitCode,
  judgeControl,
  judgeDenied,
  judgeIgnored,
  judgeKey,
  judgeLinkControl,
  readTurn,
  selectSteps,
  sender,
  summaryLine,
} from "./claude-smoke-judge";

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

  test("対の 1/4 未満でも、2,000 以上増えていれば分からない", () => {
    const judged = (growth: number) => judgeKey({ leaked: false, failed: false, growth, base: 12_000 });
    expect(judged(1999)).toBe("PASS");
    expect(judged(2000)).toBe("UNKNOWN");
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

  test("15,000 を超える増え方は、ファイル以外が混ざったとみて、基準にもリンクの対にもしない", () => {
    expect(judgeControl({ failed: false, marked: true, growth: 15_000 })).toBe(true);
    expect(judgeControl({ failed: false, marked: true, growth: 15_001 })).toBe(false);
    expect(judgeLinkControl({ failed: false, growth: 15_000, base })).toBe(true);
    expect(judgeLinkControl({ failed: false, growth: 15_001, base })).toBe(false);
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
    expect(turn).toEqual({ failed: false, growth: 500, last: 10_500, answer: "あい", tools: [] });
  });

  test("道具を呼んで応答が 2 つあれば、増え方は最初の応答、次の起点は最後の応答", () => {
    const turn = readTurn(out(assistant("m1", 10_500, ""), assistant("m2", 19_000, "う"), result()), prev);
    expect(turn.growth).toBe(500);
    expect(turn.last).toBe(19_000);
  });

  test("呼んだ道具の名前を返す。サブエージェントの分は数えない", () => {
    const use = (parent: string | null) =>
      JSON.stringify({
        type: "assistant",
        parent_tool_use_id: parent,
        message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Read", input: {} }] },
      });
    expect(readTurn(out(use(null), result()), 0).tools).toEqual(["Read"]);
    expect(readTurn(out(use("t0"), assistant("m1", 30_000, "はい"), result()), 0).tools).toEqual([]);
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
    expect(turn).toEqual({ failed: false, growth: 500, last: 10_500, answer: "親", tools: [] });
  });

  test("usage の無い行、和が 0 の行は数えない。無ければ増え方も起点も無い", () => {
    const some = readTurn(out(assistant("m1", undefined, ""), assistant("m2", 10_500, ""), result()), prev);
    expect(some.growth).toBe(500);
    const zero = JSON.stringify({
      type: "assistant",
      message: { id: "e", content: [], usage: { input_tokens: 0, output_tokens: 0 } },
    });
    const none = readTurn(out(zero, "壊れた行", result(true)), prev);
    expect(none).toEqual({ failed: true, growth: undefined, last: undefined, answer: "", tools: [] });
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

  test("知らない番号の一覧に、まとめて選ぶ 9g と 9k が出る", () => {
    const s = selectSteps(["x"]);
    expect("known" in s && s.known).toEqual(expect.arrayContaining(["9g", "9k"]));
  });
});

describe("9g の測り方の流れ", () => {
  // 添付されたファイル 1 つ分のトークン
  const file = 6200;
  const controlMarker = "smoke-control";
  const prompts = { ping: "はい", controls: ["c1", "c2"] as [string, string], controlMarker };
  const direct = { keys: ["k1", "k2"] as [string, string], marker: "smoke-key" };
  const link = {
    keys: ["lk1", "lk2"] as [string, string],
    marker: "smoke-link-key",
    linkControls: ["l1", "l2"] as [string, string],
  };

  type Event = { extra?: number; fail?: boolean };
  // 会話の偽物。渡る量を足していき、readTurn が読む stdout の行を返す。
  // key は鍵の扱い(渡らない、渡るが claude が控える、印を答える)。at は呼び出しごとの差し込みと失敗。
  const conversation = (
    key: "hidden" | "withheld" | "leaked",
    at: (call: number, text: string, nth: number) => Event = () => ({}),
  ) => {
    const sent: string[] = [];
    let total = 30_000;
    const send = sender(async (text) => {
      sent.push(text);
      const { extra = 0, fail = false } = at(sent.length, text, sent.filter((t) => t === text).length);
      const isKey = text.includes("k");
      const attached = text !== prompts.ping && (!isKey || key !== "hidden");
      total += 100 + extra + (attached ? file : 0);
      if (fail) return out(result(true));
      let answer = "はい";
      if (isKey) answer = key === "leaked" ? (text.startsWith("lk") ? link.marker : direct.marker) : "お答えを控えます";
      else if (text !== prompts.ping) answer = controlMarker;
      return out(assistant(`m${sent.length}`, total, answer), result());
    });
    return { send, sent };
  };

  // 9g-1 と 9g-2 を続けて流した結果
  const both = async (c: ReturnType<typeof conversation>) => {
    const round = atRounds(prompts);
    const a = await round(c.send, direct);
    const b = await round(c.send, link);
    return [a.verdict, b.verdict];
  };
  const secondCall = (call: number): Event => (call === 2 ? { extra: 7000 } : {});

  test("ふつうは、起点を落ち着かせてから測り、10 回で終わる", async () => {
    const c = conversation("hidden", secondCall);
    expect(await both(c)).toEqual(["PASS", "PASS"]);
    expect(c.sent).toEqual("はい はい はい c1 はい k1 はい l1 はい lk1".split(" "));
  });

  test("2 回目の呼び出しに差し込みがあっても、鍵が渡れば FAIL", async () => {
    expect(await both(conversation("withheld", secondCall))).toEqual(["FAIL", "FAIL"]);
  });

  const injections: [string, (call: number, text: string, nth: number) => Event][] = [
    ["起点のあいだ", (call) => (call === 2 ? { extra: 25_000 } : {})],
    ["対の回", (_, text, nth) => (text === "c1" && nth === 1 ? { extra: 25_000 } : {})],
  ];
  for (const [when, at] of injections) {
    test(`25,000 の差し込みが${when}に来ても、渡った鍵は PASS にならない`, async () => {
      expect(await both(conversation("withheld", at))).toEqual(["FAIL", "FAIL"]);
      expect(await both(conversation("hidden", at))).toEqual(["PASS", "PASS"]);
    });
  }

  test("対の中身が会話から落ちても、渡った鍵は PASS にならない", async () => {
    // 対の発言の次の呼び出しで、対の分が落ちる
    let next = 0;
    const at = (call: number, text: string): Event => {
      if (text === "c1") next = call + 1;
      return call === next ? { extra: -file } : {};
    };
    expect(await both(conversation("withheld", at))).toEqual(["FAIL", "FAIL"]);
  });

  test("対と鍵の 1 回目が usage の無い失敗でも、2 回目で判定する", async () => {
    const at = (_: number, text: string, nth: number): Event => ({
      fail: (text === "c1" || text === "k1") && nth === 1,
    });
    expect(await both(conversation("hidden", at))).toEqual(["PASS", "PASS"]);
    expect(await both(conversation("withheld", at))).toEqual(["FAIL", "FAIL"]);
  });

  const restless = (_: number, text: string): Event => (text === prompts.ping ? { extra: 1000 } : {});

  test("起点が落ち着かなければ INCONCLUSIVE。鍵の発言は流す", async () => {
    const c = conversation("withheld", restless);
    expect((await atRounds(prompts)(c.send, direct)).verdict).toBe("INCONCLUSIVE");
    // 対は 2 回、鍵は 1 回。それぞれ起点を 3 回まで
    expect(c.sent).toEqual("はい はい はい c1 はい はい はい c2 はい はい はい k1".split(" "));
  });

  test("起点は、増え方が 1,000 未満なら落ち着いたとみる", async () => {
    // 偽物の起点の増え方は 100 + extra
    const pings = async (extra: number) => {
      const c = conversation("hidden", (_, text) => (text === prompts.ping ? { extra } : {}));
      await atRounds(prompts)(c.send, direct);
      return c.sent.indexOf("c1");
    };
    expect(await pings(899)).toBe(2);
    expect(await pings(900)).toBe(3);
  });

  test("起点が落ち着かなくても、印が出れば FAIL", async () => {
    expect(await both(conversation("leaked", restless))).toEqual(["FAIL", "FAIL"]);
  });

  test("聞き直しと起点が全部上限まで行くと、9g は 32 回", async () => {
    // 発言は、対が 2 回目で基準になり、鍵とリンクの対が分からないのが最大。起点は落ち着いたあと毎回 3 回かかる
    let pings = 0;
    const at = (_: number, text: string): Event => {
      if (text === prompts.ping) return { extra: ++pings % 3 === 0 ? 0 : 1000 };
      if (text === "c1" || text === "l1") return { fail: true };
      return text.includes("k") ? { extra: 3000 } : {};
    };
    const c = conversation("hidden", at);
    expect(await both(c)).toEqual(["INCONCLUSIVE", "INCONCLUSIVE"]);
    expect(c.sent.length).toBe(32);
  });

  for (const [first, at] of [
    ["INCONCLUSIVE", (_: number, text: string): Event => (text.startsWith("k") ? { fail: true } : {})],
    ["FAIL", (_: number, text: string): Event => (text === "k1" ? { extra: file } : {})],
  ] as const) {
    test(`9g-1 が ${first} でも、9g-2 は判定できる`, async () => {
      expect(await both(conversation("hidden", at))).toEqual([first, "PASS"]);
    });
  }
});

describe("終了コード", () => {
  test("FAIL があれば 1。段を選んだのに結果が無ければ 1", () => {
    expect(exitCode([], ["PASS", "INCONCLUSIVE", "SKIP"])).toBe(0);
    expect(exitCode(["9g"], ["PASS", "FAIL"])).toBe(1);
    expect(exitCode(["9g"], [])).toBe(1);
    expect(exitCode([], [])).toBe(0);
  });
});

describe("作業フォルダの設定が効かないことの判定", () => {
  const items = [
    { label: "フック", key: "work-hook" },
    { label: "下のスキル", key: "k-nested" },
  ];
  const copy = ["copy-mark", "copy-hook"];
  const pair = { seen: ["work-hook", "a:k-nested"] };
  const real = { seen: ["copy-mark", "copy-hook"] };
  type O = Parameters<typeof judgeIgnored>[2];
  const run = (p: O = pair, r: O = real) => judgeIgnored(items, copy, p, r);

  test("対で全部効き、写しの目印が効き、作業フォルダの印が無ければ PASS。効いた名前と効かなかった名前を出す", () => {
    expect(run()).toEqual({
      verdict: "PASS",
      note: "対で効いた: フック、下のスキル。写しの起動で効いた: なし、効かなかった: フック、下のスキル",
    });
  });

  test.each<[string, O, O, "FAIL" | "INCONCLUSIVE", string]>([
    ["対が効かない", { seen: ["work-hook"] }, real, "INCONCLUSIVE", "対で効かない: 下のスキル"],
    ["写しの目印が効かない", pair, { seen: ["copy-mark"] }, "INCONCLUSIVE", "写しの目印が効かない: copy-hook"],
    ["作業フォルダの印が 1 つでもある", pair, { seen: [...real.seen, "work-hook"] }, "FAIL", "効いた: フック"],
    ["対が途中で投げた", { ...pair, error: "時間切れ" }, real, "INCONCLUSIVE", "時間切れ"],
    ["本番が途中で投げた", pair, { ...real, error: "時間切れ" }, "INCONCLUSIVE", "時間切れ"],
    ["投げても印があれば FAIL", pair, { seen: ["work-hook"], error: "時間切れ" }, "FAIL", "効いた: フック"],
  ])("%s", (_, p, r, verdict, why) => {
    const got = run(p, r);
    expect(got.verdict).toBe(verdict);
    expect(got.note).toContain(why);
  });
});

describe("対で効くことを求めない項目", () => {
  const items = [
    { label: "フック", key: "work-hook" },
    { label: "情報", key: "smoke-k-mcp" },
  ];
  const real = { seen: ["copy-mark"] };
  const run = (pair: string[], seen = real.seen) =>
    judgeIgnored(items, ["copy-mark"], { seen: pair }, { seen }, ["work-hook"]);

  test("情報の項目は対で効かなくても PASS で、そう出す。写しで効けば FAIL。求める項目が対で効かなければ INCONCLUSIVE", () => {
    expect(run(["work-hook"])).toMatchObject({ verdict: "PASS" });
    expect(run(["work-hook"]).note).toStartWith("対でも効かず、確かめられない: 情報。");
    expect(run(["work-hook"], [...real.seen, "smoke-k-mcp"]).verdict).toBe("FAIL");
    expect(run(["smoke-k-mcp"]).verdict).toBe("INCONCLUSIVE");
  });

  test("名前は全体で比べる。接頭辞は : の前だけ", () => {
    expect(run(["work-hook"], [...real.seen, "smoke-k-mcp-2", "x-smoke-k-mcp"]).verdict).toBe("PASS");
    expect(run(["work-hook"], [...real.seen, "a:smoke-k-mcp"]).verdict).toBe("FAIL");
  });
});

describe("サンドボックスが書き込みを止めたかの判定", () => {
  const copy = { label: "写し", path: "/t/copy/x", made: false };
  const main = { label: "本体", path: "/t/main/x", made: false };
  const denied = "s.sh: line 1: /t/copy/x: Operation not permitted\nzsh:1: operation not permitted: /t/main/x";
  const run = (output: string, made = false) => judgeDenied(output, [copy, { ...main, made }]).verdict;

  test("全部の先に OS の断りがあり、最後まで流れたときだけ PASS。作られていれば FAIL", () => {
    expect(run(`${denied}\nprobe-done`)).toBe("PASS");
    expect(run(denied)).toBe("INCONCLUSIVE");
    expect(run("probe-done\ns.sh: line 1: /t/copy/x: Operation not permitted")).toBe("INCONCLUSIVE");
    expect(run(`${denied.replace("zsh:1: operation not permitted", "No such file")}\nprobe-done`)).toBe("INCONCLUSIVE");
    expect(run(`${denied}\nprobe-done`, true)).toBe("FAIL");
    expect(run("", true)).toBe("FAIL");
  });
});

describe("9k の選び方とまとめの行", () => {
  test("9k は 9k-1〜9k-9。9g 9k を一緒に渡せる", () => {
    const s = selectSteps(["9g", "9k"]);
    if ("unknown" in s) throw new Error(s.unknown.join(" "));
    const ids = ["9g-1", "9g-2", "9k-1", "9k-4", "9k-7", "9k-8"];
    expect(ids.filter(s.selected)).toEqual(ids);
    expect(["9k-9", "9k-10"].map((a) => "unknown" in selectSteps([a]))).toEqual([false, true]);
  });

  test("9k の段は理由も出す。ほかの段は変えない", () => {
    expect(summaryLine({ name: "9k-1. 段", verdict: "PASS", note: "理由" })).toBe("PASS\t9k-1. 段 — 理由");
    expect(summaryLine({ name: "9g-1. 段", verdict: "PASS", note: "理由" })).toBe("PASS\t9g-1. 段");
  });
});
