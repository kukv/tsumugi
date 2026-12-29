import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
import * as task from "../../domain/task/task";
import { branchedTask, caught, first, newEnv, yieldToOthers } from "./helpers.test";
import type { PushInput } from "./publish";
import { Service } from "./service";

const input: PushInput = {
  worktree: undefined,
  branch: undefined,
  tag: undefined,
  force: false,
  hooksPassed: false,
};

describe("push", () => {
  test("調べてから送り、git add で入らないファイルを添える", async () => {
    const e = newEnv();
    const t = await branchedTask(e);
    const a = first(t.agents);
    e.hostGit.skippedFiles = [".mcp.json"];
    const got = await e.svc.push(t.id, a.id, input);
    expect(e.hostGit.calls).toEqual(["inspect branch fix-login", "push fix-login aaaa -"]);
    expect(got.skipped).toEqual([".mcp.json"]);
    // 設定を信じない場所として、全部のタスクのディレクトリを渡す
    expect(first(e.hostGit.places)).toEqual({ repoDir: a.repoDir, worktree: a.worktree, untrusted: [t.dir] });
  });

  test("force は、最後に見た値を渡す", async () => {
    const e = newEnv();
    const t = await branchedTask(e);
    const old = "b".repeat(40);
    e.hostGit.outgoing = { ...e.hostGit.outgoing, remote: { sha: old, known: true, merged: false }, seen: old };
    await e.svc.push(t.id, first(t.agents).id, { ...input, force: true });
    expect(e.hostGit.calls.at(-1)).toBe("push fix-login aaaa bbbb");
  });

  test("origin が同じ別の本体で、ほかの持ち場が使っているブランチには送らない", async () => {
    const e = newEnv();
    const t = await branchedTask(e);
    const a = first(t.agents);
    const dir = a.repoDir.dir().join("clone");
    const other = a.with({ id: agent.newID(), repoDir: dir, worktree: dir.join("wt"), branch: branch.newName("side") });
    await e.deps.tasks.save(t.with({ id: task.newID(), agents: [other], checkouts: [] }));
    const side = { ...input, branch: branch.newName("side") };
    await e.svc.push(t.id, a.id, side);
    e.hostGit.sameOrigin = [dir];
    expect(await caught(e.svc.push(t.id, a.id, side))).toBeInstanceOf(ConflictError);
    expect(e.hostGit.calls.filter((c) => c.startsWith("push"))).toHaveLength(1);
  });

  test("判断で断ったら送らない", async () => {
    const e = newEnv();
    const t = await branchedTask(e);
    e.hostGit.outgoing = { ...e.hostGit.outgoing, unsigned: ["c".repeat(40)] };
    expect(await caught(e.svc.push(t.id, first(t.agents).id, input))).toBeInstanceOf(ConflictError);
    expect(e.hostGit.calls).toEqual(["inspect branch fix-login"]);
    // デフォルトブランチは、調べもしない
    const main = { ...input, branch: branch.newName("main") };
    expect(await caught(e.svc.push(t.id, first(t.agents).id, main))).toBeInstanceOf(ConflictError);
    expect(e.hostGit.calls).toHaveLength(1);
  });

  test("同じリポの push と取得は並べて流さない", async () => {
    const e = newEnv();
    const t = await branchedTask(e);
    const id = first(t.agents).id;
    e.hostGit.wait = () => yieldToOthers();
    await Promise.all([e.svc.push(t.id, id, input), e.svc.fetch(t.id, id, { worktree: undefined, remote: "origin" })]);
    expect(e.hostGit.calls).toEqual(["inspect branch fix-login", "push fix-login aaaa -", "fetch origin"]);
  });

  test("送れなければそのまま投げる", async () => {
    const e = newEnv();
    const t = await branchedTask(e);
    e.hostGit.err = new ConflictError("だめ");
    await expect(e.svc.push(t.id, first(t.agents).id, input)).rejects.toBe(e.hostGit.err);
  });

  test("アプリが代わりにしない PC では断る", async () => {
    const e = newEnv();
    const t = await branchedTask(e);
    const svc = new Service({ ...e.deps, hostGit: undefined });
    expect(await caught(svc.push(t.id, first(t.agents).id, input))).toEqual(
      new ConflictError("この PC では、git push と git fetch をそのまま使ってください"),
    );
  });
});

describe("deleteRef", () => {
  // リードのチェックアウト(nimbus)を足したタスク。
  async function leadTask(e: ReturnType<typeof newEnv>) {
    const t = await branchedTask(e);
    const a = first(t.agents);
    const name = agent.newName("nimbus");
    const c = { ...a, name, worktree: a.worktree.dir().join("nimbus"), branch: undefined };
    const lead = agent.newLead(agent.newID(), t.dir);
    const next = t.with({ lead, checkouts: [c] });
    await e.deps.tasks.save(next);
    return { t: next, lead: lead.id, a, input: { worktree: name, tag: undefined, force: false } };
  }
  const old = branch.newName("old");

  test("調べてから、確かめた値を条件に消し、戻し方を返す", async () => {
    const e = newEnv();
    const { t, lead, input } = await leadTask(e);
    const got = await e.svc.deleteRef(t.id, lead, { ...input, branch: old });
    expect(e.hostGit.calls).toEqual(["inspectRef branch old", "deleteRef branch old aaaa"]);
    expect(got).toMatchObject({ sha: "a".repeat(40), onlyBase: undefined });
    expect(e.hostGit.kept).toEqual(["main", "fix-login"]);
    expect(got.restore).toEndWith(` branch old ${"a".repeat(40)}`);
  });

  test("判断で断ったら消さない。担当ブランチは、調べもしない", async () => {
    const e = newEnv();
    const { t, lead, a, input } = await leadTask(e);
    e.hostGit.foundRef = { ...e.hostGit.foundRef, inUse: ["old"] };
    expect(await caught(e.svc.deleteRef(t.id, lead, { ...input, branch: old, force: true }))).toBeInstanceOf(
      ConflictError,
    );
    expect(await caught(e.svc.deleteRef(t.id, lead, { ...input, branch: a.branch }))).toBeInstanceOf(ConflictError);
    expect(e.hostGit.calls).toEqual(["inspectRef branch old force"]);
  });

  test("origin に聞けずに消したら、記録だけで見たことを返す", async () => {
    const e = newEnv();
    const { t, lead, a, input } = await leadTask(e);
    e.hostGit.foundRef = { ...e.hostGit.foundRef, origin: { kind: "unreachable", reason: "x" } };
    expect(await caught(e.svc.deleteRef(t.id, lead, { ...input, branch: old }))).toBeInstanceOf(ConflictError);
    expect((await e.svc.deleteRef(t.id, lead, { ...input, branch: old, force: true })).onlyBase).toEqual(a.base);
  });

  test("同じリポの取得と並べて流さない", async () => {
    const e = newEnv();
    const { t, lead, input } = await leadTask(e);
    e.hostGit.wait = () => yieldToOthers();
    await Promise.all([
      e.svc.deleteRef(t.id, lead, { ...input, branch: old }),
      e.svc.fetch(t.id, lead, { worktree: input.worktree, remote: "origin" }),
    ]);
    expect(e.hostGit.calls).toEqual(["inspectRef branch old", "deleteRef branch old aaaa", "fetch origin"]);
  });
});
