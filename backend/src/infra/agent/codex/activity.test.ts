import { describe, expect, test } from "bun:test";
import { ActivityTracker } from "./activity";

const command = { type: "commandExecution", id: "c1", command: "/bin/zsh -lc 'sleep 9'" };

describe("ActivityTracker", () => {
  test("コマンドは、始まりから終わりまで数える", () => {
    const t = new ActivityTracker();
    t.started("main", command);
    expect(t.list()).toEqual([{ id: "c1", kind: "job", description: "sleep 9", detail: "sleep 9", background: false }]);
    t.completed(command);
    expect(t.list()).toEqual([]);
  });

  test("許可を待つあいだは数えない", () => {
    const t = new ActivityTracker();
    t.started("main", command);
    t.wait("c1");
    expect(t.list()).toEqual([]);
    t.resume("c1");
    expect(t.list()).toHaveLength(1);
  });

  test("ターンが終わっても残るコマンドは裏とみなし、一覧に無ければ外す", () => {
    const t = new ActivityTracker();
    t.started("main", command);
    t.started("main", { ...command, id: "c2" });
    t.turnEnded("main", true);
    expect(t.list().map((a) => a.background)).toEqual([true, true]);
    t.keepOnly(new Set(["c2"]));
    expect(t.list().map((a) => a.id)).toEqual(["c2"]);
  });

  test("サブエージェントはターンが動くあいだ名前つきで数え、終わると中のコマンドも外す", () => {
    const t = new ActivityTracker();
    t.completed({ type: "subAgentActivity", id: "s", agentThreadId: "sub", agentPath: "/root/survey" });
    t.turnStarted("sub", false);
    t.started("sub", command);
    expect(t.list().map((a) => [a.kind, a.description])).toEqual([
      ["subagent", "survey"],
      ["job", "sleep 9"],
    ]);
    t.turnEnded("sub", false);
    expect(t.list()).toEqual([]);
  });
});
