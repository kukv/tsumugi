import { describe, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import { compare, trimSpace } from "../../domain/strings";
import { cannotSymlink } from "../agent/helpers.test";
import { Git, run } from "./git";
import { commitFile, gitT, hasGit, isolate, name, newOriginAndClone, setup, tempDir, timeout } from "./helpers.test";

setup();

const it = test.skipIf(!hasGit);

function ghReturning(s: string) {
  return async () => s;
}

// git を流さずに断るときの文(ConflictError の前置きを入れた全体)。
const refused = "いまの状態ではできません: リポジトリの本体の .git";
const linked = `${refused} が書き換えられています(logs、refs、packed-refs のどれかがリンクか、中にリンクがあります)`;

// テストが投げた値を返す。
async function rejection(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => {
      throw new Error("投げなかった");
    },
    (e: unknown) => e,
  );
}

describe("TestDefaultBranchFromSymbolicRef", () => {
  it(
    "DefaultBranchFromSymbolicRef",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git(async () => {
        throw new Error("gh を呼んではいけない");
      });
      expect((await g.defaultBranch(clone)).toString()).toBe("main");
    },
    timeout,
  );
});

describe("TestDefaultBranchFallsBackToGh", () => {
  it(
    "DefaultBranchFallsBackToGh",
    async () => {
      const { clone } = await newOriginAndClone();
      await gitT(clone.toString(), "remote", "set-head", "origin", "-d");
      const g = new Git(ghReturning("trunk\n"));
      expect((await g.defaultBranch(clone)).toString()).toBe("trunk");
    },
    timeout,
  );
});

describe("TestDefaultBranchNone", () => {
  it(
    "DefaultBranchNone",
    async () => {
      const { clone } = await newOriginAndClone();
      await gitT(clone.toString(), "remote", "set-head", "origin", "-d");
      const noGh = new Git(async () => {
        throw new Error("gh がない");
      });
      const e = await rejection(noGh.defaultBranch(clone));
      expect(e).toBeInstanceOf(NotFoundError);
      expect((e as Error).message).toBe(`見つかりません: default branch of ${clone.toString()}: gh がない`);

      // gh が空のとき
      expect(await rejection(new Git(ghReturning("")).defaultBranch(clone))).toBeInstanceOf(NotFoundError);
    },
    timeout,
  );
});

describe("TestBranchExists", () => {
  const cases: [string, boolean][] = [
    ["local-only", true],
    ["remote-only", true],
    ["main", true],
    ["nope", false],
  ];
  for (const [b, want] of cases) {
    it(
      `"${b}"`,
      async () => {
        const { clone } = await newOriginAndClone();
        await gitT(clone.toString(), "branch", "local-only");
        await gitT(clone.toString(), "push", "origin", "main:remote-only");
        expect(await new Git().branchExists(clone, name(b))).toBe(want);
      },
      timeout,
    );
  }
});

describe("TestRemoteBranches", () => {
  it(
    "RemoteBranches",
    async () => {
      const { clone } = await newOriginAndClone();
      await gitT(clone.toString(), "push", "origin", "main:feat/a");
      const got = await new Git().remoteBranches(clone);
      expect(got.map((b) => b.toString())).toEqual(["feat/a", "main"]);
    },
    timeout,
  );
});

describe("TestWorktreeAddAndSwitch", () => {
  it(
    "WorktreeAddAndSwitch",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      const wt = fspath.newAbs(path.join(tempDir(), "wt"));
      await g.addDetachedWorktree(clone, wt, name("main"));
      // detached のはず
      expect(await gitT(wt.toString(), "branch", "--show-current")).toBe("");
      await g.switchCreate(wt, name("feat/x"));
      expect(await gitT(wt.toString(), "branch", "--show-current")).toBe("feat/x");
      // 本体のブランチは変わらない
      expect(await gitT(clone.toString(), "branch", "--show-current")).toBe("main");
    },
    timeout,
  );
});

describe("TestDetachThenDeleteBranch", () => {
  it(
    "DetachThenDeleteBranch",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      const wt = fspath.newAbs(path.join(tempDir(), "wt"));
      await g.addDetachedWorktree(clone, wt, name("main"));
      await g.switchCreate(wt, name("feat/x"));

      // 作ったばかりのブランチから、origin/<base> の detached に戻す
      await g.detach(wt, name("main"));
      expect(await gitT(wt.toString(), "branch", "--show-current")).toBe("");
      expect(await gitT(wt.toString(), "rev-parse", "HEAD")).toBe(
        await gitT(clone.toString(), "rev-parse", "origin/main"),
      );
      // どの worktree も使っていないので消せ、同じ名前でもう一度作れる
      expect(await g.deleteBranchIfMerged(clone, name("feat/x"), name("main"))).toBe(true);
      await g.switchCreate(wt, name("feat/x"));
    },
    timeout,
  );
});

const dirtyFiles: Record<string, string> = { README: "書きかけ", "new.txt": "新しい" };

// dirtyDetachedWorktree は、追跡中の README を書き換え、新しいファイル new.txt を置いた detached の worktree を返す。
async function dirtyDetachedWorktree(g: Git, clone: fspath.Abs): Promise<fspath.Abs> {
  const wt = fspath.newAbs(path.join(tempDir(), "wt"));
  await g.addDetachedWorktree(clone, wt, name("main"));
  for (const [f, body] of Object.entries(dirtyFiles)) {
    writeFileSync(path.join(wt.toString(), f), body, { mode: 0o644 });
  }
  return wt;
}

// requireUncommittedKept は dirtyDetachedWorktree が書いた変更が、どちらも残っていることを確かめる。
function requireUncommittedKept(wt: fspath.Abs): void {
  for (const [f, want] of Object.entries(dirtyFiles)) {
    expect(readFileSync(path.join(wt.toString(), f), "utf8")).toBe(want);
  }
}

// ブランチを切る前にシェルで編集していても、その変更を持ったままブランチに移る。
describe("TestSwitchCreateKeepsUncommitted", () => {
  it(
    "SwitchCreateKeepsUncommitted",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      const wt = await dirtyDetachedWorktree(g, clone);

      await g.switchCreate(wt, name("align-url"));
      requireUncommittedKept(wt);
      expect(await gitT(wt.toString(), "symbolic-ref", "HEAD")).toBe("refs/heads/align-url");
    },
    timeout,
  );
});

// ブランチを切ったあとの保存に失敗して取り消すとき、HEAD も中身も動かさず、同じ名前でやり直せる。
describe("TestUndoSwitchCreateKeepsWork", () => {
  const cases: [string, boolean][] = [
    ["origin/<base> はそのまま", false],
    ["origin/<base> が進み、未コミットの変更とぶつかる", true],
  ];
  for (const [title, moveBase] of cases) {
    it(
      title,
      async () => {
        const { clone } = await newOriginAndClone();
        const g = new Git();
        const wt = await dirtyDetachedWorktree(g, clone);
        const br = name("align-url");
        await commitFile(wt.toString(), "committed.txt");
        if (moveBase) {
          writeFileSync(path.join(clone.toString(), "README"), "origin の変更", { mode: 0o644 });
          await gitT(clone.toString(), "commit", "-am", "move");
          await gitT(clone.toString(), "push", "origin", "main");
        }
        const commit = await gitT(wt.toString(), "rev-parse", "HEAD");
        const status = await gitT(wt.toString(), "status", "--porcelain");
        await g.switchCreate(wt, br);

        await g.undoSwitchCreate(wt, br);
        expect(await gitT(wt.toString(), "rev-parse", "HEAD")).toBe(commit);
        // detached のはず
        expect(await gitT(wt.toString(), "branch", "--show-current")).toBe("");
        expect(await gitT(wt.toString(), "status", "--porcelain")).toBe(status);
        requireUncommittedKept(wt);
        // コミットしたファイルが消えていない
        expect(existsSync(path.join(wt.toString(), "committed.txt"))).toBe(true);
        expect(await g.branchExists(clone, br)).toBe(false);
        // 作り直せる
        await g.switchCreate(wt, br);
      },
      timeout,
    );
  }
});

// worktree が思っているブランチにいなければ、何も変えない。
describe("TestUndoSwitchCreateOnOtherBranch", () => {
  it(
    "UndoSwitchCreateOnOtherBranch",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      const wt = await dirtyDetachedWorktree(g, clone);
      const br = name("align-url");
      const other = name("other");
      await gitT(clone.toString(), "branch", br.toString());

      // detached なので投げる
      expect(await rejection(g.undoSwitchCreate(wt, br))).toBeInstanceOf(Error);
      await g.switchCreate(wt, other);
      // 別のブランチにいるので投げる
      const e = await rejection(g.undoSwitchCreate(wt, br));
      expect((e as Error).message).toBe(
        `${wt.toString()} は align-url ではなく refs/heads/other にいるため、取り消せません`,
      );
      expect(await gitT(wt.toString(), "branch", "--show-current")).toBe(other.toString());
      // align-url を消していない
      expect(await g.branchExists(clone, br)).toBe(true);
    },
    timeout,
  );
});

describe("TestDirtiness", () => {
  it(
    "Dirtiness",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      const wt = fspath.newAbs(path.join(tempDir(), "wt"));
      await g.addDetachedWorktree(clone, wt, name("main"));
      await g.switchCreate(wt, name("feat/x"));
      // 最初は clean のはず
      expect((await g.dirtiness(wt)).isClean()).toBe(true);
      expect((await g.dirtiness(wt)).submodules).toBe(false);

      writeFileSync(path.join(wt.toString(), "new.txt"), "x", { mode: 0o644 });
      let d = await g.dirtiness(wt);
      expect([d.uncommitted.length, d.unpushed]).toEqual([1, 0]);

      await gitT(wt.toString(), "add", "new.txt");
      await gitT(wt.toString(), "commit", "-m", "new");
      d = await g.dirtiness(wt);
      expect([d.uncommitted.length, d.unpushed]).toEqual([0, 1]);

      await gitT(wt.toString(), "push", "origin", "feat/x");
      expect((await g.dirtiness(wt)).isClean()).toBe(true);
    },
    timeout,
  );
});

// ブランチを切る前にコミットしてしまっても、閉じるときに気づけるよう数える。
describe("TestDirtinessCountsDetachedCommits", () => {
  it(
    "DirtinessCountsDetachedCommits",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      const wt = fspath.newAbs(path.join(tempDir(), "wt"));
      await g.addDetachedWorktree(clone, wt, name("main"));
      expect((await g.dirtiness(wt)).isClean()).toBe(true);
      await commitFile(wt.toString(), "extra");
      const d = await g.dirtiness(wt);
      expect([d.uncommitted.length, d.unpushed]).toEqual([0, 1]);
    },
    timeout,
  );
});

describe("TestDeleteBranchIfMerged", () => {
  it(
    "DeleteBranchIfMerged",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();

      await gitT(clone.toString(), "branch", "merged");
      expect(await g.deleteBranchIfMerged(clone, name("merged"), name("main"))).toBe(true);
      // 消えている
      expect(await g.branchExists(clone, name("merged"))).toBe(false);

      await gitT(clone.toString(), "switch", "-c", "unmerged");
      await commitFile(clone.toString(), "extra");
      await gitT(clone.toString(), "switch", "main");
      expect(await g.deleteBranchIfMerged(clone, name("unmerged"), name("main"))).toBe(false);
      // 残っている
      expect(await g.branchExists(clone, name("unmerged"))).toBe(true);
    },
    timeout,
  );
});

describe("TestRemoveWorktree", () => {
  it(
    "RemoveWorktree",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      const wt = fspath.newAbs(path.join(tempDir(), "wt"));
      await g.addDetachedWorktree(clone, wt, name("main"));
      writeFileSync(path.join(wt.toString(), "dirty"), "x", { mode: 0o644 });
      await gitT(wt.toString(), "add", "dirty");
      // force なしで未コミットがあるので消せない
      const e = await rejection(g.removeWorktree(clone, wt, false));
      expect((e as Error).message).toStartWith(
        `git -C ${clone.toString()} worktree remove ${wt.toString()}: exit status `,
      );
      await g.removeWorktree(clone, wt, true);
      expect(existsSync(wt.toString())).toBe(false);
    },
    timeout,
  );
});

describe("TestDeleteBranchIfMergedIgnoresSameNamedTag", () => {
  it(
    "DeleteBranchIfMergedIgnoresSameNamedTag",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      await gitT(clone.toString(), "tag", "feat"); // origin/main と同じ位置のタグ
      await gitT(clone.toString(), "switch", "-c", "feat");
      await commitFile(clone.toString(), "extra");
      await gitT(clone.toString(), "switch", "main");
      expect(await g.deleteBranchIfMerged(clone, name("feat"), name("main"))).toBe(false);
      // ブランチが消えていない
      expect(await gitT(clone.toString(), "rev-parse", "--verify", "refs/heads/feat")).not.toBe("");
    },
    timeout,
  );
});

describe("TestDeleteBranchIfMergedKeepsBase", () => {
  it(
    "DeleteBranchIfMergedKeepsBase",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      await gitT(clone.toString(), "switch", "-c", "other");
      expect(await g.deleteBranchIfMerged(clone, name("main"), name("main"))).toBe(false);
      // base が消えていない
      expect(await g.branchExists(clone, name("main"))).toBe(true);
    },
    timeout,
  );
});

// worktreeOnBranchThenRemoveDir は feat/x の worktree を作り、コミットを 1 つ積んでから worktree のディレクトリを消す。
async function worktreeOnBranchThenRemoveDir(clone: fspath.Abs): Promise<fspath.Abs> {
  const g = new Git();
  const wt = fspath.newAbs(path.join(tempDir(), "wt"));
  await g.addDetachedWorktree(clone, wt, name("main"));
  await g.switchCreate(wt, name("feat/x"));
  await commitFile(wt.toString(), "new.txt");
  rmSync(wt.toString(), { recursive: true, force: true });
  return wt;
}

describe("TestBranchDirtinessWithoutWorktree", () => {
  it(
    "BranchDirtinessWithoutWorktree",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      await worktreeOnBranchThenRemoveDir(clone);

      // worktree が無くても未 push を数えるはず
      const d = await g.branchDirtiness(clone, name("feat/x"));
      expect(d.uncommitted).toEqual([]);
      expect(d.unpushed).toBe(1);

      await gitT(clone.toString(), "push", "origin", "feat/x");
      expect((await g.branchDirtiness(clone, name("feat/x"))).isClean()).toBe(true);

      // ブランチが無ければ 0
      expect((await g.branchDirtiness(clone, name("nope"))).isClean()).toBe(true);
    },
    timeout,
  );
});

describe("status.showUntrackedFiles=no", () => {
  it(
    "未追跡のファイルも未コミットの変更に数える",
    async () => {
      const { clone } = await newOriginAndClone();
      await gitT(clone.toString(), "config", "status.showUntrackedFiles", "no");
      await Bun.write(clone.join("new.txt").toString(), "x");
      expect((await new Git().dirtiness(clone)).uncommitted).toEqual(["?? new.txt"]);
    },
    timeout,
  );
});

describe("countStray", () => {
  it(
    "どのブランチにも origin にも無いコミットだけを数える",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      const wt = clone.dir().join("stray");
      await g.addDetachedWorktree(clone, wt, name("main"));
      await g.switchCreate(wt, name("feat/y"));
      const commit = () => gitT(wt.toString(), "commit", "--allow-empty", "-m", "x");
      await commit();
      expect(await g.countStray(wt)).toBe(0);
      await gitT(wt.toString(), "switch", "--detach");
      await commit();
      expect(await g.countStray(wt)).toBe(1);
      // 別のブランチに残っていれば数えない
      await gitT(wt.toString(), "branch", "other");
      expect(await g.countStray(wt)).toBe(0);
    },
    timeout,
  );
});

describe("TestPruneWorktreesThenDeleteBranch", () => {
  it(
    "PruneWorktreesThenDeleteBranch",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      await worktreeOnBranchThenRemoveDir(clone);
      await gitT(clone.toString(), "push", "origin", "feat/x:main");
      await gitT(clone.toString(), "fetch", "origin");

      await g.pruneWorktrees(clone);
      // 登録が残っていると branch -D は断られる
      expect(await g.deleteBranchIfMerged(clone, name("feat/x"), name("main"))).toBe(true);
    },
    timeout,
  );
});

describe("TestDeleteBranchIfMergedMissingBranch", () => {
  it(
    "DeleteBranchIfMergedMissingBranch",
    async () => {
      const { clone } = await newOriginAndClone();
      // 前の Close がブランチを消したあとで失敗し、やり直したとき。消し済みとして扱う
      expect(await new Git().deleteBranchIfMerged(clone, name("gone"), name("main"))).toBe(false);
    },
    timeout,
  );
});

// 子が出力を持ったまま残っても、git の実行が成功として返ること(Windows 以外)
describe("子が出力を持ったまま残っても git の実行は返る", () => {
  test.skipIf(!hasGit || process.platform === "win32")(
    "git が 0 で終われば、子が出力を閉じるのを待たずに成功として返す",
    async () => {
      isolate();
      const pidFile = path.join(tempDir(), "pid");
      try {
        // git は 0 で終わるが、子(ssh の ControlPersist のようなもの)が出力を持ったまま残る。
        // 子は長く残し、waitDelay(2 秒)との差を大きくとって、負荷が高くても揺れないようにする
        const start = Date.now();
        const out = await run(["-c", `alias.hold=!sleep 60 & echo $! > '${pidFile}'; echo ok`, "hold"]);
        expect(trimSpace(out)).toBe("ok");
        // 子が出力を閉じるまで待っていない
        expect(Date.now() - start).toBeLessThan(30_000);
      } finally {
        if (existsSync(pidFile)) {
          const pid = Number.parseInt(readFileSync(pidFile, "utf8"), 10);
          if (pid > 0) {
            try {
              process.kill(pid, "SIGKILL");
            } catch {
              // もう終わっている
            }
          }
        }
      }
    },
    timeout,
  );
});

// パスに空白・日本語・' があっても、引数をシェルに通さないので同じに動く。
describe("Review Focus", () => {
  it(
    "空白と日本語を含むディレクトリのリポで worktree を作ってブランチを切れる",
    async () => {
      const root = path.join(tempDir(), "作業 dir");
      const { clone } = await newOriginAndClone(root, "app");
      const g = new Git();
      const wt = fspath.newAbs(path.join(root, "it's 作業ツリー"));
      await g.addDetachedWorktree(clone, wt, name("main"));
      await g.switchCreate(wt, name("feat/x"));
      expect(await gitT(wt.toString(), "branch", "--show-current")).toBe("feat/x");
      expect((await g.dirtiness(wt)).isClean()).toBe(true);

      writeFileSync(path.join(wt.toString(), "メモ.txt"), "x", { mode: 0o644 });
      const d = await g.dirtiness(wt);
      expect([d.uncommitted.length, d.unpushed]).toEqual([1, 0]);
    },
    timeout,
  );

  it(
    "取り消すと、gh に聞かずに取り消しのエラーで終わる",
    async () => {
      const { clone } = await newOriginAndClone();
      let called = false;
      const g = new Git(async () => {
        called = true;
        throw new Error("gh を呼んではいけない");
      });
      const ac = new AbortController();
      ac.abort();
      const e = await rejection(g.defaultBranch(clone, ac.signal));
      expect(e).not.toBeInstanceOf(NotFoundError);
      expect((e as DOMException).name).toBe("AbortError");
      expect(((await rejection(g.fetch(clone, ac.signal))) as DOMException).name).toBe("AbortError");
      expect(called).toBe(false);
    },
    timeout,
  );
});

// gitDirs は worktree の git の置き場と、本体と共通の置き場を絶対パスで返す。
describe("TestGitDirs", () => {
  it(
    "足した worktree の置き場は本体の .git/worktrees の下にある",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      const wt = fspath.newAbs(path.join(tempDir(), "wt"));
      await g.addDetachedWorktree(clone, wt, name("main"));
      const got = await g.gitDirs(wt);
      // native は Windows の短い名前(RUNNER~1 など)も長い名前に直すので、git が返す長い名前と比べられる
      const real = (p: fspath.Abs) => realpathSync.native(p.toString());
      const common = realpathSync.native(path.join(clone.toString(), ".git"));
      expect([real(got.gitDir), real(got.commonDir)]).toEqual([path.join(common, "worktrees", "wt"), common]);
    },
    timeout,
  );

  it(
    "git のリポでなければ、git の理由を残して ConflictError で包む",
    async () => {
      isolate();
      const dir = fspath.newAbs(tempDir());
      const e = await rejection(new Git().gitDirs(dir));
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as Error).message).toContain("not a git repository");
      expect((e as Error).message).not.toContain("rev-parse");
    },
    timeout,
  );
});

describe("deleteBranch", () => {
  it(
    "取り込んでいないブランチも消し、もう無ければ何もしない",
    async () => {
      const { clone } = await newOriginAndClone();
      const g = new Git();
      await gitT(clone.toString(), "switch", "-c", "unmerged");
      await commitFile(clone.toString(), "extra");
      await gitT(clone.toString(), "switch", "main");

      await g.deleteBranch(clone, name("unmerged"));
      expect(await g.branchExists(clone, name("unmerged"))).toBe(false);
      await g.deleteBranch(clone, name("unmerged"));
    },
    timeout,
  );
});

test.skipIf(!hasGit || cannotSymlink)(
  "fetch は、FETCH_HEAD がリンクでも、その先を書き換えない",
  async () => {
    const { clone } = await newOriginAndClone();
    const [dir, other] = [clone.toString(), clone.join("other").toString()];
    writeFileSync(other, "x");
    symlinkSync(other, path.join(dir, ".git", "FETCH_HEAD"));
    await gitT(dir, "update-ref", "-d", "refs/remotes/origin/main");
    await new Git().fetch(clone);
    expect(readFileSync(other, "utf8")).toBe("x");
    expect(await gitT(dir, "rev-parse", "origin/main")).toBe(await gitT(dir, "rev-parse", "HEAD"));
  },
  timeout,
);

// markerCommand は marker を作るだけの無害なコマンド。中のリポの設定に置き、動かされたかを確かめる。
function markerCommand(marker: string): string {
  const js = `require('fs').writeFileSync('${marker.replaceAll("\\", "/")}','')`;
  return `"${process.execPath.replaceAll("\\", "/")}" -e "${js}"`;
}

// addSubmodule は clone に取り出し済みのサブモジュール sub を足して push し、その取り込み元を返す。
async function addSubmodule(clone: string): Promise<string> {
  const lib = path.join(tempDir(), "lib");
  await gitT(clone, "init", "-b", "main", lib);
  await commitFile(lib, "f");
  await gitT(clone, "-c", "protocol.file.allow=always", "submodule", "add", lib, "sub");
  await gitT(clone, "commit", "-m", "sub");
  await gitT(clone, "push", "origin", "main");
  return lib;
}

it(
  "未コミットと変更数は、作業フォルダの中のリポの設定を読まず、指すコミットの変化は数える",
  async () => {
    const { clone } = await newOriginAndClone();
    const g = new Git();
    const wt = fspath.newAbs(path.join(tempDir(), "wt"));
    await g.addDetachedWorktree(clone, wt, name("main"));
    await g.switchCreate(wt, name("feat/x"));
    const inner = wt.join("sub").toString();
    await gitT(wt.toString(), "init", "-b", "main", inner);
    await commitFile(inner, "f");
    await gitT(wt.toString(), "add", "sub");
    await gitT(wt.toString(), "commit", "-m", "gitlink");
    await commitFile(inner, "g");
    writeFileSync(
      path.join(wt.toString(), ".gitmodules"),
      '[submodule "sub"]\n path = sub\n url = .\n ignore = none\n',
    );
    const marker = path.join(tempDir(), "marker");
    await gitT(inner, "config", "core.fsmonitor", markerCommand(marker));
    await gitT(inner, "config", "filter.x.clean", markerCommand(marker));
    appendFileSync(path.join(inner, ".git", "info", "attributes"), "* filter=x\n");
    writeFileSync(path.join(inner, "f"), "changed");

    expect((await g.dirtiness(wt)).uncommitted).toContain(" M sub");
    expect((await g.changes(wt, name("feat/x"), name("main"))).uncommitted).toBe(2);
    expect(existsSync(marker)).toBe(false);
  },
  timeout,
);

it(
  "fetch は、サブモジュールの中を取りに行かない",
  async () => {
    const { origin, clone } = await newOriginAndClone();
    const dir = clone.toString();
    const lib = await addSubmodule(dir);
    // 別の clone でサブモジュールの指すコミットを進めて push する
    const other = path.join(tempDir(), "other");
    await gitT(dir, "clone", origin.toString(), other);
    await commitFile(lib, "g");
    const head = await gitT(lib, "rev-parse", "HEAD");
    await gitT(other, "update-index", "--cacheinfo", `160000,${head},sub`);
    await gitT(other, "commit", "-m", "bump");
    await gitT(other, "push", "origin", "main");
    const marker = path.join(tempDir(), "marker");
    const sub = clone.join("sub").toString();
    await gitT(sub, "config", "protocol.file.allow", "always");
    await gitT(sub, "config", "remote.origin.uploadpack", `${markerCommand(marker)}; git-upload-pack`);

    await new Git().fetch(clone);
    expect(existsSync(marker)).toBe(false);
    expect(await gitT(dir, "rev-parse", "origin/main")).toBe(await gitT(other, "rev-parse", "HEAD"));
  },
  timeout,
);

describe("中身のあるサブモジュールを見分け、その worktree も消せる", () => {
  const cases: [string, boolean, (sub: string) => Promise<unknown>][] = [
    ["取り出していない", false, async () => {}],
    ["取り出した", true, (sub) => gitT(sub, "-c", "protocol.file.allow=always", "submodule", "update", "--init", ".")],
    [
      "中に未コミットの変更がある",
      true,
      async (sub) => {
        await gitT(sub, "-c", "protocol.file.allow=always", "submodule", "update", "--init", ".");
        writeFileSync(path.join(sub, "f"), "changed");
      },
    ],
    [
      "フォルダでなくファイル(読めない)",
      true,
      async (sub) => {
        rmSync(sub, { recursive: true });
        writeFileSync(sub, "x");
      },
    ],
  ];
  for (const [label, want, arrange] of cases) {
    it(
      label,
      async () => {
        const { clone } = await newOriginAndClone();
        await addSubmodule(clone.toString());
        const g = new Git();
        const wt = fspath.newAbs(path.join(tempDir(), "wt"));
        await g.addDetachedWorktree(clone, wt, name("main"));
        await arrange(wt.join("sub").toString());
        expect((await g.dirtiness(wt)).submodules).toBe(want);
        await g.removeWorktree(clone, wt, true);
        expect(existsSync(wt.toString())).toBe(false);
        expect(await gitT(clone.toString(), "worktree", "list")).not.toContain(
          path.basename(path.dirname(wt.toString())),
        );
      },
      timeout,
    );
  }
});

it(
  "本体の .git に commondir があれば git を流さず、worktree は今までどおり調べる",
  async () => {
    const { clone } = await newOriginAndClone();
    const g = new Git(async () => {
      throw new Error("gh を呼んではいけない");
    });
    const wt = fspath.newAbs(path.join(tempDir(), "wt"));
    await g.addDetachedWorktree(clone, wt, name("main"));
    const [other, marker] = [path.join(tempDir(), "other"), path.join(tempDir(), "marker")];
    await gitT(clone.toString(), "init", "-b", "main", other);
    await gitT(other, "config", "core.fsmonitor", markerCommand(marker));
    writeFileSync(path.join(clone.toString(), ".git", "commondir"), path.join(other, ".git"));

    const calls = [() => g.fetch(clone), () => g.branchDirtiness(clone, name("main")), () => g.defaultBranch(clone)];
    for (const call of calls) {
      const e = await rejection(call());
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as Error).message).toBe(`${refused} が書き換えられています(commondir があります)`);
    }
    expect(existsSync(marker)).toBe(false);
    expect((await g.dirtiness(wt)).isClean()).toBe(true);
  },
  timeout,
);

// フォルダのリンクは、Windows でも作れる junction にする。列は、.git の中でリンクにする所、ファイルか、断る操作
for (const [rel, isFile, op] of [
  ["logs/refs/remotes", false, "fetch"],
  ["logs/refs/remotes/origin/main", true, "fetch"],
  ["refs/remotes/origin", false, "fetch"],
  ["logs/refs/heads", false, "switchCreate"],
  ["worktrees/wt/logs/HEAD", true, "switchCreate"],
  ["logs/refs/heads", false, "undoSwitchCreate"],
  ["logs/refs/heads", false, "deleteBranch"],
  ["logs/refs/heads", false, "removeWorktree"],
  ["packed-refs", true, "fetch"],
  ["logs/refs/heads", false, "addDetachedWorktree"],
  ["logs/refs/heads", false, "deleteBranchIfMerged"],
] as const) {
  test.skipIf(!hasGit || (isFile && cannotSymlink))(
    `${op} は、.git/${rel} がリンクなら断り、その先を変えない`,
    async () => {
      const { origin, clone } = await newOriginAndClone();
      const g = new Git();
      const wt = fspath.newAbs(path.join(tempDir(), "wt"));
      await g.addDetachedWorktree(clone, wt, name("main"));
      // fetch が記録と参照を書くように、origin にブランチを足す
      await gitT(origin.toString(), "branch", "new", "main");
      const b = name("feat/x");
      if (op === "undoSwitchCreate") await g.switchCreate(wt, b);
      else if (op !== "switchCreate") await gitT(clone.toString(), "branch", b.toString());
      if (rel === "packed-refs") await gitT(clone.toString(), "pack-refs", "--all");
      const added = fspath.newAbs(path.join(tempDir(), "added"));
      const ops = {
        addDetachedWorktree: () => g.addDetachedWorktree(clone, added, name("main")),
        deleteBranchIfMerged: () => g.deleteBranchIfMerged(clone, b, name("main")),
        fetch: () => g.fetch(clone),
        switchCreate: () => g.switchCreate(wt, b),
        undoSwitchCreate: () => g.undoSwitchCreate(wt, b),
        deleteBranch: () => g.deleteBranch(clone, b),
        removeWorktree: () => g.removeWorktree(clone, wt, true),
      };
      // ブランチの有無、作業フォルダの HEAD(消えていれば投げる)、足す作業フォルダの有無
      const state = async () => [
        await gitT(clone.toString(), "branch", "--list", b.toString()),
        await gitT(wt.toString(), "rev-parse", "--abbrev-ref", "HEAD"),
        existsSync(added.toString()),
      ];
      const link = path.join(clone.toString(), ".git", rel);
      const moved = path.join(tempDir(), "moved");
      mkdirSync(path.dirname(link), { recursive: true });
      if (existsSync(link)) renameSync(link, moved);
      else writeFileSync(moved, "x");
      rmSync(link, { force: true });
      symlinkSync(moved, link, isFile ? "file" : "junction");
      const content = () =>
        isFile
          ? readFileSync(moved, "utf8")
          : readdirSync(moved, { recursive: true, encoding: "utf8" }).toSorted(compare);
      const before = [content(), await state()];

      const e = await rejection(ops[op]());
      expect((e as Error).message).toBe(linked);
      expect([content(), await state()]).toEqual(before);
    },
    timeout,
  );
}

// root と Windows では、読めないフォルダを作れない
test.skipIf(!hasGit || process.platform === "win32" || process.getuid?.() === 0)(
  "本体の .git を確かめられなければ、パスを出さずに断る",
  async () => {
    const { clone } = await newOriginAndClone();
    const logs = clone.join(".git", "logs").toString();
    chmodSync(logs, 0);
    try {
      const e = await rejection(new Git().fetch(clone));
      expect((e as Error).message).toBe(`${refused} を確かめられません`);
    } finally {
      chmodSync(logs, 0o755);
    }
  },
  timeout,
);
