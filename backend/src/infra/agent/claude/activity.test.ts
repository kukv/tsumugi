import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, test } from "bun:test";
import { ActivityTracker } from "./activity";

const use = (id: string, name: string, input: unknown, parent: string | null = null) => ({
  type: "assistant",
  parent_tool_use_id: parent,
  message: { content: [{ type: "tool_use", id, name, input }] },
});
const result = (id: string) => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, content: "" }] },
});
const started = (taskID: string, toolUseID: string) => ({
  type: "system",
  subtype: "task_started",
  task_id: taskID,
  tool_use_id: toolUseID,
});
const background = (...tasks: unknown[]) => ({ type: "system", subtype: "background_tasks_changed", tasks });
const turnEnd = { type: "result", subtype: "success" };

function track(...msgs: unknown[]): ActivityTracker {
  const t = new ActivityTracker();
  for (const m of msgs) t.observe(m as SDKMessage);
  return t;
}
const ids = (t: ActivityTracker) => t.list().map((a) => a.id);

const bash = use("t1", "Bash", { command: "bun test", description: "テスト" });
const agent = use("a1", "Agent", { description: "調査", prompt: "…", subagent_type: "Explore" });

describe("ActivityTracker", () => {
  test("シェルとサブエージェントの呼び出しを結果が届くまで数え、ほかの道具は数えない", () => {
    const t = track(bash, agent, use("r1", "Read", { file_path: "/a" }));
    expect(t.list()).toEqual([
      { id: "t1", kind: "job", description: "テスト", detail: "bun test", background: false },
      { id: "a1", kind: "subagent", description: "調査", detail: "Explore", background: false },
    ]);
    t.observe(result("t1") as unknown as SDKMessage);
    expect(ids(t)).toEqual(["a1"]);
  });

  test("説明の無いシェルは、コマンドを説明にする", () => {
    expect(track(use("t1", "Bash", { command: "ls" })).list()[0]?.description).toBe("ls");
  });

  test("許可確認を待っているあいだは数えない", () => {
    const t = track(bash);
    t.wait("t1");
    expect(ids(t)).toEqual([]);
    t.resume("t1");
    expect(ids(t)).toEqual(["t1"]);
  });

  test("裏で動いているものは届いた一覧で置き換え、ターンが終わっても残す。作業でないものは除く", () => {
    const t = track(
      bash,
      started("s1", "t1"),
      result("t1"),
      background(
        { task_id: "s1", task_type: "local_bash", description: "テスト" },
        { task_id: "g1", task_type: "local_agent", subagent_type: "Explore", description: "調査" },
        { task_id: "w1", task_type: "local_bash", description: "見張り", ambient: true },
      ),
      turnEnd,
    );
    expect(t.list()).toEqual([
      { id: "s1", kind: "job", description: "テスト", detail: "bun test", background: true },
      { id: "g1", kind: "subagent", description: "調査", detail: "Explore", background: true },
    ]);
    t.observe(background() as unknown as SDKMessage);
    expect(t.list()).toEqual([]);
  });

  test("裏に回したものを、道具の結果が届く前でも二重に数えない", () => {
    const t = track(
      bash,
      started("s1", "t1"),
      background({ task_id: "s1", task_type: "local_bash", description: "テスト" }),
    );
    expect(ids(t)).toEqual(["s1"]);
  });

  test("中断で結果の届かなかった呼び出しは、中のシェルごとターンの終わりに外す", () => {
    expect(ids(track(bash, agent, use("t2", "Bash", { command: "ls" }, "a1"), turnEnd))).toEqual([]);
  });

  test("裏のサブエージェントのシェルはターンが終わっても残し、サブエージェントが終わったら外す", () => {
    const t = track(
      agent,
      started("g1", "a1"),
      result("a1"),
      background({ task_id: "g1", task_type: "local_agent", description: "調査" }),
      use("t2", "Bash", { command: "ls" }, "a1"),
      turnEnd,
    );
    expect(ids(t)).toEqual(["t2", "g1"]);
    t.observe(background() as unknown as SDKMessage);
    expect(ids(t)).toEqual([]);
  });

  test("型の違う項目は読み飛ばし、投げない", () => {
    expect(ids(track(null, use("", "Bash", null), background(null, { task_id: 1 }), { type: "system" }))).toEqual([]);
  });
});
