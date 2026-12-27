import { expect, test } from "vitest";
import { sampleLead } from "../../testing/samples";
import { agentLabel, displayName, isLeadName, leadLabel } from "./agentStatus";

test.each(["lead", "orchestrator"])("%s はリードの表示名になる", (name) => {
  expect(isLeadName(name)).toBe(true);
  expect(displayName(name)).toBe(leadLabel);
});

test("リードの表示はリード", () => {
  expect(agentLabel({ ...sampleLead, role: "lead" })).toBe("リード");
  expect(displayName("lead")).toBe("リード");
  expect(displayName("orchestrator")).toBe("リード");
});

test("ほかの名前はそのまま出す", () => {
  expect(isLeadName("aurora")).toBe(false);
  expect(displayName("aurora")).toBe("aurora");
});
