import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type * as timeline from "../../../domain/timeline/timeline";
import { arr, type Obj, obj, str } from "./json";
import { appliedOf, approvalOf, commandOf, contextOf, modelsOf, Transcript, turnEnd } from "./protocol";
import { wrapCommand } from "./shell";

// 記録した知らせ(シェル、フックが断ったシェル、パッチ、ws_msg の 4 つのターン)を順に流して、出た記録を返す。
function replay(name: string): timeline.Event[] {
  const rows = arr(JSON.parse(readFileSync(path.join(import.meta.dir, "testdata", `${name}.json`), "utf8"))).map(obj);
  const t = new Transcript();
  return rows.flatMap((r) => {
    const p = obj(r["params"]);
    const turnID = str(p["turnId"]);
    switch (r["method"]) {
      case "item/started":
        return t.started(turnID, obj(p["item"]));
      case "item/completed":
        return t.completed(turnID, obj(p["item"]));
      case "turn/completed":
        return [turnEnd(str(p["threadId"]), obj(p["turn"]))];
    }
    return [];
  });
}

// 時刻と ID を除いた、記録の中身。
function shape(ev: timeline.Event): unknown {
  switch (ev.kind) {
    case "tool_use":
      return [ev.toolName, ev.input];
    case "tool_result":
      return ["result", ev.isError];
    case "message":
      return [ev.role, ev.text];
    case "turn_end":
      return ["end", ev.isError, ev.text];
    default:
      return ev.kind;
  }
}

function completed(item: Obj, t = new Transcript()): timeline.Event[] {
  return t.completed("t1", item);
}

describe("記録した知らせ", () => {
  // 道具を exec から呼ぶモデルと、じかに呼ぶモデル
  for (const name of ["gpt-6.2-sol", "gpt-5.5"]) {
    test(`${name} の 4 つのターンが、同じ形の記録になる`, () => {
      const change = { path: "/work/wt/patch-allow.txt", kind: { type: "add" }, diff: "x\n" };
      expect(replay(name).map(shape)).toEqual([
        ["Bash", { command: "echo x > shell-allow.txt" }],
        ["result", false],
        ["assistant", "done"],
        ["end", false, ""],
        // フックが断った道具は、知らせが来ないので残らない
        ["assistant", "done"],
        ["end", false, ""],
        ["apply_patch", { file_path: "/work/wt/patch-allow.txt", changes: [change] }],
        ["result", false],
        ["assistant", "done"],
        ["end", false, ""],
        ["mcp__tsumugi__ws_msg", { to: "lead" }],
        ["result", false],
        ["assistant", "done"],
        ["end", false, ""],
      ]);
    });
  }

  test("呼び出しと結果は同じ ID で、messageID はターンと作業の ID", () => {
    const [use, result] = replay("gpt-5.5");
    expect(use).toMatchObject({ toolUseID: "call_shell-allow" });
    expect(result).toMatchObject({ toolUseID: "call_shell-allow" });
    expect(str(obj(use)["messageID"])).toMatch(/^[0-9a-f-]{36}:call_shell-allow$/);
  });
});

describe("Transcript", () => {
  test("読んだ発言の ID を、そのターンの後の記録に付ける。次のターンには持ち越さない", () => {
    const t = new Transcript();
    t.sent("c1", "r1");
    const say = (turn: string, id: string) => t.completed(turn, { type: "agentMessage", id, text: id })[0];
    t.completed("t1", { type: "userMessage", id: "u1", clientId: "c1" });
    expect(say("t1", "a1")).toMatchObject({ messageID: "t1:a1", replyTo: ["r1"] });
    t.completed("t1", { type: "userMessage", id: "u2", clientId: "c2" });
    expect(say("t1", "a2")).toMatchObject({ replyTo: ["r1", "c2"] });
    expect(say("t2", "a3")).not.toHaveProperty("replyTo");
  });

  test("始まりの届かなかった道具は、終わりで呼び出しも残す", () => {
    const evs = completed({ type: "commandExecution", id: "c", command: "ls", status: "completed", exitCode: 0 });
    expect(evs.map((e) => e.kind)).toEqual(["tool_use", "tool_result"]);
  });

  test("検索は、語の分かる終わりで残す", () => {
    const t = new Transcript();
    expect(t.started("t1", { type: "webSearch", id: "w", query: "" })).toEqual([]);
    expect(t.completed("t1", { type: "webSearch", id: "w", query: "bun" })[0]).toMatchObject({
      toolName: "WebSearch",
      input: { query: "bun" },
    });
  });

  test("圧縮は compacted、考え中は残さない", () => {
    expect(completed({ type: "contextCompaction", id: "c" }).map((e) => e.kind)).toEqual(["compacted"]);
    expect(completed({ type: "reasoning", id: "r" })).toEqual([]);
  });

  const failures: [string, Obj, string][] = [
    ["0 でない終了", { type: "commandExecution", status: "failed", exitCode: 2, aggregatedOutput: "ng" }, "ng"],
    ["出力の無い失敗", { type: "commandExecution", status: "failed", exitCode: 2 }, "終了コード 2"],
    ["断られたコマンド", { type: "commandExecution", status: "declined" }, "拒否されました"],
    ["断られたパッチ", { type: "fileChange", status: "declined", changes: [] }, "拒否されました"],
    [
      "道具の失敗",
      { type: "dynamicToolCall", tool: "ws_msg", status: "completed", success: false, contentItems: [{ text: "x" }] },
      "x",
    ],
    ["MCP の失敗", { type: "mcpToolCall", server: "s", tool: "t", status: "failed", error: { message: "e" } }, "e"],
  ];
  for (const [name, item, output] of failures) {
    test(`${name}はエラーの結果になる`, () => {
      expect(completed({ id: "x", ...item })[1]).toMatchObject({ isError: true, output });
    });
  }
});

describe("turnEnd", () => {
  test("失敗は理由つきのエラー、中断はエラーにしない", () => {
    expect(turnEnd("th", { status: "failed", error: { message: "上限" } })).toMatchObject({
      isError: true,
      text: "上限",
    });
    expect(turnEnd("th", { status: "interrupted", error: null })).toMatchObject({ isError: false, text: "" });
  });
});

describe("commandOf", () => {
  const cases: [string, string][] = [
    ["/bin/zsh -lc 'echo x > a.txt'", "echo x > a.txt"],
    ["/bin/zsh -lc ls", "ls"],
    [String.raw`/bin/bash -lc "echo \"a\" \$HOME"`, 'echo "a" $HOME'],
    [`/bin/zsh -lc 'echo '"'"'a'"'"''`, "echo 'a'"],
    ["git status", "git status"],
    ["/bin/zsh -lc 'a' b", "/bin/zsh -lc 'a' b"],
  ];
  for (const [raw, want] of cases) test(raw, () => expect(commandOf(raw)).toBe(want));

  test("守りが Git Bash 用に包んだものを戻す", () => {
    const wrapped = wrapCommand(String.raw`C:\Git\bin\bash.exe`, "git status") ?? "";
    expect(commandOf(`powershell.exe -Command ${wrapped}`)).toBe("git status");
  });
});

describe("approvalOf", () => {
  function approval(method: string, params: Obj, item: Obj = {}) {
    const a = approvalOf(method, params, item);
    if (a === undefined || "reply" in a) throw new Error("許可確認にならない");
    return a;
  }

  test("シェルは、その 1 回だけ許す", () => {
    const a = approval("item/commandExecution/requestApproval", {
      command: "/bin/zsh -lc 'git push'",
      reason: "外に出る",
      networkApprovalContext: { host: "github.com" },
    });
    expect(a.toolName).toBe("Bash");
    expect(a.input).toEqual({ command: "git push", host: "github.com", reason: "外に出る" });
    expect([a.answer(true, {}), a.answer(false, {})]).toEqual([{ decision: "accept" }, { decision: "decline" }]);
  });

  test("パッチには、先に届いた変更の中身を添える", () => {
    const changes = [{ path: "/a" }, { path: "/b" }];
    expect(approval("item/fileChange/requestApproval", { reason: null }, { changes }).input).toEqual({
      file_path: "/a, /b",
      changes,
    });
  });

  test("権限の追加は、求められたものだけをそのターンに渡す", () => {
    const a = approval("item/permissions/requestApproval", {
      permissions: { network: { enabled: true }, fileSystem: null },
    });
    expect(a.answer(true, {})).toEqual({ permissions: { network: { enabled: true } }, scope: "turn" });
    expect(a.answer(false, {})).toEqual({ permissions: {}, scope: "turn" });
  });

  test("質問は AskUserQuestion の形にし、答えを質問の ID に戻す", () => {
    const a = approval("item/tool/requestUserInput", {
      questions: [
        { id: "q1", header: "色", question: "どの色?", options: [{ label: "赤", description: "r" }] },
        { id: "q2", header: "形", question: "どの形?", options: null },
      ],
    });
    expect(a.toolName).toBe("AskUserQuestion");
    expect(a.input).toEqual({
      questions: [
        { question: "どの色?", header: "色", multiSelect: false, options: [{ label: "赤", description: "r" }] },
        { question: "どの形?", header: "形", multiSelect: false, options: [] },
      ],
    });
    expect(a.answer(true, { answers: { "どの色?": "赤" } })).toEqual({ answers: { q1: { answers: ["赤"] } } });
    expect(a.answer(false, {})).toEqual({ answers: {} });
  });

  test("秘密の値を聞く質問には、聞かずに答え無しを返す", () => {
    const params = { questions: [{ id: "q", question: "鍵は?", isSecret: true }] };
    expect(approvalOf("item/tool/requestUserInput", params, {})).toEqual({ reply: { answers: {} } });
  });

  test("MCP の確認は、入力の要らないものだけを聞く", () => {
    const method = "mcpServer/elicitation/request";
    const form = (properties: Obj) => ({
      mode: "form",
      serverName: "s",
      message: "よいか",
      requestedSchema: { properties },
    });
    expect(approval(method, form({})).answer(true, {})).toEqual({ action: "accept", content: {}, _meta: null });
    const decline = { reply: { action: "decline", content: null, _meta: null } };
    expect(approvalOf(method, form({ name: { type: "string" } }), {})).toEqual(decline);
    expect(approvalOf(method, { mode: "url" }, {})).toEqual(decline);
  });

  test("許可確認でない要求は undefined", () => {
    expect(approvalOf("account/chatgptAuthTokens/refresh", {}, {})).toBeUndefined();
  });
});

describe("modelsOf と appliedOf", () => {
  const rows = [
    {
      model: "gpt-6.2-sol",
      displayName: "GPT-6.2 Sol",
      isDefault: true,
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: ["low", "medium", "ultra", "persistent"].map((reasoningEffort) => ({
        reasoningEffort,
      })),
    },
    { model: "hidden", hidden: true },
    { model: "悪い 名前" },
  ];

  test("隠れたモデルと、知らない段階と、使えない名前を捨てる", () => {
    const list = modelsOf(rows);
    expect(list.map((m) => [m.model.id.toString(), m.model.name, m.model.efforts])).toEqual([
      ["gpt-6.2-sol", "GPT-6.2 Sol", ["low", "medium"]],
    ]);
  });

  test("エフォートを選んでいなければ、モデルの初期の段階", () => {
    const list = modelsOf(rows);
    expect(appliedOf("gpt-6.2-sol", null, list)).toEqual({ name: "GPT-6.2 Sol", effort: "medium" });
    expect(appliedOf("gpt-6.2-sol", "high", list)).toEqual({ name: "GPT-6.2 Sol", effort: "high" });
    expect(appliedOf("gpt-6.2-sol", "ultra", list)).toEqual({ name: "GPT-6.2 Sol", effort: "" });
    expect(appliedOf("知らない", null, list)).toEqual({ name: "知らない", effort: "" });
    expect(appliedOf("", null, list)).toBeUndefined();
  });
});

describe("contextOf", () => {
  test("最後の要求の大きさを、上限と比べる", () => {
    const tokenUsage = { total: { totalTokens: 900 }, last: { totalTokens: 50 }, modelContextWindow: 200 };
    expect(contextOf({ tokenUsage })).toMatchObject({ percent: 25, tokens: 50, maxTokens: 200 });
  });

  test("上限が無ければ undefined", () => {
    expect(contextOf({ tokenUsage: { last: { totalTokens: 1 }, modelContextWindow: null } })).toBeUndefined();
  });
});
