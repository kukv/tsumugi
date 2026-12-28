import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as timelinetest from "../../timelinetest/timelinetest";
import { Pending } from "./pending";

const a = agent.newID();
const b = agent.newID();

function ask(p: Pending, id: agent.ID, requestID: string): void {
  p.publish({
    type: "AgentEventAppended",
    agent: id,
    event: timelinetest.event({ kind: "permission_request", requestID, toolName: "Bash" }),
  });
}

function ids(p: Pending): string[] {
  return p.list().map((x) => `${x.agent.equals(a) ? "a" : "b"}:${x.event.requestID}`);
}

describe("Pending", () => {
  test("始めに渡した返事待ちも、答えと停止で外れる", () => {
    const before = new Pending();
    ask(before, a, "r1");
    ask(before, b, "r1");
    ask(before, b, "r2");

    const p = new Pending(before.list());
    // すでにある確認が届き直しても、増えない
    ask(p, a, "r1");
    expect(ids(p)).toEqual(["a:r1", "b:r1", "b:r2"]);
    p.publish({
      type: "AgentEventAppended",
      agent: a,
      event: timelinetest.event({ kind: "permission_resolved", requestID: "r1", outcome: "allow" }),
    });
    expect(ids(p)).toEqual(["b:r1", "b:r2"]);
    p.publish({ type: "AgentStatusChanged", agent: b, status: "stopped" });
    expect(ids(p)).toEqual([]);
    // 写しを渡した側は変わらない
    expect(ids(before)).toEqual(["a:r1", "b:r1", "b:r2"]);
  });
});
