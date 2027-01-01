import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as attachment from "../attachment/attachment";
import { ValidationError } from "../errors";
import * as timeline from "../timeline/timeline";
import * as remote from "./remote";

// 渡さない項目に入れる目印。JSON のどこにも出てはいけない。
const mark = "HIMITSU";

const at = new Date("2027-01-02T03:04:05.678Z");
const suffix = "…（以下略）";
const control = "\u0001";

const message = (text: string, extra: Partial<timeline.MessageItem> = {}): timeline.MessageItem => ({
  kind: "message",
  at,
  role: "assistant",
  text,
  rewritable: false,
  ...extra,
});
const errorItem = (text: string): timeline.Item => ({ kind: "error", at, text });
const tool = (init: Partial<timeline.ToolInit> = {}) => new timeline.Tool({ name: "Bash", ...init });
const work = (tools: readonly timeline.Tool[]): timeline.Item => ({ kind: "work", at, tools });
const permission = (input: unknown): timeline.Item => ({
  kind: "permission",
  at,
  requestID: `${mark}-request`,
  toolName: "Bash",
  input,
  permission: "pending",
});
const question = (questions: readonly timeline.Question[], answers?: Map<string, string>): timeline.Item => ({
  kind: "question",
  at,
  requestID: `${mark}-request`,
  toolName: `${mark}-ask`,
  input: { secret: mark },
  permission: "allow",
  questions,
  answers,
});

const file = (name: string): attachment.Attachment =>
  new attachment.Attachment({
    id: attachment.newID(),
    name: attachment.newName(name),
    path: fspathtest.abs(`/${mark}/${name}`),
    size: 12_345_678,
    media: "image/png",
    inline: true,
  });

// n 件の、本文に番号を持つ発言
const numbered = (n: number) => Array.from({ length: n }, (_, i) => message(`m${i}`));

const share = remote.shareTimeline;
const json = (items: readonly timeline.Item[]) => remote.formatTimeline(share(items));

function only(item: timeline.Item): remote.SharedItem {
  const got = share([item]).items;
  expect(got).toHaveLength(1);
  return got[0];
}

function tools(item: remote.SharedItem | undefined): readonly remote.SharedTool[] {
  if (item?.kind !== "work") throw new Error("作業ではない");
  return item.tools;
}

describe("shareTimeline", () => {
  test("古い順に並べ、省くものが無ければ omitted は 0", () => {
    const got = share(numbered(3));
    expect(got.omitted).toBe(0);
    expect(got.items.map((i) => (i.kind === "message" ? i.text : ""))).toEqual(["m0", "m1", "m2"]);
    expect(share([])).toEqual({ omitted: 0, items: [] });
  });

  test("全部の種類を、選んだ項目で詰める", () => {
    const got = share([
      message("こんにちは", {
        role: "user",
        from: "lead",
        to: "web",
        failure: "届きません",
        attachments: [file("a.png")],
      }),
      work([tool({ id: "x", input: { command: "ls" }, output: "a\nb", done: true, isError: true, peer: "api" })]),
      permission({ command: "rm" }),
      question(
        [{ text: "どれ?", header: "選ぶ", multiSelect: true, options: [{ label: "A", description: "a" }] }],
        new Map([["どれ?", "A"]]),
      ),
      errorItem("失敗"),
      { kind: "compacted", at },
      { kind: "cleared", at },
    ]);
    expect(got).toEqual({
      omitted: 0,
      items: [
        {
          kind: "message",
          at,
          role: "user",
          text: "こんにちは",
          from: "lead",
          to: "web",
          failure: "届きません",
          attachments: ["a.png"],
        },
        {
          kind: "work",
          at,
          tools: [
            { name: "Bash", label: "Bash", input: "ls", output: "a", isError: true, done: true, peer: "api", text: "" },
          ],
        },
        { kind: "permission", at, toolName: "Bash", input: "rm", status: "pending" },
        {
          kind: "question",
          at,
          status: "allow",
          questions: [
            {
              text: "どれ?",
              header: "選ぶ",
              multiSelect: true,
              options: [{ label: "A", description: "a" }],
              answer: "A",
            },
          ],
        },
        { kind: "error", at, text: "失敗" },
        { kind: "compacted", at },
        { kind: "cleared", at },
      ],
    });
    expect(remote.parseTimeline(remote.formatTimeline(got))).toEqual(got);
  });

  test("道具の表示名は label() で詰める", () => {
    expect(tools(only(work([tool({ name: timeline.toolWsLs })])))[0]?.label).toBe("エージェントの一覧");
  });

  test("渡さない項目の値は JSON に出ない", () => {
    const out = json([
      message("本文", { messageID: `${mark}-message`, rewritable: true, attachments: [file("a.png")] }),
      work([tool({ id: `${mark}-tool`, input: { command: "ls", description: mark }, output: `ok\n${mark}` })]),
      permission({ command: "ls", description: mark }),
      question([{ text: "q", header: "h", multiSelect: false, options: [] }]),
    ]);
    expect(out).not.toContain(mark);
    expect(out).not.toContain("12345678");
    expect(out).not.toContain("image/png");
  });

  test("入力の要約は、最初の文字列の値、空のオブジェクトは空、ほかは JSON、無ければ空", () => {
    const input = (v: unknown) => tools(only(work([tool({ input: v })])))[0]?.input;
    expect(input({ n: 1, path: "/a", other: "b" })).toBe("/a");
    expect(input({})).toBe("");
    expect(input(null)).toBe("");
    expect(input({ n: 1 })).toBe('{"n":1}');
    expect(input(["a"])).toBe('["a"]');
    expect(input("a")).toBe('"a"');
  });

  test("入力と出力の要約は、ちょうどは残し、超えたら … を足す", () => {
    const first = (init: Partial<timeline.ToolInit>) => tools(only(work([tool(init)])))[0];
    const exact = "😀".repeat(200);
    expect(first({ input: { c: exact }, output: exact })).toMatchObject({ input: exact, output: exact });
    expect(first({ input: { c: `${exact}a` }, output: `${exact}a\nb` })).toMatchObject({
      input: `${exact}…`,
      output: `${exact}…`,
    });
    expect(first({ output: "a\r\nb" })?.output).toBe("a");

    const long = "a".repeat(2_000);
    expect(only(permission({ c: long }))).toMatchObject({ input: long });
    expect(only(permission({ c: `${long}a` }))).toMatchObject({ input: `${long}…` });
  });

  test("1 文は 2 万コードポイントまで。超えたら省略の印を足す", () => {
    const exact = "😀".repeat(20_000);
    expect(only(message(exact))).toMatchObject({ text: exact });
    expect(only(message(`${exact}😀`))).toMatchObject({ text: `${exact}${suffix}` });
    expect(only(message("", { failure: `${exact}a` }))).toMatchObject({ failure: `${exact}${suffix}` });
    expect(only(errorItem(`${exact}a`))).toMatchObject({ text: `${exact}${suffix}` });
    expect(tools(only(work([tool({ text: `${exact}a` })])))[0]?.text).toBe(`${exact}${suffix}`);
  });

  test("名前は 200 字まで、添付は 100 個まで、質問と選択肢は 20 個まで", () => {
    const long = "a".repeat(201);
    const cut = "a".repeat(200);
    const got = only(
      message("", { from: long, to: long, attachments: Array.from({ length: 101 }, () => file("a.png")) }),
    );
    expect(got).toMatchObject({ from: cut, to: cut });
    expect(got.kind === "message" && got.attachments.length).toBe(100);
    expect(tools(only(work([tool({ name: long, peer: long })])))[0]).toMatchObject({
      name: cut,
      label: cut,
      peer: cut,
    });
    expect(only({ ...(permission("") as timeline.PermissionItem), toolName: long })).toMatchObject({ toolName: cut });

    const options = Array.from({ length: 21 }, (_, i) => ({ label: `${i}`, description: "" }));
    const many = Array.from({ length: 21 }, (_, i) => ({ text: `${i}`, header: "", multiSelect: false, options }));
    const q = only(question(many));
    if (q.kind !== "question") throw new Error("質問ではない");
    expect(q.questions).toHaveLength(20);
    expect(q.questions[0]?.options).toHaveLength(20);
  });

  test("質問の文は、合わせて 5 万字で切る", () => {
    const text = "a".repeat(20_000);
    const q = only(
      question(
        [
          {
            text,
            header: text,
            multiSelect: false,
            options: [{ label: "b".repeat(10_000), description: "c" }],
          },
        ],
        new Map([[text, "d"]]),
      ),
    );
    if (q.kind !== "question") throw new Error("質問ではない");
    expect(q.questions[0]).toEqual({
      text,
      header: text,
      multiSelect: false,
      options: [{ label: "b".repeat(10_000), description: suffix }],
      answer: suffix,
    });
  });

  test("項目は新しいほうから 200 まで", () => {
    expect(share(numbered(200))).toMatchObject({ omitted: 0 });
    const got = share(numbered(201));
    expect(got.omitted).toBe(1);
    expect(got.items).toHaveLength(200);
    expect(got.items[0]).toMatchObject({ text: "m1" });
    expect(got.items.at(-1)).toMatchObject({ text: "m200" });
  });

  test("分けた作業も 1 つと数え、一部を省いた元の項目も omitted に数える", () => {
    const got = share([message("古い"), work(Array.from({ length: 250 }, () => tool())), ...numbered(198)]);
    expect(got.items).toHaveLength(200);
    // 作業は 100 件ずつ 3 つに分かれ、新しい 2 つだけが残る
    expect(tools(got.items[0])).toHaveLength(100);
    expect(tools(got.items[1])).toHaveLength(50);
    expect(got.omitted).toBe(2);
  });

  test("文字の合計は 20 万まで。当たったら、そこより古い項目は短くても省く", () => {
    const full = Array.from({ length: 10 }, () => message("😀".repeat(20_000)));
    expect(share(full)).toMatchObject({ omitted: 0 });
    const got = share([message("古い"), message("a"), ...full]);
    expect(got.omitted).toBe(2);
    expect(got.items).toHaveLength(10);
    expect(() => remote.parseTimeline(json(full))).not.toThrow();
    expect(() => remote.parseTimeline(json([message("古い"), message("a"), ...full]))).not.toThrow();
  });

  test("道具は 100 件ごとに分け、並びは元のまま", () => {
    const many = (n: number) => work(Array.from({ length: n }, (_, i) => tool({ input: { c: `${i}` } })));
    expect(share([many(100)]).items).toHaveLength(1);
    const got = share([many(101)]).items;
    expect(got.map((i) => tools(i).length)).toEqual([100, 1]);
    expect(got.flatMap((i) => tools(i).map((t) => t.input))).toEqual(Array.from({ length: 101 }, (_, i) => `${i}`));
  });

  test("道具は文字が 5 万を超える前に分ける", () => {
    // 名前と表示名の 8 字を合わせて、1 件 1 万字
    const t = tool({ text: "a".repeat(9_992) });
    expect(share([work(Array.from({ length: 5 }, () => t))]).items).toHaveLength(1);
    const got = share([work([...Array.from({ length: 5 }, () => t), tool()])]).items;
    expect(got.map((i) => tools(i).length)).toEqual([5, 1]);
  });

  test("JSON は 80 万字ちょうどまで。1 字超えたら古い項目を省く", () => {
    const newer = Array.from({ length: 6 }, () => errorItem(control.repeat(20_000)));
    const empty = JSON.stringify({ kind: "error", at, text: "" }).length + 1;
    const rest = remote.maxBodyLength - json(newer).length - empty;
    const older = (length: number) => errorItem(control.repeat(Math.floor(length / 6)) + "a".repeat(length % 6));
    const exact = share([older(rest), ...newer]);
    expect(exact.omitted).toBe(0);
    expect(remote.formatTimeline(exact)).toHaveLength(remote.maxBodyLength);
    expect(share([older(rest + 1), ...newer]).omitted).toBe(1);
  });

  test("長すぎる 1 項目でも、1 項目は残り、JSON は 80 万字に収まる", () => {
    const huge = control.repeat(100_000);
    const options = Array.from({ length: 20 }, () => ({ label: huge, description: huge }));
    const items = [
      message(huge, {
        from: huge,
        to: huge,
        failure: huge,
        attachments: Array.from({ length: 100 }, () => file("a".repeat(60))),
      }),
      work(
        Array.from({ length: 100 }, () =>
          tool({ name: huge, input: { c: huge }, output: huge, peer: huge, text: huge }),
        ),
      ),
      question(Array.from({ length: 20 }, () => ({ text: huge, header: huge, multiSelect: false, options }))),
      permission({ c: huge }),
    ];
    for (const item of items) {
      const got = share([item]);
      expect(got.items.length).toBeGreaterThanOrEqual(1);
      expect(remote.formatTimeline(got).length).toBeLessThanOrEqual(remote.maxBodyLength);
      // 受ける側は名前の制御文字を除くので、元に戻ることでなく、読めることを確かめる
      expect(() => remote.parseTimeline(remote.formatTimeline(got))).not.toThrow();
    }
  });

  test("道具だけの長い会話でも、JSON は 80 万字に収まる", () => {
    const t = tool({ text: control.repeat(1_000) });
    const got = share([work(Array.from({ length: 5_000 }, () => t))]);
    expect(got.omitted).toBe(1);
    expect(got.items.length).toBeGreaterThan(0);
    expect(remote.formatTimeline(got).length).toBeLessThanOrEqual(remote.maxBodyLength);
    // 受ける側は制御文字を除くので、元に戻ることでなく、読めることを確かめる
    expect(() => remote.parseTimeline(remote.formatTimeline(got))).not.toThrow();
  });
});

const raw = (items: unknown[], omitted: unknown = 0) => JSON.stringify({ omitted, items });
const first = (item: object) => remote.parseTimeline(raw([{ at: at.toISOString(), ...item }])).items[0];

const rawTool = {
  name: "n",
  label: "l",
  input: "",
  output: "",
  isError: false,
  done: true,
  peer: "",
  text: "",
};
const rawQuestion = { text: "q", header: "h", multiSelect: false, options: [{ label: "a", description: "b" }] };

describe("parseTimeline", () => {
  test("知らない項目は落とす", () => {
    const got = remote.parseTimeline(
      JSON.stringify({
        omitted: 0,
        extra: mark,
        items: [
          { kind: "message", at: at.toISOString(), text: "a", attachments: [], messageID: mark },
          { kind: "work", at: at.toISOString(), tools: [{ ...rawTool, id: mark }] },
          {
            kind: "question",
            at: at.toISOString(),
            status: "allow",
            questions: [{ ...rawQuestion, x: mark, options: [{ label: "a", description: "b", x: mark }] }],
            requestID: mark,
          },
        ],
      }),
    );
    expect(JSON.stringify(got)).not.toContain(mark);
  });

  test("知らない種類と、知らない許可の状態は unsupported にする", () => {
    const unsupported = { kind: "unsupported" as const, at };
    expect(first({ kind: "later", body: mark })).toEqual(unsupported);
    expect(first({ kind: "constructor" })).toEqual(unsupported);
    expect(first({ kind: "unsupported" })).toEqual(unsupported);
    expect(first({ kind: "permission", toolName: "n", input: "", status: "later" })).toEqual(unsupported);
    expect(first({ kind: "question", status: "constructor", questions: [] })).toEqual(unsupported);
  });

  test("知らない話し手は undefined にする", () => {
    const item = first({ kind: "message", role: "system", text: "a", attachments: [] });
    expect(item).toMatchObject({ role: undefined, text: "a" });
  });

  test("名前は見えない文字を除いて 200 字で切り、本文は文字の並びを変える文字だけを除く", () => {
    const dirty = `a\u202e\u200b\n${"b".repeat(300)}`;
    const clean = `a${"b".repeat(199)}`;
    const kept = `a\u200b\n${"b".repeat(300)}`;
    const m = first({ kind: "message", text: dirty, from: dirty, to: dirty, attachments: [dirty] });
    expect(m).toMatchObject({ text: kept, from: clean, to: clean, attachments: [clean] });
    const short = "a\u202e\n";
    const w = first({
      kind: "work",
      tools: [{ ...rawTool, name: dirty, label: dirty, peer: dirty, input: short, output: short, text: dirty }],
    });
    expect(tools(w)[0]).toMatchObject({
      name: clean,
      label: clean,
      peer: clean,
      input: "a\n",
      output: "a\n",
      text: kept,
    });
    expect(first({ kind: "permission", toolName: dirty, input: dirty, status: "deny" })).toMatchObject({
      toolName: clean,
      input: kept,
    });
  });

  test("画面に出す文から、改行とタブを除く制御文字と、文字の並びを変える文字を除く", () => {
    const removed = [
      "\0\u0001\r\u001b\u007f\u0085",
      "\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069",
    ].join("");
    const clean = "rm -rf /\n\t  👨\u200d👩\u200d👧 ❤\ufe0f é ";
    const s = `${removed}${clean}${removed}`;
    const parsed = remote.parseTimeline(
      raw(
        [
          { kind: "message", text: s, failure: s, attachments: [] },
          { kind: "work", tools: [{ ...rawTool, input: s, output: s, text: s }] },
          { kind: "permission", toolName: "n", input: s, status: "allow" },
          {
            kind: "question",
            status: "allow",
            questions: [{ text: s, header: s, multiSelect: false, options: [{ label: s, description: s }], answer: s }],
          },
          { kind: "error", text: s },
        ].map((item) => ({ at: at.toISOString(), ...item })),
      ),
    );
    expect(parsed.items).toMatchObject([
      { text: clean, failure: clean },
      { tools: [{ input: clean, output: clean, text: clean }] },
      { input: clean },
      {
        questions: [{ text: clean, header: clean, options: [{ label: clean, description: clean }], answer: clean }],
      },
      { text: clean },
    ]);
  });

  test("項目・道具・添付・質問・選択肢は、上限ちょうどは読み、1 つ超えたら断る", () => {
    const iso = at.toISOString();
    const many = <T>(n: number, v: T) => Array.from({ length: n }, () => v);
    const cases: [number, (n: number) => string][] = [
      [200, (n) => raw(many(n, { kind: "cleared", at: iso }))],
      [100, (n) => raw([{ kind: "work", at: iso, tools: many(n, rawTool) }])],
      [100, (n) => raw([{ kind: "message", at: iso, text: "", attachments: many(n, "a") }])],
      [20, (n) => raw([{ kind: "question", at: iso, status: "allow", questions: many(n, rawQuestion) }])],
      [
        20,
        (n) =>
          raw([
            {
              kind: "question",
              at: iso,
              status: "allow",
              questions: [{ ...rawQuestion, options: many(n, { label: "", description: "" }) }],
            },
          ]),
      ],
    ];
    for (const [max, build] of cases) {
      expect(() => remote.parseTimeline(build(max))).not.toThrow();
      expect(() => remote.parseTimeline(build(max + 1))).toThrow(ValidationError);
    }
  });

  test("どの文も、渡す側の上限と省略の印の長さまで", () => {
    const cases: [number, (s: string) => object][] = [
      [20_000 + suffix.length, (s) => ({ kind: "message", text: s, attachments: [] })],
      [20_000 + suffix.length, (s) => ({ kind: "message", text: "", failure: s, attachments: [] })],
      [20_000 + suffix.length, (s) => ({ kind: "error", text: s })],
      [20_000 + suffix.length, (s) => ({ kind: "work", tools: [{ ...rawTool, text: s }] })],
      [201, (s) => ({ kind: "work", tools: [{ ...rawTool, input: s }] })],
      [201, (s) => ({ kind: "work", tools: [{ ...rawTool, output: s }] })],
      [2_001, (s) => ({ kind: "permission", toolName: "n", input: s, status: "allow" })],
      ...(["text", "header", "answer"] as const).map((key): [number, (s: string) => object] => [
        20_000 + suffix.length,
        (s) => ({ kind: "question", status: "allow", questions: [{ ...rawQuestion, [key]: s }] }),
      ]),
      ...(["label", "description"] as const).map((key): [number, (s: string) => object] => [
        20_000 + suffix.length,
        (s) => ({
          kind: "question",
          status: "allow",
          questions: [{ ...rawQuestion, options: [{ label: "", description: "", [key]: s }] }],
        }),
      ]),
    ];
    for (const [max, build] of cases) {
      expect(() => first(build("😀".repeat(max)))).not.toThrow();
      expect(() => first(build("😀".repeat(max + 1)))).toThrow(ValidationError);
    }
  });

  test("項目が 2 つ以上なら、文字の合計は渡す側と同じ 20 万まで", () => {
    const error = (text: string) => ({ kind: "error", at: at.toISOString(), text });
    const full = Array.from({ length: 10 }, () => error("😀".repeat(20_000)));
    expect(() => remote.parseTimeline(raw(full))).not.toThrow();
    expect(() => remote.parseTimeline(raw([...full, error("a")]))).toThrow(ValidationError);
    // 渡す側は、1 項目だけなら合計を見ない
    const tools = Array.from({ length: 11 }, () => ({ ...rawTool, text: "a".repeat(20_000) }));
    expect(() => remote.parseTimeline(raw([{ kind: "work", at: at.toISOString(), tools }]))).not.toThrow();
  });

  test("長さは、文字を除く前の届いたままで確かめる", () => {
    const max = 20_000 + suffix.length;
    const build = (n: number) => ({ kind: "error", text: "\u202e".repeat(n) });
    expect(first(build(max))).toMatchObject({ text: "" });
    expect(() => first(build(max + 1))).toThrow(ValidationError);
  });

  test("omitted は 0 以上の安全な整数", () => {
    expect(remote.parseTimeline(raw([], Number.MAX_SAFE_INTEGER)).omitted).toBe(Number.MAX_SAFE_INTEGER);
    for (const omitted of [-1, 1.5, 2 ** 53, "0", null]) {
      expect(() => remote.parseTimeline(raw([], omitted))).toThrow(ValidationError);
    }
  });

  test("形が違えば固定の文で断り、文と cause に中身を入れない", () => {
    const iso = at.toISOString();
    const item = (v: object) => raw([{ at: iso, ...v }]);
    const bad = [
      mark,
      `{"${mark}":`,
      "null",
      `["${mark}"]`,
      `{"omitted":0,"items":"${mark}"}`,
      raw([mark]),
      item({ kind: 1, x: mark }),
      raw([{ kind: "cleared" }]),
      raw([{ kind: "cleared", at: mark }]),
      raw([{ kind: "cleared", at: 0 }]),
      raw([{ kind: "cleared", at: "2027-13-01T00:00:00Z" }]),
      raw([{ kind: "later", at: "January 2, 2027" }]),
      item({ kind: "message", text: 1, attachments: [] }),
      item({ kind: "message", text: mark }),
      item({ kind: "message", text: mark, attachments: [1] }),
      item({ kind: "message", text: mark, attachments: [], role: 1 }),
      item({ kind: "message", text: mark, attachments: [], from: null }),
      item({ kind: "work", tools: mark }),
      item({ kind: "work", tools: [{ ...rawTool, done: mark }] }),
      item({ kind: "permission", toolName: "n", input: mark }),
      item({ kind: "question", status: "allow", questions: [{ ...rawQuestion, multiSelect: mark }] }),
      item({ kind: "question", status: "allow", questions: [{ ...rawQuestion, answer: 1 }] }),
    ];
    for (const text of bad) {
      let caught: unknown;
      try {
        remote.parseTimeline(text);
      } catch (e) {
        caught = e;
      }
      expect({ text, ok: caught instanceof ValidationError }).toEqual({ text, ok: true });
      expect((caught as Error).message).toBe("入力が正しくありません: 受け取った会話の形が正しくありません");
      expect((caught as Error).cause).toBeUndefined();
    }
  });
});

describe("別の PC から届いた文", () => {
  test("相手に渡す会話には、送った PC の名前を入れず、印だけを入れる", () => {
    const items = [message("やあ", { role: "user", via: `${mark}-pc` })];
    expect(json(items)).not.toContain(mark);
    expect(only(items[0] as timeline.Item)).toMatchObject({ via: true });
    expect(remote.parseTimeline(json(items)).items).toMatchObject([{ via: true }]);
  });

  test("付いていない発言には、印を入れない", () => {
    expect(json(numbered(1))).not.toContain('"via"');
  });

  test.each([false, "居間の PC", 1, null, {}])("届いた印が true でなければ、無いものとして読む %j", (via) => {
    const item = { kind: "message", at: at.toISOString(), role: "user", text: "やあ", attachments: [], via };
    const got = remote.parseTimeline(JSON.stringify({ omitted: 0, items: [item] })).items[0];
    expect(got).toMatchObject({ text: "やあ", via: undefined });
  });
});

describe("sentText", () => {
  test.each([
    "\u0000\u0007\r\u001b\u007f\u0085",
    "\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069",
    "\u00ad\u034f\u115f\u180e\u200b\u2060\u2064\u206a\u3164\ufeff\uffa0\u{e0001}\u{e0041}",
    "\ufff9\ufffa\ufffb",
  ])("画面に出ない文字を除く %j", (hidden) => {
    expect(remote.sentText(`a${hidden}b`)).toBe("ab");
  });

  test.each([
    "\n\t",
    // 表示に要るもの
    "a\u200cb\u200dc",
    "❤\ufe0f 葛\u{e0100} \u1820\u180b",
    "👩\u200d👩\u200d👧 👍\u{1f3fd} 1\ufe0f\u20e3 🇯🇵",
    // 結合する文字と、表示される書式の文字
    "か\u3099 e\u0301",
    "\u0600\u06dd",
  ])("残す %j", (shown) => {
    expect(remote.sentText(shown)).toBe(shown);
  });

  test.each(["a\ud83d\u200b\ude00b", "a\ud83d\u0007\u3164\ude00b", "a\ude00\ud83db"])(
    "片割れの文字を残さず、もう一度かけても変わらない %j",
    (text) => {
      const once = remote.sentText(text);
      expect(once).toBe("ab");
      expect(remote.sentText(once)).toBe(once);
    },
  );

  test("相手の会話の表示で除く文字は、変わらない", () => {
    const text = "a\u200b\u3164\ufff9b";
    const item = { kind: "error", at: at.toISOString(), text };
    expect(remote.parseTimeline(JSON.stringify({ omitted: 0, items: [item] })).items[0]).toMatchObject({ text });
  });
});
