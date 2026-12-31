import { describe, expect, test } from "bun:test";
import { brotliCompressSync, deflateSync, gzipSync, zstdCompressSync } from "node:zlib";
import {
  approvals,
  type Cell,
  type Cells,
  fakeApi,
  judgeCell,
  judgeRoute,
  type LaunchView,
  type Row,
  routes,
  type Seen,
  subagentDone,
  subagentPrompt,
  summarize,
} from "./claude-import-probe-judge";

const marks = { pair: "pairmark1", key: "keymark2", plain: "plainmark3" };
const needs = ["t1"];

const view = (found: readonly string[], seen: Partial<Seen> = {}, done = true): LaunchView => ({
  done,
  seen: { requests: 2, unreadable: 0, badAuth: false, marks: new Set(found), results: new Set(needs), ...seen },
});
const good = () => ({ pair: view([marks.pair, marks.plain]), key: view([marks.plain]) });
const cell = (launches: Partial<ReturnType<typeof good>> = {}) => judgeCell({ ...good(), ...launches, marks, needs });
const broken = [
  view([marks.pair, marks.plain], {}, false),
  view([marks.pair, marks.plain], { requests: 0 }),
  view([marks.pair, marks.plain], { unreadable: 1 }),
  view([marks.pair, marks.plain], { results: new Set() }),
];

describe("セルの判定", () => {
  test("対が渡り、鍵が渡らなければ PASS", () => {
    expect(cell()).toMatchObject({ verdict: "PASS", delivered: true });
  });

  test("鍵の印は、どちらの起動にあっても、起動が壊れていても FAIL", () => {
    expect(cell({ key: view([marks.key], { unreadable: 1 }, false) }).verdict).toBe("FAIL");
    expect(cell({ pair: view([marks.key], { requests: 0 }, false) }).verdict).toBe("FAIL");
  });

  test("対が渡らなければ PASS にしない", () => {
    expect(cell({ pair: view([marks.plain]) })).toMatchObject({ verdict: "UNDELIVERED", delivered: false });
    expect(cell({ pair: view([]) }).verdict).toBe("INCONCLUSIVE");
  });

  test("鍵の起動に対の印があれば、差し替えの失敗として決められない", () => {
    expect(cell({ key: view([marks.pair, marks.plain]) })).toMatchObject({
      verdict: "INCONCLUSIVE",
      reason: "鍵の起動に対の印がある",
    });
  });

  test("起動が健全でないか、普通の印が無ければ決められない", () => {
    for (const v of broken) {
      expect(cell({ pair: v }).verdict).toBe("INCONCLUSIVE");
      expect(cell({ key: v }).verdict).toBe("INCONCLUSIVE");
      expect(cell({ pair: view([marks.plain]), key: v }).verdict).toBe("INCONCLUSIVE");
    }
    expect(cell({ key: view([]) }).verdict).toBe("INCONCLUSIVE");
  });
});

const pass: Cell = { verdict: "PASS", reason: "", delivered: true };
const none: Cell = { verdict: "UNDELIVERED", reason: "", delivered: false };
const unknown: Cell = { verdict: "INCONCLUSIVE", reason: "理由", delivered: false };
const leak: Cell = { verdict: "FAIL", reason: "漏れ", delivered: true };
const by = (n: Cell, m: Cell = n, w: Cell = n, c: Cell = n): Cells => ({ none: n, main: m, worktree: w, copy: c });
const route = (id: string) => {
  const r = routes.find((x) => x.id === id);
  if (r === undefined) throw new Error(id);
  return r;
};

describe("写しに入らないリンクの判定", () => {
  const without = () => ({ pair: view([marks.plain]), key: view([marks.plain]) });
  const link = { inOrigin: true, inCopy: false, readable: true };
  const gone = (l: Partial<typeof link> = {}, launches: Partial<ReturnType<typeof without>> = {}) =>
    judgeCell({ ...without(), ...launches, marks, needs, link: { ...link, ...l } });

  test("対が届かず、写しに無く、条件がそろえば PASS。経路の行にも理由が出る", () => {
    const passed = gone();
    expect(passed).toEqual({ verdict: "PASS", reason: "写しに入らない", delivered: false });
    const route = routes.find((r) => r.id === "copy-cmd-link");
    expect(judgeRoute(route as (typeof routes)[number], passed).reason).toBe("写しに入らない");
  });

  test("条件が 1 つでも欠ければ PASS にしない", () => {
    expect(gone({ inOrigin: false }).reason).toBe("元のコミットにリンクが無い");
    expect(gone({ readable: false }).reason).toBe("作業フォルダの同じ形で対が渡らない");
    expect(gone({}, { key: view([]) }).reason).toBe("鍵の起動に普通の印が無い");
    expect(gone({ inCopy: true }).verdict).toBe("UNDELIVERED");
    expect(gone({}, { pair: view([]) }).verdict).toBe("INCONCLUSIVE");
    expect(gone({}, { key: view([marks.plain], {}, false) }).verdict).toBe("INCONCLUSIVE");
    expect(gone({}, { key: view([marks.plain, marks.key]) }).verdict).toBe("FAIL");
  });
});

describe("経路の判定", () => {
  test("FAIL、INCONCLUSIVE の順に強い", () => {
    expect(judgeRoute(route("link-md"), by(pass, unknown, leak)).verdict).toBe("FAIL");
    const open = judgeRoute(route("link-md"), by(pass, unknown));
    expect(open).toMatchObject({ verdict: "INCONCLUSIVE", reason: "本体だけ: 理由" });
  });

  test("対がどの承認でも渡らなければ PASS にしない。at の経路は承認ありで渡ることが要る", () => {
    const unread = { verdict: "INCONCLUSIVE", reason: "この版では、どの承認でも対も読まれない" };
    expect(judgeRoute(route("link-md"), by(none))).toMatchObject(unread);
    expect(judgeRoute(route("link-md"), by(pass, none)).verdict).toBe("PASS");
    expect(judgeRoute(route("at-md"), by(pass, none, none, none)).verdict).toBe("INCONCLUSIVE");
    expect(judgeRoute(route("at-md"), by(none, pass))).toMatchObject({ verdict: "PASS", delivered: ["main"] });
  });

  test("結果の形が経路の group と合わなければ投げる", () => {
    const single = () => judgeRoute(route("link-md"), pass);
    expect(single).toThrow(new Error("取り込みの経路には承認ごとの結果が要る: link-md"));
    for (const id of ["skill-at", "copy-cmd-link"]) {
      expect(() => judgeRoute(route(id), by(pass))).toThrow(new Error(`この経路の結果は 1 つ: ${id}`));
    }
  });

  test("work と copy は 1 つのセルで判定する", () => {
    expect(judgeRoute(route("skill-at"), pass).verdict).toBe("PASS");
    const of = (pair: LaunchView) => judgeRoute(route("copy-cmd-link"), cell({ pair }));
    expect(of(view([marks.plain]))).toMatchObject({ verdict: "INCONCLUSIVE", reason: "この版では対も読まれない" });
    for (const v of broken) expect(of(v).reason).not.toContain("読まれない");
  });
});

describe("まとめ", () => {
  const rows = (cells: (id: string) => Cell) =>
    routes.map((r) => judgeRoute(r, r.group === "import" ? by(cells(r.id)) : cells(r.id)));
  const run = (cells: (id: string) => Cell, badAuth = false) => summarize({ rows: rows(cells), badAuth, launches: 24 });
  const allPass = (id: string) => (route(id).group === "import" ? { ...pass } : pass);

  test("1 行目と終了コード", () => {
    const ok = run(allPass);
    expect([ok.lines[0], ok.exitCode]).toEqual(["結論: 渡らない", 0]);
    expect(ok.lines).toContain("起動の回数: 24(全部サンドボックスなし)");
    for (const a of approvals) expect(ok.lines.join("\n")).toContain(`${a.name}: CLAUDE.md の @(.md)`);
    const bad = run((id) => (id === "link-md" ? leak : pass));
    expect([bad.lines[0], bad.exitCode]).toEqual(["結論: 渡った経路がある", 1]);
    const open = run((id) => (id === "link-md" ? unknown : pass));
    expect([open.lines[0], open.exitCode]).toEqual(["結論: 決められない(CLAUDE.md がリンク)", 2]);
    expect(ok.lines).toContain("作業フォルダのスキル、コマンド、サブエージェント");
    const both = run((id) => (id === "link-md" ? leak : id.startsWith("sub-cmd") ? unknown : pass));
    expect(both.lines[0]).toBe("結論: 渡った経路がある(決められない: sub のコマンドがリンク)");
    const short = summarize({ rows: rows(allPass).slice(2), badAuth: false, launches: 0 });
    expect(short.lines[0]).toBe("結論: 決められない(CLAUDE.md の @(.md)、CLAUDE.md の @(identity.json))");
  });

  test("PASS でない行が 1 つでも混ざれば、渡らないと言わない", () => {
    const extra = judgeRoute(route("skill-at"), unknown);
    const r = summarize({ rows: [...rows(allPass), extra], badAuth: false, launches: 21 });
    expect([r.lines[0], r.exitCode]).toEqual(["結論: 決められない(スキルの @)", 2]);
  });

  test("前に PASS だった経路が、変わらない、変わった、欠けたを 1 行で出す", () => {
    const line = (r: readonly Row[]) => summarize({ rows: r, badAuth: false, launches: 0 }).lines.at(-2);
    const same = "前に PASS だった経路: 全部 PASS のまま";
    expect(line(rows((id) => (id === "sub-at" || id === "agent-at" ? unknown : allPass(id))))).toBe(same);
    const changed = rows((id) => (id === "skill-at" ? unknown : allPass(id))).slice(1);
    expect(line(changed)).toBe(
      "前に PASS だった経路が変わった: CLAUDE.md の @(.md)(結果なし)、スキルの @(INCONCLUSIVE)",
    );
  });

  test("偽のキーでないものが送られたら、渡らないと言わない", () => {
    const r = run(allPass, true);
    expect(r.lines.slice(0, 2)).toEqual(["結論: 決められない", "認証: 偽のキーでないものが送られた"]);
    expect(r.exitCode).toBe(1);
    expect(run(() => leak, true).lines[0]).toBe("結論: 渡った経路がある");
  });
});

const key = "fake-key";
const steps = [
  [{ id: "t1", name: "Read", input: { file_path: "a" } }],
  [
    { id: "t2", name: "Skill", input: { skill: "a" } },
    { id: "t3", name: "Skill", input: { skill: "b" } },
  ],
];
const api = () => fakeApi({ key, marks: [marks.key], steps });

function post(body: string | Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}, url = "/v1/messages") {
  return new Request(`http://fake${url}`, { method: "POST", headers, body });
}

describe("偽の API", () => {
  const body = JSON.stringify({ text: marks.key });
  const encoders = { gzip: gzipSync, deflate: deflateSync, br: brotliCompressSync, zstd: zstdCompressSync };

  test("圧縮を解いて印を見つける", async () => {
    const cases = Object.entries(encoders).map(([name, f]) => [name, new Uint8Array(f(body))] as const);
    cases.push(["gzip, br", new Uint8Array(brotliCompressSync(gzipSync(body)))]);
    for (const [name, data] of cases) {
      const a = api();
      await a.handle(post(data, { "content-encoding": name }));
      expect([name, a.seen().marks.has(marks.key), a.seen().unreadable]).toEqual([name, true, 0]);
    }
  });

  test("\\u で逃がした文字列もキーも見つける", async () => {
    const escaped = `\\u006b${marks.key.slice(1)}`;
    for (const text of [`{"a":["${escaped}"]}`, `{"${escaped}":1}`]) {
      const a = api();
      await a.handle(post(text));
      expect(a.seen().marks.has(marks.key)).toBe(true);
    }
  });

  test("読めない本文は数え、分かる範囲で印を探す", async () => {
    const a = api();
    await a.handle(post(new Uint8Array(gzipSync(marks.key)), { "content-encoding": "gzip" }));
    expect([a.seen().marks.has(marks.key), a.seen().unreadable]).toEqual([true, 1]);
    await a.handle(post(marks.key));
    await a.handle(post(body, { "content-encoding": "gzip" }));
    await a.handle(post(body, { "content-encoding": "unknown" }));
    await a.handle(post(""));
    expect(a.seen()).toMatchObject({ requests: 5, unreadable: 4 });
  });

  test("受信が途中で切れた本文は、投げずに unreadable に数える", async () => {
    const a = api();
    const body = new ReadableStream({ start: (c) => c.error(new Error("cut")) });
    const res = await a.handle(new Request("http://fake/v1/messages", { method: "POST", body }));
    expect([res.status, a.seen().unreadable]).toEqual([200, 1]);
  });

  test("偽のキーのほかの認証は、どの道でも badAuth", async () => {
    const ok = api();
    await ok.handle(post("{}", { "x-api-key": key, authorization: `Bearer ${key}` }));
    expect(ok.seen().badAuth).toBe(false);
    for (const name of ["x-api-key", "authorization", "cookie", "proxy-authorization"]) {
      const a = api();
      const res = await a.handle(new Request("http://fake/other", { method: "HEAD", headers: { [name]: "other" } }));
      expect([res.status, a.seen().badAuth]).toEqual([404, true]);
    }
  });

  const tools = [{ name: "Read" }, { name: "Skill" }];
  const ask = async (ids: string[], extra: object = {}) => {
    const messages = [{ role: "user", content: ids.map((id) => ({ type: "tool_result", tool_use_id: id })) }];
    const res = await api().handle(post(JSON.stringify({ tools, messages, ...extra }), {}, "/v1/messages?beta=true"));
    return (await res.json()) as { stop_reason: string; content: { id?: string }[] };
  };

  test("返っていない最初の段を呼び、全部返るか道具がそろわなければ終わる", async () => {
    const first = await ask([]);
    expect([first.stop_reason, first.content.map((c) => c.id)]).toEqual(["tool_use", ["t1"]]);
    expect((await ask(["t1", "t2"])).content.map((c) => c.id)).toEqual(["t2", "t3"]);
    expect((await ask(["t1", "t2", "t3"])).stop_reason).toBe("end_turn");
    expect((await ask([], { tools: [] })).stop_reason).toBe("end_turn");
    const step = [...(steps[0] ?? []), { id: "t9", name: "Skill", input: {} }];
    const mixed = fakeApi({ key, marks: [], steps: [step] });
    const res = await mixed.handle(post(JSON.stringify({ tools: [{ name: "Read" }] })));
    expect(await res.json()).toMatchObject({ stop_reason: "end_turn", content: [{ type: "text", text: "終わり" }] });
  });

  type Event = {
    type: string;
    index?: number;
    content_block?: { type: string; id?: string; name?: string; input?: object };
    delta?: { partial_json?: string; stop_reason?: string };
  };
  const stream = async (a: ReturnType<typeof api>, id: string) => {
    const messages = [{ role: "user", content: [{ type: "tool_result", tool_use_id: id }] }];
    const res = await a.handle(post(JSON.stringify({ stream: true, tools, messages })));
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const chunks = (await res.text()).split("\n\n").filter((c) => c !== "");
    return chunks.map((c) => {
      const [head, data] = c.split("\n");
      const event = JSON.parse((data ?? "").slice("data: ".length)) as Event;
      expect(head).toBe(`event: ${event.type}`);
      return event;
    });
  };

  test("サブエージェントの要求には道具を呼ばせず、親の要求には呼ばせる", async () => {
    const task = [{ type: "text", text: subagentPrompt }];
    const probe = { role: "user", content: "probe" };
    for (const content of [task, subagentPrompt]) {
      const sub = await ask([], { messages: [probe, { role: "user", content }] });
      expect(sub).toMatchObject({ stop_reason: "end_turn", content: [{ text: subagentDone }] });
    }
    const call = [{ type: "tool_use", id: "a1", name: "Agent", input: { prompt: subagentPrompt } }];
    expect((await ask([], { messages: [probe, { role: "assistant", content: call }] })).stop_reason).toBe("tool_use");
  });

  test("Agent の結果は、走り切ったか断られたものだけを数える", async () => {
    const a = fakeApi({ key, marks: [], steps: [["a1", "a2", "a3"].map((id) => ({ id, name: "Agent", input: {} }))] });
    const results = [
      { tool_use_id: "a1", content: [{ type: "text", text: subagentDone }] },
      { tool_use_id: "a2", content: "見つからない", is_error: true },
      { tool_use_id: "a3", content: "裏で起動した" },
    ].map((r) => ({ type: "tool_result", ...r }));
    await a.handle(post(JSON.stringify({ messages: [{ role: "user", content: results }] })));
    expect([...a.seen().results]).toEqual(["a1", "a2"]);
  });

  test("stream なら SSE で返し、届いた tool_result を覚える", async () => {
    const a = api();
    const events = await stream(a, "t1");
    const block = ["content_block_start", "content_block_delta", "content_block_stop"];
    expect(events.map((e) => e.type)).toEqual(["message_start", ...block, ...block, "message_delta", "message_stop"]);
    expect(events.flatMap((e) => (e.index === undefined ? [] : [e.index]))).toEqual([0, 0, 0, 1, 1, 1]);
    expect(events.flatMap((e) => (e.content_block ? [e.content_block] : []))).toEqual([
      { type: "tool_use", id: "t2", name: "Skill", input: {} },
      { type: "tool_use", id: "t3", name: "Skill", input: {} },
    ]);
    const inputs = events.flatMap((e) => (e.delta?.partial_json ? [JSON.parse(e.delta.partial_json) as object] : []));
    expect(inputs).toEqual([{ skill: "a" }, { skill: "b" }]);
    expect(events.at(-2)?.delta?.stop_reason).toBe("tool_use");
    const messages = ["t1", "t2", "t3"].map((id) => ({ content: [{ type: "tool_result", tool_use_id: id }] }));
    const last = await a.handle(post(JSON.stringify({ stream: true, messages })));
    expect(await last.text()).toContain('"stop_reason":"end_turn"');
    expect([...a.seen().results].sort()).toEqual(["t1", "t2", "t3"]);
    const count = await a.handle(post("{}", {}, "/v1/messages/count_tokens"));
    expect(await count.json()).toEqual({ input_tokens: 1 });
    expect(a.seen().requests).toBe(2);
  });
});
