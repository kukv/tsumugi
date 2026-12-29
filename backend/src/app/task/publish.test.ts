import { describe, expect, test } from "bun:test";
import * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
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
    e.hostGit.outgoing = { ...e.hostGit.outgoing, remote: { sha: old, known: true }, seen: old };
    await e.svc.push(t.id, first(t.agents).id, { ...input, force: true });
    expect(e.hostGit.calls.at(-1)).toBe("push fix-login aaaa bbbb");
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
