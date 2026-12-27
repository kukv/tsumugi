import { expect, test } from "vitest";
import { sampleLead, sampleTeamAgent } from "../../testing/samples";
import { agentLabel, displayName, isLeadName, leadLabel } from "./agentStatus";

test.each(["lead", "orchestrator"])("%s はリードの表示名になる", (name) => {
  expect(isLeadName(name)).toBe(true);
  expect(displayName(name, [])).toBe(leadLabel);
});

test("リードの表示はリード", () => {
  expect(agentLabel({ ...sampleLead, role: "lead" })).toBe("リード");
  expect(displayName("lead", [])).toBe("リード");
  expect(displayName("orchestrator", [])).toBe("リード");
});

test("ほかの名前はそのまま出す", () => {
  expect(isLeadName("aurora")).toBe(false);
  expect(displayName("aurora", [])).toBe("aurora");
});

test("エージェントは表示名で出し、送り手の名前からも引く", () => {
  const titled = { ...sampleTeamAgent, title: "ログインの修正" };
  expect(agentLabel(titled)).toBe("ログインの修正");
  expect(displayName("aurora", [sampleLead, titled])).toBe("ログインの修正");
});
