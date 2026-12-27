import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as sandbox from "./sandbox";

const dirs = (gitDir: string, commonDir: string): sandbox.GitDirs => ({
  gitDir: fspathtest.abs(gitDir),
  commonDir: fspathtest.abs(commonDir),
});

const guarded = (commonDir: string) =>
  ["HEAD", "index", "hooks", "config"].map((n) => fspathtest.abs(`${commonDir}/${n}`));

const pointers = (gitDir: string) =>
  ["commondir", "gitdir", "config.worktree"].map((n) => fspathtest.abs(`${gitDir}/${n}`));

describe("TestSandboxForSenior", () => {
  test("本体の共通の置き場の 4 つと、git の置き場の指し先と設定を塞ぐ", () => {
    const scope = sandbox.forSenior(dirs("/r/a/.git/worktrees/t", "/r/a/.git"));
    expect(scope).toEqual({
      allowWrite: [],
      denyWrite: [...guarded("/r/a/.git"), ...pointers("/r/a/.git/worktrees/t")],
    });
  });
});

const writable = (gitDir: string, commonDir: string) => [
  fspathtest.abs(gitDir),
  ...["objects", "refs", "logs", "packed-refs", "packed-refs.lock", "packed-refs.new"].map((n) =>
    fspathtest.abs(`${commonDir}/${n}`),
  ),
];

describe("TestSandboxForLead", () => {
  test("自分の git の置き場の要る所だけを開け、シニアの worktree と git の置き場を塞ぐ", () => {
    const scope = sandbox.forLead(
      [dirs("/r/a/.git/worktrees/lead", "/r/a/.git")],
      [{ worktree: fspathtest.abs("/w/b"), dirs: dirs("/r/b/.git/worktrees/b", "/r/b/.git") }],
    );
    expect(scope).toEqual({
      allowWrite: writable("/r/a/.git/worktrees/lead", "/r/a/.git"),
      denyWrite: [
        fspathtest.abs("/w/b"),
        fspathtest.abs("/r/b/.git/worktrees/b"),
        ...pointers("/r/a/.git/worktrees/lead"),
      ],
    });
  });

  test("別のリポの置き場はどちらも開ける", () => {
    const scope = sandbox.forLead(
      [dirs("/r/a/.git/worktrees/lead", "/r/a/.git"), dirs("/r/b/.git/worktrees/lead", "/r/b/.git")],
      [],
    );
    expect(scope.allowWrite).toEqual([
      ...writable("/r/a/.git/worktrees/lead", "/r/a/.git"),
      ...writable("/r/b/.git/worktrees/lead", "/r/b/.git"),
    ]);
  });

  test("同じものを何度渡しても重ならない", () => {
    const own = dirs("/r/a/.git/worktrees/lead", "/r/a/.git");
    const senior = {
      worktree: fspathtest.abs("/w/a"),
      dirs: dirs("/r/a/.git/worktrees/a", "/r/a/.git"),
    };
    const scope = sandbox.forLead([own, own], [senior, senior]);
    expect(scope).toEqual({
      allowWrite: writable("/r/a/.git/worktrees/lead", "/r/a/.git"),
      denyWrite: [
        fspathtest.abs("/w/a"),
        fspathtest.abs("/r/a/.git/worktrees/a"),
        ...pointers("/r/a/.git/worktrees/lead"),
      ],
    });
  });

  test("何も無ければ空", () => {
    expect(sandbox.forLead([], [])).toEqual({ allowWrite: [], denyWrite: [] });
  });
});
