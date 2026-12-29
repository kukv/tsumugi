import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as sandbox from "./sandbox";

const dirs = (gitDir: string, commonDir: string): sandbox.GitDirs => ({
  gitDir: fspathtest.abs(gitDir),
  commonDir: fspathtest.abs(commonDir),
});

const guarded = (commonDir: string) =>
  ["HEAD", "index", "hooks", "config", "config.worktree", "modules"].map((n) => fspathtest.abs(`${commonDir}/${n}`));

const pointers = (gitDir: string) =>
  ["commondir", "gitdir", "config.worktree"].map((n) => fspathtest.abs(`${gitDir}/${n}`));

const project = (worktree: string) =>
  [
    ".git",
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".claude/commands",
    ".claude/agents",
    ".claude/skills",
    ".claude/hooks",
    ".mcp.json",
  ].map((n) => fspathtest.abs(`${worktree}/${n}`));

describe("TestSandboxForAgent", () => {
  test("本体の共通の置き場の 6 つ、git の置き場の指し先と設定、worktree の .git と Claude の設定を塞ぐ", () => {
    const scope = sandbox.forAgent(fspathtest.abs("/w/t"), dirs("/r/a/.git/worktrees/t", "/r/a/.git"));
    expect(scope).toEqual({
      allowWrite: [],
      denyWrite: [...guarded("/r/a/.git"), ...pointers("/r/a/.git/worktrees/t"), ...project("/w/t")],
      commonDirs: [fspathtest.abs("/r/a/.git")],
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
  dirs: dirs(`${repo}/.git/worktrees/lead`, `${repo}/.git`),
});

describe("TestSandboxForLead", () => {
  test("自分の git の置き場の要る所だけを開け、エージェントの worktree と、本体の共通の置き場の 6 つと、タスクのフォルダと自分の worktree の .git と Claude の設定を塞ぐ", () => {
    const scope = sandbox.forLead([lead("/t/a", "/r/a")], [fspathtest.abs("/w/b")], fspathtest.abs("/t"));
    expect(scope).toEqual({
      allowWrite: writable("/r/a/.git/worktrees/lead", "/r/a/.git"),
      denyWrite: [
        fspathtest.abs("/w/b"),
        ...project("/t"),
        ...guarded("/r/a/.git"),
        ...pointers("/r/a/.git/worktrees/lead"),
        ...project("/t/a"),
      ],
      commonDirs: [fspathtest.abs("/r/a/.git")],
    });
  });

  test("別のリポの置き場はどちらも開ける", () => {
    const scope = sandbox.forLead([lead("/t/a", "/r/a"), lead("/t/b", "/r/b")], [], fspathtest.abs("/t"));
    expect(scope.allowWrite).toEqual([
      ...writable("/r/a/.git/worktrees/lead", "/r/a/.git"),
      ...writable("/r/b/.git/worktrees/lead", "/r/b/.git"),
    ]);
    expect(scope.denyWrite).toEqual([
      ...project("/t"),
      ...guarded("/r/a/.git"),
      ...pointers("/r/a/.git/worktrees/lead"),
      ...project("/t/a"),
      ...guarded("/r/b/.git"),
      ...pointers("/r/b/.git/worktrees/lead"),
      ...project("/t/b"),
    ]);
    expect(scope.commonDirs).toEqual([fspathtest.abs("/r/a/.git"), fspathtest.abs("/r/b/.git")]);
  });

  test("同じものを何度渡しても重ならない", () => {
    const own = lead("/t/a", "/r/a");
    const member = fspathtest.abs("/w/a");
    const scope = sandbox.forLead([own, own], [member, member], fspathtest.abs("/t"));
    expect(scope).toEqual({
      allowWrite: writable("/r/a/.git/worktrees/lead", "/r/a/.git"),
      denyWrite: [
        fspathtest.abs("/w/a"),
        ...project("/t"),
        ...guarded("/r/a/.git"),
        ...pointers("/r/a/.git/worktrees/lead"),
        ...project("/t/a"),
      ],
      commonDirs: [fspathtest.abs("/r/a/.git")],
    });
  });

  test("リポが無くても、タスクのフォルダの Claude の設定は塞ぐ", () => {
    expect(sandbox.forLead([], [], fspathtest.abs("/t"))).toEqual({
      allowWrite: [],
      denyWrite: project("/t"),
      commonDirs: [],
    });
  });
});
