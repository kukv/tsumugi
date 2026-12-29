import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as agent from "../agent/agent";
import { ConflictError, ValidationError } from "../errors";
import { mustBranch, newAgent, newWorkspace } from "./helpers.test";
import * as task from "./task";

const sha = "a".repeat(40);

// リードのチェックアウト(lead-work)と、同じリポのエージェント(feature/login)がいるタスク。
function newTask(): { t: task.Task; post: task.Post } {
  const a = newAgent("aurora");
  const n = a.with({ id: agent.newID(), name: agent.newName("nimbus"), worktree: a.worktree.dir().join("nimbus") });
  const c = {
    name: n.name,
    repo: n.repo,
    repoDir: n.repoDir,
    worktree: n.worktree,
    base: n.base,
    branch: mustBranch("lead-work"),
  };
  const lead = agent.newLead(agent.newID(), a.repoDir);
  const t = task.createWithLead(task.newID(), newWorkspace(), task.newName("t"), lead, [c]).with({ agents: [a] });
  return { t, post: task.postOf(t, lead.id, c.name) };
}

const want = (over: Partial<Parameters<typeof task.refToDelete>[1]> = {}) => ({
  branch: undefined,
  tag: undefined,
  force: false,
  ...over,
});

function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error("投げなかった");
}

describe("refToDelete", () => {
  const { t, post } = newTask();
  const of = (over: Parameters<typeof want>[0], ts = [t]) => task.refToDelete(post, want(over), ts);

  test("ブランチかタグのどちらか 1 つ。タグの名前は、ブランチの決まりで断らない", () => {
    expect(of({ branch: mustBranch("old") })).toEqual({ kind: "branch", name: mustBranch("old") });
    expect(of({ tag: mustBranch("main") })).toEqual({ kind: "tag", name: mustBranch("main") });
    const one = new ValidationError("branch と tag は、どちらか 1 つだけ渡してください");
    expect(thrown(() => of({}))).toEqual(one);
    expect(thrown(() => of({ tag: mustBranch("v1"), branch: mustBranch("old") }))).toEqual(one);
    expect(thrown(() => of({ tag: mustBranch("v1"), force: true }))).toBeInstanceOf(ValidationError);
  });

  test("デフォルトブランチと担当ブランチは、force でも断る", () => {
    expect(thrown(() => of({ branch: mustBranch("main"), force: true }))).toEqual(
      new ConflictError("main はデフォルトブランチなので消せません"),
    );
    // エージェントのものも、リード自身のものも
    for (const b of ["feature/login", "lead-work"]) {
      expect(thrown(() => of({ branch: mustBranch(b), force: true }))).toEqual(
        new ConflictError(`${b} は、エージェントかリードの担当ブランチなので消せません`),
      );
    }
  });

  test("ほかのタスクの、閉じたエージェントのものも断る。違うリポのものは断らない", () => {
    const [a] = t.agents;
    if (a === undefined) throw new Error("空");
    const other = (over: Parameters<typeof a.with>[0]) =>
      t.with({ id: task.newID(), agents: [a.with({ branch: mustBranch("side"), ...over })], checkouts: [] });
    const side = { branch: mustBranch("side"), force: true };
    expect(thrown(() => of(side, [t, other({ closed: true })]))).toBeInstanceOf(ConflictError);
    expect(of(side, [t, other({ repoDir: fspathtest.abs("/ghq/other") })])).toMatchObject({ kind: "branch" });
  });
});

describe("approveDelete", () => {
  const old: task.LocalRef = { kind: "branch", name: mustBranch("old") };
  const answered = { kind: "answered", defaultBranch: "main", merged: true, stale: false } as const;
  const check = (over: Partial<task.FoundRef>, force = false, target = old) =>
    task.approveDelete(target, { sha, inUse: [], aimed: [], same: [], origin: answered, ...over }, force);
  const refused = (over: Partial<task.FoundRef>, force = false) => {
    const e = thrown(() => check(over, force));
    expect(e).toBeInstanceOf(ConflictError);
    return (e as Error).message;
  };

  test("使っているブランチと、origin のデフォルトブランチは、force でも断る", () => {
    for (const force of [false, true]) {
      expect(refused({ inUse: ["x", "old"] }, force)).toContain("チェックアウト中か");
      expect(refused({ origin: { ...answered, defaultBranch: "old" } }, force)).toContain("デフォルトブランチ");
    }
  });

  test("守るブランチと同じファイルになるものは、force でも断る", () => {
    for (const force of [false, true]) expect(refused({ same: ["Main"] }, force)).toContain("Main と同じファイル");
    const { t, post } = newTask();
    expect(task.keptBranches(post, [t]).toSorted()).toEqual(["feature/login", "lead-work", "main"]);
  });

  test("守るブランチが記号参照で指すものは、force でも断る", () => {
    for (const force of [false, true]) expect(refused({ aimed: ["main", "old"] }, force)).toContain("記号参照");
  });

  test("origin のデフォルトブランチが分からなければ、記録だけで見たとする", () => {
    const of = (origin: task.FoundRef["origin"]) => task.onlyRecorded({ sha, inUse: [], aimed: [], same: [], origin });
    expect([
      of(answered),
      of(undefined),
      of({ ...answered, defaultBranch: undefined }),
      of({ kind: "unreachable", reason: "x" }),
    ]).toEqual([false, false, true, true]);
  });

  test("取り込まれていなければ断り、force なら通す。断りには SHA と、git との違いを書く", () => {
    const origin = { ...answered, merged: false };
    expect(() => check({})).not.toThrow();
    const text = refused({ origin });
    for (const want of [sha, "unmerged", "手元の HEAD にだけ入っているもの"]) expect(text).toContain(want);
    expect(refused({ origin: { ...origin, stale: true } })).toContain("ws_fetch");
    expect(() => check({ origin: { ...origin, merged: undefined } }, true)).not.toThrow();
    // 調べていないものを、取り込み済みとみなさない
    expect(refused({ origin: { ...origin, merged: undefined } })).toContain(sha);
  });

  test("origin に聞けなければ、force のときだけ通す", () => {
    const origin = { kind: "unreachable", reason: "つながりません" } as const;
    expect(refused({ origin })).toContain("つながりません");
    expect(() => check({ origin }, true)).not.toThrow();
  });

  test("タグは、取り込みを見ない", () => {
    expect(() =>
      check({ origin: undefined, inUse: ["v1"] }, false, { kind: "tag", name: mustBranch("v1") }),
    ).not.toThrow();
  });
});

test("戻すコマンドは、そのままシェルに貼れる", () => {
  const post = (dir: string) => ({ ...newTask().post, worktree: fspathtest.abs(dir) });
  const plain = post("/t/nimbus");
  const at = plain.worktree.toString();
  if (!/[\\:]/.test(at)) {
    expect(task.restoreCommand(plain, { kind: "branch", name: mustBranch("fix/a") }, sha)).toBe(
      `git -C ${at} branch fix/a ${sha}`,
    );
  }
  const odd = post("/t/リモート a");
  expect(task.restoreCommand(odd, { kind: "tag", name: mustBranch("v1;$(x)'y") }, sha)).toBe(
    `git -C '${odd.worktree.toString()}' update-ref 'refs/tags/v1;$(x)'\\''y' ${sha}`,
  );
});
