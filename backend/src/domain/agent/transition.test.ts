import { describe, expect, test } from "bun:test";
import * as timeline from "../timeline/timeline";
import * as agent from "./agent";

describe("TestStatusNext", () => {
  const tests: [string, agent.Status, timeline.Kind, boolean, agent.Status][] = [
    ["idle + message", "idle", "message", false, "working"],
    ["starting + tool_use", "starting", "tool_use", false, "working"],
    ["working + tool_result", "working", "tool_result", false, "working"],
    ["working + permission_request", "working", "permission_request", false, "waiting"],
    ["waiting + permission_resolved", "waiting", "permission_resolved", false, "working"],
    ["working + turn_end", "working", "turn_end", false, "idle"],
    ["working + session", "working", "session", false, "working"],
    ["starting + session", "starting", "session", false, "starting"],
    ["working + error", "working", "error", false, "working"],
    ["stopped + message", "stopped", "message", false, "stopped"],
    ["waiting + permission_resolved, ほかに待ちあり", "waiting", "permission_resolved", true, "waiting"],
    ["waiting + tool_result, ほかに待ちあり", "waiting", "tool_result", true, "waiting"],
    ["waiting + turn_end, ほかに待ちあり", "waiting", "turn_end", true, "waiting"],
    ["stopped + message, ほかに待ちあり", "stopped", "message", true, "stopped"],
  ];
  for (const [name, from, kind, pending, want] of tests) {
    test(name, () => {
      expect(agent.next(from, kind, pending)).toBe(want);
    });
  }
});
