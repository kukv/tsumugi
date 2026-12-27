import { describe, expect, test } from "bun:test";
import * as agent from "../agent/agent";
import * as workspace from "./workspace";

const { policy } = workspace;

describe("TestPolicySection", () => {
  test("ファイルが無ければ雛形の節を、見出しを含めず前後の空白を落として返す", () => {
    const lead = policy.section({ ok: false }, agent.roleLead);
    const member = policy.section({ ok: false }, agent.roleAgent);
    expect(lead).toContain("利用者に上げ");
    expect(lead).toContain("エージェントに任せ");
    expect(member).toContain("リードに上げ");
    for (const s of [lead, member]) {
      expect(s).not.toContain("## ");
      expect(s).toBe(s.trim());
    }
    expect(lead).not.toContain(member);
    expect(policy.strictTemplate).toContain("## リード\n");
    expect(policy.strictTemplate).toContain("## エージェント\n");
  });

  test("ファイルがあればファイルの役割の節を返す", () => {
    const file = { ok: true, value: "# x\n## エージェント\nA\n## リード\nB\n" } as const;
    expect(policy.section(file, agent.roleLead)).toBe("B");
    expect(policy.section(file, agent.roleAgent)).toBe("A");
  });

  test("節が無ければ空で、雛形は使わない", () => {
    const file = { ok: true, value: "# x\n## エージェント\nA\n" } as const;
    expect(policy.section(file, agent.roleLead)).toBe("");
  });

  test("### リード と ## リードの補足 は節の見出しにしない", () => {
    const file = { ok: true, value: "### リード\nX\n## リードの補足\nY\n## リード\nB\n### リード\nC\n" } as const;
    expect(policy.section(file, agent.roleLead)).toBe("B\n### リード\nC");
  });

  test("字下げした見出しも、節の見出しと節の終わりにする", () => {
    const file = { ok: true, value: "  ## リード\nB\n ## エージェント\nA\n" } as const;
    expect(policy.section(file, agent.roleLead)).toBe("B");
    expect(policy.section(file, agent.roleAgent)).toBe("A");
  });

  test("エージェントの節は「## エージェント」から読む", () => {
    const file = { ok: true, value: "## リード\nL\n## エージェント\nA\n" } as const;
    expect(policy.section(file, agent.roleAgent)).toBe("A");
  });

  test("「## シニア」の見出しは読まない", () => {
    const file = { ok: true, value: "## シニア\nA\n" } as const;
    expect(policy.section(file, agent.roleAgent)).toBe("");
  });

  test("改行が \\r\\n でも同じ", () => {
    const file = { ok: true, value: "# x\r\n## エージェント\r\nA\r\n\r\n## リード\r\nB\r\n" } as const;
    expect(policy.section(file, agent.roleLead)).toBe("B");
    expect(policy.section(file, agent.roleAgent)).toBe("A");
  });
});

describe("TestPolicyRewrite", () => {
  const file = (value: string) => ({ ok: true, value }) as const;

  test("変更されていなければ、節の外の文も含めて text をそのまま書く", () => {
    const text = "まえがき\n## リード\nB2\n## メモ\nC\n";
    expect(
      policy.rewrite(file("まえがき\n## リード\nB\n## メモ\nC\n"), "まえがき\n## リード\nB\n## メモ\nC\n", text),
    ).toEqual(file(text));
  });

  test("ほかで変更されていれば書かない", () => {
    expect(policy.rewrite(file("B"), "A", "C")).toEqual({ ok: false });
  });

  test("ほかの変更が text と同じなら、変更とみなさない", () => {
    expect(policy.rewrite(file("C"), "A", "C")).toEqual(file("C"));
  });

  test("ファイルが無ければ雛形と比べる", () => {
    expect(policy.rewrite({ ok: false }, policy.strictTemplate, "A")).toEqual(file("A"));
    expect(policy.rewrite({ ok: false }, "消された方針", "A")).toEqual({ ok: false });
  });

  test("\\r\\n のファイルは \\n で編集し、\\r\\n で書く", () => {
    const f = file("A\r\nB\r\n");
    const { text } = policy.draft(f);
    expect(text).toBe("A\nB\n");
    expect(policy.rewrite(f, text, "A\nC\n")).toEqual(file("A\r\nC\r\n"));
  });
});
