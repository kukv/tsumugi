import { expect, test } from "vitest";
import { displayName, isLeadName, orchestratorLabel } from "./agentStatus";

test.each(["lead", "orchestrator"])("%s はリードの表示名になる", (name) => {
  expect(isLeadName(name)).toBe(true);
  expect(displayName(name)).toBe(orchestratorLabel);
});

test("ほかの名前はそのまま出す", () => {
  expect(isLeadName("aurora")).toBe(false);
  expect(displayName("aurora")).toBe("aurora");
});
