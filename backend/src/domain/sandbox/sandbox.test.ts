import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import type * as fspath from "../fspath/fspath";
import * as sandbox from "./sandbox";

const dirs = (gitDir: string, commonDir: string): sandbox.GitDirs => ({
  gitDir: fspathtest.abs(gitDir),
  commonDir: fspathtest.abs(commonDir),
});

const guarded = (commonDir: string) =>
  ["HEAD", "index", "hooks", "config", "config.worktree", "commondir", "info/attributes"].map((n) =>
    fspathtest.abs(`${commonDir}/${n}`),
  );

const pointers = (gitDir: string) =>
  ["commondir", "gitdir", "config.worktree"].map((n) => fspathtest.abs(`${gitDir}/${n}`));

const project = (worktree: string) =>
  [
    ".git",
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".claude/skills",
    ".claude/commands",
    ".claude/agents",
    ".claude/hooks",
    ".mcp.json",
  ].map((n) => fspathtest.abs(`${worktree}/${n}`));

const copies = fspathtest.abs("/support/config-roots");

const secret = fspathtest.abs("/support/remote");

describe("TestSandboxForAgent", () => {
  test("本体の git の置き場と .claude、git の置き場の指し先、worktree の設定、設定の写しとその git の置き場を塞ぎ、鍵の置き場所は読みも書きも塞ぐ", () => {
    const scope = sandbox.forAgent({
      worktree: fspathtest.abs("/w/t"),
      own: dirs("/r/a/.git/worktrees/t", "/r/a/.git"),
      repoDir: fspathtest.abs("/r/a"),
      copies,
      copyGitDir: fspathtest.abs("/r/a/.git/worktrees/copy"),
      secrets: [secret],
    });
    expect(scope).toEqual({
      allowWrite: [],
      denyWrite: [
        ...guarded("/r/a/.git"),
        ...pointers("/r/a/.git/worktrees/t"),
        ...project("/w/t"),
        copies,
        fspathtest.abs("/r/a/.git/worktrees/copy"),
        fspathtest.abs("/r/a/.claude"),
        secret,
      ],
      denyRead: [secret],
    });
  });
});

const writable = (gitDir: string, commonDir: string) => [
  fspathtest.abs(gitDir),
  ...["objects", "refs", "logs", "packed-refs", "packed-refs.lock", "packed-refs.new"].map((n) =>
    fspathtest.abs(`${commonDir}/${n}`),
  ),
];

// リードの worktree と、その git の置き場(repo の .git の worktrees/lead)。
const lead = (worktree: string, repo: string) => ({
  worktree: fspathtest.abs(worktree),
  repoDir: fspathtest.abs(repo),
  dirs: dirs(`${repo}/.git/worktrees/lead`, `${repo}/.git`),
});

describe("TestSandboxForLead", () => {
  const forLead = (own: readonly ReturnType<typeof lead>[], agents: readonly fspath.Abs[]) =>
    sandbox.forLead({ own, agents, taskDir: fspathtest.abs("/t"), copies, secrets: [secret] });
  const main = (repo: string) => fspathtest.abs(`${repo}/.claude`);
  // タスクのフォルダの設定と、設定の写し。どのリードにも塞ぐ
  const common = [fspathtest.abs("/t/.claude"), fspathtest.abs("/t/.mcp.json"), copies];

  test("自分の git の置き場の要る所だけを開け、エージェントの worktree、本体の git の置き場と .claude、自分の worktree とタスクのフォルダの設定、設定の写しを塞ぐ", () => {
    const scope = forLead([lead("/t/a", "/r/a")], [fspathtest.abs("/w/b")]);
    expect(scope).toEqual({
      allowWrite: writable("/r/a/.git/worktrees/lead", "/r/a/.git"),
      denyWrite: [
        fspathtest.abs("/w/b"),
        ...guarded("/r/a/.git"),
        ...pointers("/r/a/.git/worktrees/lead"),
        ...project("/t/a"),
        main("/r/a"),
        ...common,
        secret,
      ],
      denyRead: [secret],
    });
  });

  test("別のリポの置き場はどちらも開ける", () => {
    const scope = forLead([lead("/t/a", "/r/a"), lead("/t/b", "/r/b")], []);
    expect(scope.allowWrite).toEqual([
      ...writable("/r/a/.git/worktrees/lead", "/r/a/.git"),
      ...writable("/r/b/.git/worktrees/lead", "/r/b/.git"),
    ]);
    expect(scope.denyWrite).toEqual([
      ...guarded("/r/a/.git"),
      ...pointers("/r/a/.git/worktrees/lead"),
      ...project("/t/a"),
      main("/r/a"),
      ...guarded("/r/b/.git"),
      ...pointers("/r/b/.git/worktrees/lead"),
      ...project("/t/b"),
      main("/r/b"),
      ...common,
      secret,
    ]);
  });

  test("同じものを何度渡しても重ならない", () => {
    const own = lead("/t/a", "/r/a");
    const member = fspathtest.abs("/w/a");
    const scope = forLead([own, own], [member, member]);
    expect(scope).toEqual({
      allowWrite: writable("/r/a/.git/worktrees/lead", "/r/a/.git"),
      denyWrite: [
        fspathtest.abs("/w/a"),
        ...guarded("/r/a/.git"),
        ...pointers("/r/a/.git/worktrees/lead"),
        ...project("/t/a"),
        main("/r/a"),
        ...common,
        secret,
      ],
      denyRead: [secret],
    });
  });

  test("worktree が無くても、鍵の置き場所は塞ぐ", () => {
    expect(forLead([], [])).toEqual({ allowWrite: [], denyWrite: [...common, secret], denyRead: [secret] });
  });
});

describe("TestSandboxSecrets", () => {
  const other = fspathtest.abs("/support-dev/remote");
  const secrets = [secret, other];

  test("鍵の置き場所を 2 つ渡すと、どちらも読みも書きも塞ぐ", () => {
    const agent = sandbox.forAgent({
      worktree: fspathtest.abs("/w/t"),
      own: dirs("/r/a/.git/worktrees/t", "/r/a/.git"),
      repoDir: fspathtest.abs("/r/a"),
      copies,
      copyGitDir: fspathtest.abs("/r/a/.git/worktrees/copy"),
      secrets,
    });
    const leader = sandbox.forLead({ own: [], agents: [], taskDir: fspathtest.abs("/t"), copies, secrets });
    for (const scope of [agent, leader]) {
      expect(scope.denyRead).toEqual(secrets);
      expect(scope.denyWrite).toEqual(expect.arrayContaining(secrets));
    }
  });
});
