import type { SDKMessage, SlashCommand } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as command from "../../../domain/command/command";
import { quote } from "../../../domain/errors";
import * as model from "../../../domain/model/model";
import * as timeline from "../../../domain/timeline/timeline";
import { commandsOf, eventsOf, ReplyTracker, permissionExpired, permissionRequest, modelsOf } from "./protocol";

const testdata = path.join(import.meta.dir, "testdata");

// 録画の行を JSON として読み、SDK のメッセージとして渡す(SDK は CLI の行をそのまま object にする)。
function parse(line: string): timeline.Event[] {
  return eventsOf(JSON.parse(line) as SDKMessage);
}

// 時刻がゼロ値でないか。
function hasAt(ev: timeline.Event): boolean {
  return ev.at.getTime() !== new Date("0001-01-01T00:00:00Z").getTime();
}

describe("TestParseLineInit", () => {
  test("ParseLineInit", () => {
    const raw = readFileSync(
      path.join(import.meta.dir, "../../../../../docs/fixtures/claude-2.1.353-init.json"),
      "utf8",
    );
    const evs = parse(raw);
    expect(evs.length).toBe(1);
    const [ev] = evs;
    expect(timeline.isSession(ev.kind)).toBe(true);
    expect(ev.sessionID).toBe("00000000-0000-0000-0000-000000000000");
    expect(hasAt(ev)).toBe(true);
  });
});

describe("TestParseLineAssistant", () => {
  test("ParseLineAssistant", () => {
    const evs = parse(
      `{"type":"assistant","message":{"content":[{"type":"text","text":"やります"},{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"ls"}}]}}`,
    );
    expect(evs.length).toBe(2);
    expect(timeline.isMessage(evs[0].kind)).toBe(true);
    expect(timeline.isAssistant(evs[0].role)).toBe(true);
    expect(evs[0].text).toBe("やります");
    expect(timeline.isToolUse(evs[1].kind)).toBe(true);
    expect(evs[1].toolUseID).toBe("toolu_1");
    expect(evs[1].toolName).toBe("Bash");
    expect(evs[1].input).toEqual({ command: "ls" });
  });
});

describe("TestParseLineToolResult", () => {
  const cases = [
    {
      name: "string",
      line: `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}`,
      out: "ok",
      isErr: false,
    },
    {
      name: "array",
      line: `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"a"},{"type":"image"},{"type":"text","text":"b"}]}]}}`,
      out: "ab",
      isErr: false,
    },
    {
      name: "error",
      line: `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"boom","is_error":true}]}}`,
      out: "boom",
      isErr: true,
    },
  ];
  for (const c of cases) {
    test(c.name, () => {
      const evs = parse(c.line);
      expect(evs.length).toBe(1);
      expect(timeline.isToolResult(evs[0].kind)).toBe(true);
      expect(evs[0].toolUseID).toBe("t1");
      expect(evs[0].output).toBe(c.out);
      expect(evs[0].isError).toBe(c.isErr);
    });
  }
  // 利用者の発言(content が文字列)は記録にしない
  test("ParseLineToolResult", () => {
    expect(parse(`{"type":"user","message":{"content":"こんにちは"}}`)).toEqual([]);
  });
});

describe("TestParseLinePermission", () => {
  test("ParseLinePermission", () => {
    const ev = permissionRequest("Bash", { command: "touch x" }, { requestId: "r1", toolUseID: "toolu_1" });
    expect(timeline.isPermission(ev.kind)).toBe(true);
    expect(ev.requestID).toBe("r1");
    expect(ev.toolName).toBe("Bash");
    expect(ev.input).toEqual({ command: "touch x" });
    expect(hasAt(ev)).toBe(true);
  });
});

// CLI が確認を取り下げた(canUseTool の signal が abort された)ときは、無効になった確認の結果にする。
describe("TestParseLinePermissionCancelled", () => {
  test("ParseLinePermissionCancelled", () => {
    const ev = permissionExpired("r1");
    expect(timeline.isPermissionResolved(ev.kind)).toBe(true);
    expect(ev.requestID).toBe("r1");
    expect(timeline.isExpired(ev.outcome)).toBe(true);
    expect(hasAt(ev)).toBe(true);
  });
});

// AskUserQuestion も canUseTool として届く。入力は質問の形のまま(答えの組み立ては domain が行う)。
describe("TestParseLineAskUserQuestion", () => {
  test("ParseLineAskUserQuestion", () => {
    const input = JSON.parse(
      `{"questions":[{"question":"push してよいですか？","header":"push と PR","multiSelect":false,"options":[{"label":"push する","description":"origin に送る"},{"label":"やめる","description":"手元に残す"}]}]}`,
    ) as Record<string, unknown>;
    const ev = permissionRequest("AskUserQuestion", input, { requestId: "q1", toolUseID: "toolu_q" });
    expect(timeline.isPermission(ev.kind)).toBe(true);
    expect(ev.requestID).toBe("q1");
    expect(ev.toolName).toBe("AskUserQuestion");
    expect(ev.input).toEqual(input);
    const qs = timeline.parseQuestions(ev.toolName, ev.input);
    expect(qs.ok).toBe(true);
    if (!qs.ok) throw new Error("質問として読めるはず");
    expect(qs.value.length).toBe(1);
    expect(qs.value[0].options.length).toBe(2);
  });
});

describe("TestParseLineResult", () => {
  test("ParseLineResult", () => {
    const evs = parse(`{"type":"result","subtype":"success","is_error":true,"result":"失敗","session_id":"s9"}`);
    expect(evs.length).toBe(1);
    expect(timeline.isTurnEnd(evs[0].kind)).toBe(true);
    expect(evs[0].sessionID).toBe("s9");
    expect(evs[0].isError).toBe(true);
    expect(evs[0].text).toBe("失敗");
  });
});

describe("TestParseLineUnknownIsIgnored", () => {
  for (const line of [`{"type":"brand_new"}`, `{"type":"system","subtype":"x"}`]) {
    test(quote(line), () => {
      expect(parse(line)).toEqual([]);
    });
  }
});

describe("TestParseLineLenient", () => {
  for (const line of [
    `{"type":"new_thing","request":"x"}`,
    `{"type":"new_thing","result":{}}`,
    `[]`,
    `42`,
    `{"type":1}`,
  ]) {
    test(quote(line), () => {
      expect(parse(line)).toEqual([]);
    });
  }
  // SDK の object でも、型の違う項目は項目ごとに読み飛ばし、投げない
  for (const line of [
    `null`,
    `"x"`,
    `{"type":"result","subtype":5,"result":"x"}`,
    `{"type":"assistant"}`,
    `{"type":"assistant","message":"x"}`,
    `{"type":"user","message":{"content":[1,null,"x"]}}`,
  ]) {
    test(`${quote(line)} は記録にしない`, () => {
      expect(parse(line)).toEqual([]);
    });
  }
  test("型の違う項目はゼロ値で読む", () => {
    const evs = parse(
      `{"type":"assistant","message":{"content":[{"type":"text","text":5},{"type":"tool_use","id":1,"name":"Bash"}]}}`,
    );
    expect(evs.length).toBe(2);
    expect(evs[0].text).toBe("");
    expect(evs[1].toolUseID).toBe("");
    expect(evs[1].toolName).toBe("Bash");
    expect(evs[1].input).toBeNull();
    const res = parse(`{"type":"result","is_error":"yes","result":7,"session_id":["s"],"errors":["a",1,"b"]}`);
    expect(res.length).toBe(1);
    expect(res[0].isError).toBe(false);
    expect(res[0].text).toBe("");
    expect(res[0].sessionID).toBe("");
    const tr = parse(
      `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":3},"x",{"type":"text","text":"b"}],"is_error":1}]}}`,
    );
    expect(tr.length).toBe(1);
    expect(tr[0].output).toBe("b");
    expect(tr[0].isError).toBe(false);
  });
});

// 消えたセッションを resume したときの出力(Claude Code 2.1.356)。
describe("TestParseLineSessionLost", () => {
  test("ParseLineSessionLost", () => {
    const evs = parse(
      `{"type":"result","subtype":"error_during_execution","is_error":true,"session_id":"s9","errors":["No conversation found with session ID: s9"],"startup_failure_reason":"resume_target_not_found"}`,
    );
    expect(evs.length).toBe(1);
    expect(timeline.isSessionLost(evs[0].kind)).toBe(true);
  });
});

// 戻り先の記録が無いときも、消えたセッションと同じに扱う。
describe("TestParseLineResumePointLost", () => {
  test("ParseLineResumePointLost", () => {
    const evs = parse(
      `{"type":"result","subtype":"error_during_execution","is_error":true,"session_id":"s9","errors":["No message found with message.uuid of: a1"]}`,
    );
    expect(evs.map((ev) => ev.kind)).toEqual([timeline.kindSessionLost]);
  });
});

// 戻り先に使う uuid。サブエージェントのものは会話の本筋に無いので、残さない。
describe("TestParseLineMessageID", () => {
  const lines = (extra: string) => [
    `{"type":"assistant",${extra}"message":{"content":[{"type":"text","text":"a"},{"type":"tool_use","id":"t1","name":"Bash","input":{}}]}}`,
    `{"type":"user",${extra}"message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}`,
  ];
  const ids = (extra: string) => lines(extra).flatMap((l) => parse(l).map((ev) => ev.messageID));
  test("ParseLineMessageID", () => {
    expect(ids(`"uuid":"u1","parent_tool_use_id":null,`)).toEqual(["u1", "u1", "u1"]);
    expect(ids(`"uuid":"u1","parent_tool_use_id":"t0",`)).toEqual(["", "", ""]);
    expect(ids("")).toEqual(["", "", ""]);
  });
});

// 1 つの応答は文や道具ごとに分かれて届くので、同じ応答かを message.id で見分ける。道具の結果と、サブエージェントのものには残さない。
describe("TestParseLineResponseID", () => {
  const ids = (parent: string) =>
    [
      `{"type":"assistant","uuid":"u1","parent_tool_use_id":${parent},"message":{"id":"msg_1","content":[{"type":"text","text":"a"}]}}`,
      `{"type":"assistant","uuid":"u2","parent_tool_use_id":${parent},"message":{"id":"msg_1","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{}}]}}`,
      `{"type":"user","uuid":"u3","parent_tool_use_id":${parent},"message":{"id":"msg_1","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}`,
    ].flatMap((l) => parse(l).map((ev) => ev.responseID));
  test("ParseLineResponseID", () => {
    expect(ids("null")).toEqual(["msg_1", "msg_1", ""]);
    expect(ids(`"t0"`)).toEqual(["", "", ""]);
  });
});

// 圧縮は、/compact でも自動でも compact_boundary で届く。失敗したときは届かない。サブエージェントの圧縮は、会話の圧縮ではない。
describe("TestParseLineCompacted", () => {
  const kinds = (l: string) => parse(l).map((ev) => ev.kind);
  test("ParseLineCompacted", () => {
    for (const trigger of ["manual", "auto"]) {
      const meta = `"compact_metadata":{"trigger":"${trigger}","pre_tokens":100},"uuid":"u1","session_id":"s1"`;
      expect(kinds(`{"type":"system","subtype":"compact_boundary",${meta}}`)).toEqual([timeline.kindCompacted]);
      expect(kinds(`{"type":"system","subtype":"compact_boundary","parent_tool_use_id":"t0",${meta}}`)).toEqual([]);
    }
    expect(kinds(`{"type":"system","subtype":"status","status":"compacting"}`)).toEqual([]);
    expect(kinds(`{"type":"system","subtype":"status","status":null,"compact_result":"failed"}`)).toEqual([]);
  });
});

// クリアは、/clear でも別名の /reset と /new でも conversation_reset で届く。きっかけが書かれていなくても、会話は捨てられている。
describe("TestParseLineCleared", () => {
  test("ParseLineCleared", () => {
    const ids = `"new_conversation_id":"c2","uuid":"c2","session_id":"s1"`;
    for (const l of [
      `{"type":"conversation_reset","trigger":"clear","user_message_uuid":"u1",${ids}}`,
      `{"type":"conversation_reset",${ids}}`,
    ]) {
      expect(parse(l).map((ev) => ev.kind)).toEqual([timeline.kindCleared]);
    }
  });
});

// result の無いエラーは、errors を理由にする(空のエラーを画面に出さない)。
describe("TestParseLineResultErrors", () => {
  test("ParseLineResultErrors", () => {
    const evs = parse(`{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["a","b"]}`);
    expect(evs.length).toBe(1);
    expect(timeline.isTurnEnd(evs[0].kind)).toBe(true);
    expect(evs[0].isError).toBe(true);
    expect(evs[0].text).toBe("a\nb");
  });
});

// testdata/initialize.json から読めるはずの一覧(名前が空の項目は落ちる)。
const wantInitCommands = [
  new command.Command({
    name: "compact",
    description: "Clear conversation history but keep a summary in context",
    argumentHint: "<optional custom summarization instructions>",
  }),
  new command.Command({ name: "review-skill", description: "Review the current change", argumentHint: "" }),
  new command.Command({ name: "tsumugi:agent-rules", description: "エージェントの進め方", argumentHint: "" }),
];

// initialize の返事の commands(SDK の supportedCommands が返すもの)。
function initializeCommands(): SlashCommand[] {
  const raw = JSON.parse(readFileSync(path.join(testdata, "initialize.json"), "utf8")) as {
    response: { response: { commands: SlashCommand[] } };
  };
  return raw.response.response.commands;
}

describe("TestParseInitialize", () => {
  test("ParseInitialize", () => {
    expect(commandsOf(initializeCommands())).toEqual(wantInitCommands);
  });
});

// initialize の返事は SDK が見分けるので、ここでは一覧の中の読めない項目を捨てることを見る。
describe("TestParseInitializeIgnoresOthers", () => {
  const cases: { name: string; cmds: unknown }[] = [
    { name: "空の一覧", cmds: [] },
    { name: "配列でない", cmds: { name: "compact" } },
    { name: "オブジェクトでない項目", cmds: [null, 1, "compact", ["compact"]] },
    { name: "名前が文字列でない", cmds: [{ name: 1, description: "x", argumentHint: "" }] },
    { name: "名前が空", cmds: [{ name: "", description: "x", argumentHint: "" }] },
  ];
  for (const c of cases) {
    test(c.name, () => {
      expect(commandsOf(c.cmds as SlashCommand[])).toEqual([]);
    });
  }
  test("説明の末尾が出どころと合わなければ落とさない", () => {
    const got = commandsOf([
      { name: "a", description: "説明", argumentHint: 3, descriptionEnding: " (user)" } as unknown as SlashCommand,
    ]);
    expect(got).toEqual([new command.Command({ name: "a", description: "説明", argumentHint: "" })]);
  });
});

describe("録画", () => {
  // 録画の行のどれを渡しても投げない(control の行は SDK が読むので記録にならない)
  for (const file of ["chat.jsonl", "permission.jsonl", "interrupt.jsonl", "hook-deny.jsonl"]) {
    test(file, () => {
      const lines = readFileSync(path.join(testdata, file), "utf8")
        .split("\n")
        .filter((l) => l !== "");
      const kinds = lines.flatMap((l) => parse(l).map((e) => e.kind));
      expect(kinds).toContain(timeline.kindSession);
      expect(kinds).toContain(timeline.kindTurnEnd);
      for (const l of lines) {
        const type = (JSON.parse(l) as { type: unknown }).type;
        if (type === "control_request" || type === "control_response" || type === "control_cancel_request")
          expect(parse(l)).toEqual([]);
      }
    });
  }
});

describe("modelsOf", () => {
  test("対応する段階だけを低い順に残し、名前が使えない項目を捨てる", () => {
    const got = modelsOf([
      {
        value: "opus",
        displayName: "Opus",
        description: "",
        supportsEffort: true,
        supportedEffortLevels: ["max", "low"],
      },
      { value: "haiku", displayName: "", description: "", supportedEffortLevels: ["low"] },
      { value: "-x", displayName: "壊れた行", description: "" },
    ]);
    expect(got).toEqual([
      new model.Model({ id: model.newID("opus"), name: "Opus", efforts: ["low", "max"] }),
      new model.Model({ id: model.newID("haiku"), name: "haiku", efforts: [] }),
    ]);
  });
});

// 応答に、そのターンが読んだと claude が示した発言の ID を付ける
describe("TestReplyTracker", () => {
  const text = (over: Record<string, unknown> = {}) => ({
    type: "assistant",
    message: { content: [{ type: "text", text: "はい" }] },
    parent_tool_use_id: null,
    ...over,
  });
  const tool = { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] } };
  const thinking = { type: "assistant", message: { content: [{ type: "thinking", thinking: "" }] } };
  const user = { type: "user", message: { content: [] }, parent_tool_use_id: null };
  const init = { type: "system", subtype: "init", session_id: "s1" };
  const result = { type: "result", subtype: "success", result: "", session_id: "s1" };
  const stamp = { user_message_uuid: "b", user_message_uuids: ["a", "b"] };
  const tests: { name: string; msgs: unknown[]; want: string[][] }[] = [
    {
      name: "印のある応答と、続く応答",
      msgs: [init, text(stamp), text()],
      want: [
        ["a", "b"],
        ["a", "b"],
      ],
    },
    { name: "印が、記録にならない thinking だけに付く", msgs: [{ ...thinking, ...stamp }, text()], want: [["a", "b"]] },
    { name: "道具の呼び出しから始まるターン", msgs: [init, { ...tool, ...stamp }, user, tool], want: [["a", "b"], []] },
    {
      name: "thinking のあとの道具の呼び出し",
      msgs: [{ ...thinking, ...stamp }, tool, tool],
      want: [
        ["a", "b"],
        ["a", "b"],
      ],
    },
    { name: "一覧の無い版", msgs: [text({ user_message_uuid: "a" })], want: [["a"]] },
    { name: "印が無い", msgs: [init, text()], want: [[]] },
    {
      name: "道具の結果のあとは、ほかの発言も読んだかもしれない",
      msgs: [text(stamp), user, text()],
      want: [["a", "b"], []],
    },
    { name: "次のターンに持ち越さない", msgs: [text(stamp), result, text()], want: [["a", "b"], []] },
    { name: "サブエージェントの応答", msgs: [text(stamp), text({ parent_tool_use_id: "t" })], want: [["a", "b"], []] },
    { name: "API のエラー", msgs: [text({ ...stamp, error: "rate_limit" })], want: [[]] },
    { name: "壊れた印", msgs: [text({ user_message_uuids: ["a", 1] })], want: [[]] },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      const r = new ReplyTracker();
      const evs = tt.msgs.flatMap((m) => r.eventsOf(m as SDKMessage));
      const acts = evs.filter((ev) => timeline.isMessage(ev.kind) || timeline.isToolUse(ev.kind));
      expect(acts.map((ev) => ev.replyTo)).toEqual(tt.want);
    });
  }
  test("claude に渡した ID を、記録での発言の ID に直す", () => {
    const r = new ReplyTracker(new Map([["b", "U2"]]));
    expect(r.eventsOf(text(stamp) as unknown as SDKMessage).map((ev) => ev.replyTo)).toEqual([["a", "U2"]]);
  });
});
