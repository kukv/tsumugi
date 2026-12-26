import { describe, expect, test } from "bun:test";
import * as timeline from "../timeline/timeline";
import * as agent from "./agent";

describe("TestStatusNext", () => {
  const { statusIdle, statusStarting, statusWorking, statusWaiting, statusStopped } = agent;
  const tests: [string, agent.Status, timeline.Kind, boolean, agent.Status][] = [
    ["idle + message", statusIdle, timeline.kindMessage, false, statusWorking],
    ["starting + tool_use", statusStarting, timeline.kindToolUse, false, statusWorking],
    ["working + tool_result", statusWorking, timeline.kindToolResult, false, statusWorking],
    ["working + permission_request", statusWorking, timeline.kindPermission, false, statusWaiting],
    ["waiting + permission_resolved", statusWaiting, timeline.kindPermissionResolved, false, statusWorking],
    ["working + turn_end", statusWorking, timeline.kindTurnEnd, false, statusIdle],
    ["working + session", statusWorking, timeline.kindSession, false, statusWorking],
    ["starting + session", statusStarting, timeline.kindSession, false, statusStarting],
    ["working + error", statusWorking, timeline.kindError, false, statusWorking],
    ["stopped + message", statusStopped, timeline.kindMessage, false, statusStopped],
    [
      "waiting + permission_resolved, ほかに待ちあり",
      statusWaiting,
      timeline.kindPermissionResolved,
      true,
      statusWaiting,
    ],
    ["waiting + tool_result, ほかに待ちあり", statusWaiting, timeline.kindToolResult, true, statusWaiting],
    ["waiting + turn_end, ほかに待ちあり", statusWaiting, timeline.kindTurnEnd, true, statusWaiting],
    ["stopped + message, ほかに待ちあり", statusStopped, timeline.kindMessage, true, statusStopped],
  ];
  for (const [name, from, kind, pending, want] of tests) {
    test(name, () => {
      expect(agent.next(from, kind, pending)).toBe(want);
    });
  }
});
