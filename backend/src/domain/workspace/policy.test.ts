import { describe, expect, test } from "bun:test";
import * as agent from "../agent/agent";
import * as workspace from "./workspace";

const { policy } = workspace;

describe("TestPolicySection", () => {
  test("ファイルが無ければ雛形の節を、見出しを含めず前後の空白を落として返す", () => {
    const lead = policy.section({ ok: false }, agent.roleLead);
    const member = policy.section({ ok: false }, agent.roleAgent);
    expect(lead).toContain("利用者に上げ");
    expect(lead).toContain("シニアに任せ");
    expect(member).toContain("リードに上げ");
    for (const s of [lead, member]) {
      expect(s).not.toContain("## ");
      expect(s).toBe(s.trim());
    }
    expect(lead).not.toContain(member);
    expect(policy.strictTemplate).toContain("## リード\n");
    expect(policy.strictTemplate).toContain("## シニア\n");
  });

  test("ファイルがあればファイルの役割の節を返す", () => {
    const file = { ok: true, value: "# x\n## シニア\nA\n## リード\nB\n" } as const;
    expect(policy.section(file, agent.roleLead)).toBe("B");
    expect(policy.section(file, agent.roleAgent)).toBe("A");
  });

  test("節が無ければ空で、雛形は使わない", () => {
    const file = { ok: true, value: "# x\n## シニア\nA\n" } as const;
    expect(policy.section(file, agent.roleLead)).toBe("");
  });

  test("### リード と ## リードの補足 は節の見出しにしない", () => {
    const file = { ok: true, value: "### リード\nX\n## リードの補足\nY\n## リード\nB\n### リード\nC\n" } as const;
    expect(policy.section(file, agent.roleLead)).toBe("B\n### リード\nC");
  });

  test("字下げした見出しも、節の見出しと節の終わりにする", () => {
    const file = { ok: true, value: "  ## リード\nB\n ## シニア\nA\n" } as const;
    expect(policy.section(file, agent.roleLead)).toBe("B");
    expect(policy.section(file, agent.roleAgent)).toBe("A");
  });

  test("改行が \\r\\n でも同じ", () => {
    const file = { ok: true, value: "# x\r\n## シニア\r\nA\r\n\r\n## リード\r\nB\r\n" } as const;
    expect(policy.section(file, agent.roleLead)).toBe("B");
    expect(policy.section(file, agent.roleAgent)).toBe("A");
  });
});
