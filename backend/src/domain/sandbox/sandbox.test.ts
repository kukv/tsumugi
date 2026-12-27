import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as sandbox from "./sandbox";

const dirs = (gitDir: string, commonDir: string): sandbox.GitDirs => ({
  gitDir: fspathtest.abs(gitDir),
  commonDir: fspathtest.abs(commonDir),
});

const guarded = (commonDir: string) =>
  ["HEAD", "index", "hooks", "config"].map((n) => fspathtest.abs(`${commonDir}/${n}`));

describe("TestSandboxForSenior", () => {
  test("本体の共通の置き場の HEAD・index・hooks・config だけを塞ぐ", () => {
    const scope = sandbox.forSenior(dirs("/r/a/.git/worktrees/t", "/r/a/.git"));
    expect(scope).toEqual({ allowWrite: [], denyWrite: guarded("/r/a/.git") });
  });
});

describe("TestSandboxForLead", () => {
  test("自分の共通の置き場を開け、シニアの worktree と git の置き場も塞ぐ", () => {
    const scope = sandbox.forLead(
      [dirs("/r/a/.git/worktrees/lead", "/r/a/.git")],
      [{ worktree: fspathtest.abs("/w/b"), dirs: dirs("/r/b/.git/worktrees/b", "/r/b/.git") }],
    );
    expect(scope).toEqual({
      allowWrite: [fspathtest.abs("/r/a/.git")],
      denyWrite: [
        ...guarded("/r/a/.git"),
        ...guarded("/r/b/.git"),
        fspathtest.abs("/w/b"),
        fspathtest.abs("/r/b/.git/worktrees/b"),
      ],
    });
  });

  test("同じリポを何度渡しても重ならない", () => {
    const own = dirs("/r/a/.git/worktrees/lead", "/r/a/.git");
    const senior = {
      worktree: fspathtest.abs("/w/a"),
      dirs: dirs("/r/a/.git/worktrees/a", "/r/a/.git"),
    };
    const scope = sandbox.forLead([own, own], [senior, senior]);
    expect(scope).toEqual({
      allowWrite: [fspathtest.abs("/r/a/.git")],
      denyWrite: [...guarded("/r/a/.git"), fspathtest.abs("/w/a"), fspathtest.abs("/r/a/.git/worktrees/a")],
    });
  });

  test("何も無ければ空", () => {
    expect(sandbox.forLead([], [])).toEqual({ allowWrite: [], denyWrite: [] });
  });
});
