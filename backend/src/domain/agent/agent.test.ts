import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as branch from "../branch/branch";
import { quote, ValidationError } from "../errors";
import * as fspath from "../fspath/fspath";
import * as repo from "../repo/repo";
import * as agent from "./agent";

describe("TestAgentSession", () => {
  test("AgentSession", () => {
    const name = agent.newName("tsumugi");
    const r = repo.newPath(fspathtest.path("/r"));
    const dir = fspath.newAbs(fspathtest.path("/r"));
    const br = branch.newName("fix");
    const base = branch.newName("main");
    const a = agent.newAgent(agent.newID(), name, r, dir, dir.join("wt"), br, base, "approved");
    expect(a.session()).toBeUndefined(); // newAgent 直後はセッションが無い
    const s = agent.newSessionID("abc");
    const b = a.withSession(s);
    expect(b.session()).toEqual(s);
    expect(a.session()).toBeUndefined(); // 元の Agent は書き換わらない
  });
});

describe("Agent.with", () => {
  test("渡したフィールドだけを差し替え、セッションとほかのフィールドは残す", () => {
    const dir = fspath.newAbs(fspathtest.path("/r"));
    const a = agent
      .newAgent(
        agent.newID(),
        agent.newName("tsumugi"),
        repo.newPath(fspathtest.path("/r")),
        dir,
        dir.join("wt"),
        branch.zeroName,
        branch.newName("main"),
        "approved",
      )
      .withSession(agent.newSessionID("abc"));
    const b = a.with({ branch: branch.newName("fix") });
    expect(b).toEqual(
      new agent.Agent({
        id: a.id,
        role: a.role,
        name: a.name,
        repo: a.repo,
        repoDir: a.repoDir,
        worktree: a.worktree,
        branch: branch.newName("fix"),
        base: a.base,
        session: agent.newSessionID("abc"),
      }),
    );
    expect(a.branch.isZero()).toBe(true); // 元の Agent は書き換わらない
  });
});

describe("TestAgentValidation", () => {
  test("AgentValidation", () => {
    expect(() => agent.newSessionID("")).toThrow(ValidationError);
    expect(() => agent.newSessionID("")).toThrow("入力が正しくありません: セッションの ID が空です");
    for (const raw of ["", "a b", "a/b"]) {
      expect(() => agent.newName(raw)).toThrow(ValidationError);
    }
    expect(() => agent.newName("")).toThrow("入力が正しくありません: エージェントの名前が空です");
    expect(() => agent.newName("a b")).toThrow('入力が正しくありません: エージェントの名前 "a b" は使えません');
    expect(() => agent.parseID("x")).toThrow(ValidationError);
    expect(() => agent.parseID("x")).toThrow('入力が正しくありません: エージェントの ID "x" が正しくありません');
  });
});

describe("TestStatusPredicates", () => {
  const cases: [agent.Status, boolean][] = [
    ["stopped", false],
    ["starting", true],
    ["idle", true],
    ["working", true],
    ["waiting", true],
  ];
  for (const [s, running] of cases) {
    test(quote(s), () => {
      expect(agent.isRunning(s)).toBe(running);
    });
  }
});

describe("TestParseRole", () => {
  const cases: [string, agent.Role][] = [
    ["", "agent"],
    ["agent", "agent"],
    ["orchestrator", "lead"],
  ];
  for (const [raw, want] of cases) {
    test(quote(raw), () => {
      expect(agent.parseRole(raw)).toBe(want);
    });
  }
  test("parseRole は lead と前の名前 orchestrator をリードにする", () => {
    expect(agent.parseRole("lead")).toBe("lead");
    expect(agent.parseRole("orchestrator")).toBe("lead");
  });
  test(quote("boss"), () => {
    expect(() => agent.parseRole("boss")).toThrow(ValidationError);
    expect(() => agent.parseRole("boss")).toThrow(
      '入力が正しくありません: エージェントの役割 "boss" が正しくありません',
    );
  });
});

describe("TestIsLeadName", () => {
  test("lead と古い orchestrator だけがリードの名前", () => {
    expect(agent.isLeadName(agent.newName("lead"))).toBe(true);
    expect(agent.isLeadName(agent.newName("orchestrator"))).toBe(true);
    expect(agent.isLeadName(agent.newName("aurora"))).toBe(false);
  });
});

describe("TestNewLead", () => {
  test("NewLead", () => {
    const o = agent.newLead(agent.newID(), fspathtest.abs("/ws/a/tasks/x"));
    expect(o.role === "lead").toBe(true);
    expect(o.name.equals(agent.leadName())).toBe(true);
    expect(o.worktree.toString()).toBe(fspathtest.path("/ws/a/tasks/x"));
    expect(agent.leadName().toString()).toBe("lead");
  });
});

describe("TestIDIssuedAt", () => {
  test("IDIssuedAt", () => {
    const before = Date.now();
    const got = agent.newID().issuedAt().getTime();
    expect(got).toBeGreaterThanOrEqual(before);
    expect(got).toBeLessThanOrEqual(Date.now());
  });
});

describe("TestNewAgentApproval", () => {
  test("渡した承認の状態を持ち、with で写しても保つ", () => {
    const dir = fspath.newAbs(fspathtest.path("/r"));
    const a = agent.newAgent(
      agent.newID(),
      agent.newName("aurora"),
      repo.newPath(fspathtest.path("/r")),
      dir,
      dir.join("wt"),
      branch.zeroName,
      branch.newName("main"),
      "pending",
    );
    expect(a.approval).toBe("pending");
    expect(a.approval === "approved").toBe(false);
    expect(a.with({ branch: branch.newName("fix") }).approval).toBe("pending");
    expect(a.withSession(agent.newSessionID("abc")).approval).toBe("pending");
  });

  test("リードは承認済みで作る", () => {
    const o = agent.newLead(agent.newID(), fspath.newAbs(fspathtest.path("/w/t")));
    expect(o.approval === "approved").toBe(true);
  });
});

describe("TestInitialApproval", () => {
  test("承認を求めるワークスペースでは承認待ち、求めなければ承認済みで作る", () => {
    expect(agent.initialApproval(true)).toBe("pending");
    expect(agent.initialApproval(false)).toBe("approved");
  });
});
