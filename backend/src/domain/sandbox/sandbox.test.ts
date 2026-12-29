import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as sandbox from "./sandbox";

const dirs = (gitDir: string, commonDir: string): sandbox.GitDirs => ({
  gitDir: fspathtest.abs(gitDir),
  commonDir: fspathtest.abs(commonDir),
});

const guarded = (commonDir: string) =>
  ["HEAD", "index", "hooks", "config", "modules"].map((n) => fspathtest.abs(`${commonDir}/${n}`));

const pointers = (gitDir: string) =>
  ["commondir", "gitdir", "config.worktree"].map((n) => fspathtest.abs(`${gitDir}/${n}`));

const project = (worktree: string) =>
  [".git", ".claude/settings.json", ".claude/settings.local.json", ".mcp.json"].map((n) =>
    fspathtest.abs(`${worktree}/${n}`),
  );

describe("TestSandboxForAgent", () => {
  test("本体の共通の置き場の 5 つ、git の置き場の指し先と設定、worktree の .git と Claude の設定を塞ぐ", () => {
    const scope = sandbox.forAgent(fspathtest.abs("/w/t"), dirs("/r/a/.git/worktrees/t", "/r/a/.git"));
    expect(scope).toEqual({
      allowWrite: [],
      denyWrite: [...guarded("/r/a/.git"), ...pointers("/r/a/.git/worktrees/t"), ...project("/w/t")],
    });
  });
});

const writable = (gitDir: string, commonDir: string) => [
  fspathtest.abs(gitDir),
  ...["objects", "refs", "logs"].map((n) => fspathtest.abs(`${commonDir}/${n}`)),
];

const replaced = (commonDir: string) =>
  ["packed-refs", "packed-refs.lock", "packed-refs.new"].map((n) => fspathtest.abs(`${commonDir}/${n}`));

// リードの worktree と、その git の置き場(repo の .git の worktrees/lead)。
const lead = (worktree: string, repo: string) => ({
  worktree: fspathtest.abs(worktree),
  dirs: dirs(`${repo}/.git/worktrees/lead`, `${repo}/.git`),
});

describe("TestSandboxForLead", () => {
  test("自分の git の置き場の要る所だけを開け、エージェントの worktree と、本体の共通の置き場の 5 つと、自分の worktree の .git と Claude の設定を塞ぐ", () => {
    const scope = sandbox.forLead([lead("/t/a", "/r/a")], [fspathtest.abs("/w/b")]);
    expect(scope).toEqual({
      allowWrite: writable("/r/a/.git/worktrees/lead", "/r/a/.git"),
      allowReplace: replaced("/r/a/.git"),
      denyWrite: [
        fspathtest.abs("/w/b"),
        ...guarded("/r/a/.git"),
        ...pointers("/r/a/.git/worktrees/lead"),
        ...project("/t/a"),
      ],
    });
  });

  test("別のリポの置き場はどちらも開ける", () => {
    const scope = sandbox.forLead([lead("/t/a", "/r/a"), lead("/t/b", "/r/b")], []);
    expect(scope.allowWrite).toEqual([
      ...writable("/r/a/.git/worktrees/lead", "/r/a/.git"),
      ...writable("/r/b/.git/worktrees/lead", "/r/b/.git"),
    ]);
    expect(scope.allowReplace).toEqual([...replaced("/r/a/.git"), ...replaced("/r/b/.git")]);
    expect(scope.denyWrite).toEqual([
      ...guarded("/r/a/.git"),
      ...pointers("/r/a/.git/worktrees/lead"),
      ...project("/t/a"),
      ...guarded("/r/b/.git"),
      ...pointers("/r/b/.git/worktrees/lead"),
      ...project("/t/b"),
    ]);
  });

  test("同じものを何度渡しても重ならない", () => {
    const own = lead("/t/a", "/r/a");
    const member = fspathtest.abs("/w/a");
    const scope = sandbox.forLead([own, own], [member, member]);
    expect(scope).toEqual({
      allowWrite: writable("/r/a/.git/worktrees/lead", "/r/a/.git"),
      allowReplace: replaced("/r/a/.git"),
      denyWrite: [
        fspathtest.abs("/w/a"),
        ...guarded("/r/a/.git"),
        ...pointers("/r/a/.git/worktrees/lead"),
        ...project("/t/a"),
      ],
    });
  });

  test("何も無ければ空", () => {
    expect(sandbox.forLead([], [])).toEqual({ allowWrite: [], allowReplace: [], denyWrite: [] });
  });
});
