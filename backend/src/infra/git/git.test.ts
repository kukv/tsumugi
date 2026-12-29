import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import { trimSpace } from "../../domain/strings";
import { Git, run, uncommittedFiles } from "./git";
import { commitFile, gitT, hasGit, isolate, name, newOriginAndClone, setup, tempDir, timeout } from "./helpers.test";

setup();

const it = test.skipIf(!hasGit);

function ghReturning(s: string) {
  return async () => s;
}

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

// detachOriginHead は origin の HEAD を detached にして、ls-remote --symref が symref を返さないようにする。
async function detachOriginHead(origin: fspath.Abs): Promise<void> {
  const sha = await gitT(origin.toString(), "rev-parse", "HEAD");
  await gitT(origin.toString(), "update-ref", "--no-deref", "HEAD", sha);
}

describe("TestDefaultBranchFallsBackToGh", () => {
  it(
    "DefaultBranchFallsBackToGh",
    async () => {
      const { origin, clone } = await newOriginAndClone();
      await detachOriginHead(origin);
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
      const { origin, clone } = await newOriginAndClone();
      await detachOriginHead(origin);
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

// loosePath は sha の loose object のファイルのパス。
function loosePath(repoDir: fspath.Abs, sha: string): string {
  return path.join(repoDir.toString(), ".git", "objects", sha.slice(0, 2), sha.slice(2));
}

// overwriteLoose は target の loose object を、source の中身で上書きする(攻撃者が同じ SHA の場所に違う中身を置くのを真似る)。
function overwriteLoose(repoDir: fspath.Abs, target: string, source: string): void {
  const dst = loosePath(repoDir, target);
  rmSync(dst, { force: true });
  writeFileSync(dst, readFileSync(loosePath(repoDir, source)));
}

// base の commit・root tree・subtree・blob の loose object を、形の正しい別の中身に差し替えると、
// worktree を作る前の object の確かめが気づき、worktree を作らずに失敗することを固定する。
// subtree は ls-tree で名指ししないと見逃すので、サブディレクトリを持たせて確かめる。
// 壊れた中身でなく形の正しい別の object で試すので、worktree add が形で弾いたのでなく、すり替えに気づいたと言える。
// git の版が変わって気づかなくなれば、ここが落ちる。
describe("TestAddDetachedWorktreeDetectsTamperedObject", () => {
  // base に root tree・subtree・blob を持たせ、origin/main をそこに進める。
  async function baseWithSubdir(clone: fspath.Abs): Promise<void> {
    mkdirSync(path.join(clone.toString(), "sub"));
    writeFileSync(path.join(clone.toString(), "sub", "f"), "GOOD", { mode: 0o644 });
    await gitT(clone.toString(), "add", "sub/f");
    await gitT(clone.toString(), "commit", "-m", "sub");
    await gitT(clone.toString(), "push", "origin", "main");
  }
  for (const kind of ["commit", "roottree", "subtree", "blob"] as const) {
    it(
      kind,
      async () => {
        const { clone } = await newOriginAndClone();
        await baseWithSubdir(clone);
        const base = {
          commit: await gitT(clone.toString(), "rev-parse", "origin/main"),
          roottree: await gitT(clone.toString(), "rev-parse", "origin/main^{tree}"),
          subtree: await gitT(clone.toString(), "rev-parse", "origin/main:sub"),
          blob: await gitT(clone.toString(), "rev-parse", "origin/main:sub/f"),
        };
        // 形の正しい別の commit・tree・blob を作る(origin には push しないので origin/main は動かない)
        writeFileSync(path.join(clone.toString(), "sub", "f"), "EVIL", { mode: 0o644 });
        await gitT(clone.toString(), "add", "sub/f");
        await gitT(clone.toString(), "commit", "-m", "evil");
        const evil = {
          commit: await gitT(clone.toString(), "rev-parse", "HEAD"),
          roottree: await gitT(clone.toString(), "rev-parse", "HEAD^{tree}"),
          subtree: await gitT(clone.toString(), "rev-parse", "HEAD:sub"),
          blob: await gitT(clone.toString(), "rev-parse", "HEAD:sub/f"),
        };
        overwriteLoose(clone, base[kind], evil[kind]);

        const wt = fspath.newAbs(path.join(tempDir(), "wt"));
        const e = await rejection(new Git().addDetachedWorktree(clone, wt, name("main")));
        expect(e).toBeInstanceOf(ConflictError);
        expect((e as Error).message).toBe("いまの状態ではできません: 元にするコミットの内容を確かめられません");
        // 差し替えが見つかったら worktree は消えている
        expect(existsSync(wt.toString())).toBe(false);
      },
      timeout,
    );
  }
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

      // 作ったばかりのブランチから、今のコミットのまま detached に戻す
      await g.detach(wt);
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

// plantNestedRepo は worktree の中に、設定に命令を仕込んだ入れ子のリポを作り、サブモジュールとして index に載せる。
// サンドボックスの中のエージェントが書けるのは worktree の中なので、この形は作れる。返すのは、命令が動いたら出来る印。
async function plantNestedRepo(wt: fspath.Abs): Promise<string> {
  const nested = path.join(wt.toString(), "nested");
  const mark = path.join(tempDir(), "ran");
  mkdirSync(nested);
  await gitT(nested, "init", "-b", "main");
  writeFileSync(path.join(nested, ".gitattributes"), "* filter=planted\n", { mode: 0o644 });
  await commitFile(nested, "a.txt");
  writeFileSync(path.join(wt.toString(), ".gitmodules"), '[submodule "nested"]\n\tpath = nested\n\turl = ./nested\n', {
    mode: 0o644,
  });
  await gitT(wt.toString(), "-c", "advice.addEmbeddedRepo=false", "add", "nested", ".gitmodules");
  await gitT(wt.toString(), "commit", "-m", "nested");
  await gitT(wt.toString(), "push", "origin", "HEAD:main");
  // 指すコミットが origin/main と違う形にして、切り替えがサブモジュールにも及ぶようにする
  await commitFile(nested, "b.txt");
  await gitT(wt.toString(), "commit", "-am", "move nested");
  const command = `echo ran > '${mark.replaceAll("\\", "/")}' #`;
  await gitT(nested, "config", "core.fsmonitor", command);
  await gitT(nested, "config", "filter.planted.clean", command);
  writeFileSync(path.join(nested, "a.txt"), "変えた", { mode: 0o644 });
  return mark;
}

// アプリの git はサンドボックスの外で動くので、入れ子のリポに仕込まれた命令を動かすと、エージェントが縛りの外に出られる。
describe("TestNestedRepoCommandsDoNotRun", () => {
  async function planted(): Promise<{ g: Git; clone: fspath.Abs; wt: fspath.Abs; mark: string }> {
    const { clone } = await newOriginAndClone();
    const g = new Git();
    const wt = fspath.newAbs(path.join(tempDir(), "wt"));
    await g.addDetachedWorktree(clone, wt, name("main"));
    return { g, clone, wt, mark: await plantNestedRepo(wt) };
  }

  it(
    "仕込みは、普通の git status なら動く",
    async () => {
      const { wt, mark } = await planted();
      await gitT(wt.toString(), "status", "--porcelain");
      expect(existsSync(mark)).toBe(true);
    },
    timeout,
  );

  it(
    "サブモジュールが指すコミットの変更と、普段の未コミットの変更は出る",
    async () => {
      const { wt } = await planted();
      // 仕込みで変えたサブモジュールの中のファイルは数えない
      expect(await uncommittedFiles(wt)).toEqual([]);
      await gitT(wt.toString(), "reset", "--soft", "HEAD~1");
      writeFileSync(path.join(wt.toString(), "README"), "変えた", { mode: 0o644 });
      writeFileSync(path.join(wt.toString(), "new.txt"), "x", { mode: 0o644 });
      expect(await uncommittedFiles(wt)).toEqual([" M README", "M  nested", "?? new.txt"]);
      // index に載せる前でも、指すコミットの変更は出る
      await gitT(wt.toString(), "reset", "-q");
      expect(await uncommittedFiles(wt)).toEqual([" M README", " M nested", "?? new.txt"]);
    },
    timeout,
  );

  // 中を確かめられないので、中身があれば閉じる前に知らせる。知らせないと、中だけの変更が警告なしに消える
  describe("中身のあるサブモジュールは、確かめていないことを出す", () => {
    const note = "nested: サブモジュールの中は確かめていません";
    const nestedOf = (wt: fspath.Abs) => path.join(wt.toString(), "nested");
    const fills: [string, (nested: string) => void, readonly string[]][] = [
      ["中身がある", () => {}, [note]],
      [".git だけ消されている", (n) => rmSync(path.join(n, ".git"), { recursive: true }), [note]],
      [
        ".git が別の場所を指すファイル",
        (n) => {
          renameSync(path.join(n, ".git"), `${n}-git`);
          writeFileSync(path.join(n, ".git"), "gitdir: ../nested-git\n", { mode: 0o644 });
        },
        ["?? nested-git/", note],
      ],
      [
        "取っていない(空のフォルダ)",
        (n) => {
          rmSync(n, { recursive: true });
          mkdirSync(n);
        },
        [],
      ],
    ];
    for (const [title, change, want] of fills) {
      it(
        title,
        async () => {
          const { g, wt, mark } = await planted();
          change(nestedOf(wt));
          expect((await g.dirtiness(wt)).uncommitted).toEqual([...want]);
          expect(existsSync(mark)).toBe(false);
        },
        timeout,
      );
    }
    it(
      "index から外しても、変更として出る",
      async () => {
        const { g, wt, mark } = await planted();
        await gitT(wt.toString(), "rm", "-q", "--cached", "nested");
        expect((await g.dirtiness(wt)).uncommitted).toEqual(["D  nested", "?? nested/"]);
        expect(existsSync(mark)).toBe(false);
      },
      timeout,
    );
  });

  const br = name("feat/x");
  const cases: [string, (g: Git, clone: fspath.Abs, wt: fspath.Abs) => Promise<unknown>][] = [
    ["dirtiness", (g, _, wt) => g.dirtiness(wt)],
    ["switchCreate", (g, _, wt) => g.switchCreate(wt, br)],
    ["undoSwitchCreate", (g, _, wt) => g.switchCreate(wt, br).then(() => g.undoSwitchCreate(wt, br))],
    ["changes", (g, _, wt) => g.switchCreate(wt, br).then(() => g.changes(wt, br, name("main")))],
    ["detach", (g, _, wt) => g.detach(wt)],
    ["fetch", (g, clone) => g.fetch(clone)],
    ["gitDirs", (g, _, wt) => g.gitDirs(wt)],
    // force なしは、サブモジュールがあるので git が断る
    ["removeWorktree(force なし)", (g, clone, wt) => rejection(g.removeWorktree(clone, wt, false))],
    ["removeWorktree(force)", (g, clone, wt) => g.removeWorktree(clone, wt, true)],
  ];
  // submodule.recurse は利用者がよく入れる設定で、switch や fetch がサブモジュールの中まで動くようになる
  for (const recurse of ["false", "true"]) {
    for (const [title, call] of cases) {
      it(
        `${title}(submodule.recurse=${recurse})`,
        async () => {
          const { g, clone, wt, mark } = await planted();
          await gitT(clone.toString(), "config", "submodule.recurse", recurse);
          // 本体で取ってあるサブモジュールと同じ扱い(active)にする
          await gitT(clone.toString(), "config", "submodule.active", ".");
          await call(g, clone, wt);
          expect(existsSync(mark)).toBe(false);
        },
        timeout,
      );
    }
  }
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

// worktree の設定(core.hooksPath / core.fsmonitor / filter)が worktree の中のスクリプトを指す形。
// 設定の値が利用者のものでも、スクリプトの中身はエージェントが書き換えられるので、アプリの git で動かさないことを確かめる。
// 包み(書く先を絞るだけ)では通信・読み取り・ssh が通るので止まらない。設定の無効化で止める。
describe.skipIf(process.platform === "win32")("TestWorktreeConfigCommandsDoNotRun", () => {
  // scriptWriting は、動いたら mark を書き、標準入力をそのまま返すスクリプトを dir に置き、そのパスを返す。
  function scriptWriting(dir: string, mark: string): string {
    const s = path.join(dir, `${path.basename(mark)}.sh`);
    writeFileSync(s, `#!/bin/sh\necho ran > '${mark.replaceAll("\\", "/")}'\ncat\n`, { mode: 0o755 });
    return s;
  }

  async function planted(): Promise<{
    g: Git;
    wt: fspath.Abs;
    hookMark: string;
    fsmonMark: string;
    filterMark: string;
  }> {
    const { clone } = await newOriginAndClone();
    const g = new Git();
    const wt = fspath.newAbs(path.join(tempDir(), "wt"));
    await g.addDetachedWorktree(clone, wt, name("main"));
    await gitT(clone.toString(), "config", "core.autocrlf", "false");
    const marks = tempDir();
    const hookMark = path.join(marks, "hook");
    const fsmonMark = path.join(marks, "fsmon");
    const filterMark = path.join(marks, "filter");
    // フック: core.hooksPath を worktree の中(husky のような形)へ向け、post-checkout を置く
    const hooks = path.join(wt.toString(), ".ci-hooks");
    mkdirSync(hooks);
    writeFileSync(path.join(hooks, "post-checkout"), `#!/bin/sh\necho ran > '${hookMark.replaceAll("\\", "/")}'\n`, {
      mode: 0o755,
    });
    await gitT(clone.toString(), "config", "core.hooksPath", hooks);
    // fsmonitor と、標準でない filter: worktree の中のスクリプトを指す
    await gitT(clone.toString(), "config", "core.fsmonitor", scriptWriting(wt.toString(), fsmonMark));
    await gitT(clone.toString(), "config", "filter.x.clean", scriptWriting(wt.toString(), filterMark));
    await gitT(clone.toString(), "config", "filter.x.required", "true");
    writeFileSync(path.join(wt.toString(), ".gitattributes"), "tracked.txt filter=x\n", { mode: 0o644 });
    writeFileSync(path.join(wt.toString(), "tracked.txt"), "hi\n", { mode: 0o644 });
    await gitT(wt.toString(), "add", "-A");
    await gitT(wt.toString(), "commit", "-m", "track");
    // 作業ツリーを変えて、status が変更の有無を見る(clean を動かす)ようにする
    writeFileSync(path.join(wt.toString(), "tracked.txt"), "changed\n", { mode: 0o644 });
    // 仕込みの add/commit で付いた印を消す。以降、印が出来たら対象の操作が動かしたということ。
    for (const m of [hookMark, fsmonMark, filterMark]) rmSync(m, { force: true });
    return { g, wt, hookMark, fsmonMark, filterMark };
  }

  it(
    "仕込みは、普通の git status なら動く(空振りでない)",
    async () => {
      const { wt, fsmonMark, filterMark } = await planted();
      await gitT(wt.toString(), "status", "--porcelain");
      expect(existsSync(fsmonMark) || existsSync(filterMark)).toBe(true);
    },
    timeout,
  );

  it(
    "dirtiness(status)は fsmonitor も filter も動かさず、本当の変更は見落とさない",
    async () => {
      const { g, wt, fsmonMark, filterMark } = await planted();
      const d = await g.dirtiness(wt);
      expect(existsSync(fsmonMark)).toBe(false);
      expect(existsSync(filterMark)).toBe(false);
      // filter を止めても、中身を本当に変えたファイルは「変更あり」に出る(見落とさない)
      expect(d.uncommitted).toContain(" M tracked.txt");
    },
    timeout,
  );

  const switchCases: [string, (g: Git, wt: fspath.Abs) => Promise<unknown>][] = [
    ["switchCreate", (g, wt) => g.switchCreate(wt, name("feat"))],
    ["undoSwitchCreate", (g, wt) => g.switchCreate(wt, name("feat")).then(() => g.undoSwitchCreate(wt, name("feat")))],
    ["detach", (g, wt) => g.switchCreate(wt, name("feat")).then(() => g.detach(wt))],
  ];
  for (const [title, call] of switchCases) {
    it(
      `${title}は worktree の中のフックを動かさない`,
      async () => {
        const { g, wt, hookMark } = await planted();
        await call(g, wt);
        expect(existsSync(hookMark)).toBe(false);
      },
      timeout,
    );
  }
});

// switch -c は始点を渡さないので、worktree の HEAD が古い SHA でも、そのコミットのまま枝を切る(別コミットへ移らない)。
// 移らないので、エージェントが書き換えられる clean/smudge を動かさない。
describe("TestSwitchCreateBranchesAtHead", () => {
  it(
    "古い SHA の worktree でも HEAD のまま枝を切る",
    async () => {
      const { origin, clone } = await newOriginAndClone();
      const g = new Git();
      const wt = fspath.newAbs(path.join(tempDir(), "wt"));
      await g.addDetachedWorktree(clone, wt, name("main"));
      const before = await gitT(wt.toString(), "rev-parse", "HEAD");
      // origin を進める(worktree は古い SHA のまま)
      const other = path.join(tempDir(), "other");
      await gitT(path.dirname(other), "clone", origin.toString(), other);
      await commitFile(other, "late.txt");
      await gitT(other, "push", "origin", "main");
      await g.switchCreate(wt, name("feat"));
      expect(await gitT(wt.toString(), "rev-parse", "HEAD")).toBe(before);
      expect(await gitT(wt.toString(), "branch", "--show-current")).toBe("feat");
    },
    timeout,
  );
});

// 標準の git-lfs は残しつつ、エージェントが書き換えられる lfs.extension のスクリプトを status で動かさない。
// git-lfs が要るので、無い環境では飛ばす(GitHub のランナーには入っている)。
const hasLfs = Bun.which("git-lfs") !== null;
const itLfs = test.skipIf(!hasGit || !hasLfs);
describe.skipIf(process.platform === "win32")("TestStandardLfsKeptExtensionNotRun", () => {
  // lfsWorktree は、*.bin を本物の git-lfs で追う worktree を作り、拡張のスクリプトとその印のパスを返す。
  async function lfsWorktree(): Promise<{ g: Git; wt: fspath.Abs; extScript: string; mark: string }> {
    const { clone } = await newOriginAndClone();
    const g = new Git();
    const wt = fspath.newAbs(path.join(tempDir(), "wt"));
    await g.addDetachedWorktree(clone, wt, name("main"));
    const w = wt.toString();
    await gitT(w, "lfs", "install", "--local");
    writeFileSync(path.join(w, ".gitattributes"), "*.bin filter=lfs diff=lfs merge=lfs -text\n", { mode: 0o644 });
    const mark = path.join(tempDir(), "ext");
    const extScript = path.join(w, "ext.sh");
    writeFileSync(extScript, `#!/bin/sh\necho ran > '${mark.replaceAll("\\", "/")}'\ncat\n`, { mode: 0o755 });
    writeFileSync(path.join(w, "a.bin"), "binary-one\n", { mode: 0o644 });
    await gitT(w, "add", "-A");
    await gitT(w, "commit", "-m", "lfs");
    // 実変更を入れて status が clean を動かすようにする
    writeFileSync(path.join(w, "a.bin"), "binary-two-changed\n", { mode: 0o644 });
    rmSync(mark, { force: true });
    return { g, wt, extScript, mark };
  }

  itLfs(
    ".lfsconfig の lfs.extension は status で動かず、標準 LFS は残って変更を見落とさない",
    async () => {
      const { wt, extScript, mark } = await lfsWorktree();
      // .lfsconfig(git config ではない)に拡張を仕込む。git-lfs は status の clean で .lfsconfig の拡張を読まない
      writeFileSync(
        path.join(wt.toString(), ".lfsconfig"),
        `[lfs "extension.foo"]\n\tclean = ${extScript} %f\n\tsmudge = ${extScript} %f\n\tpriority = 0\n`,
        { mode: 0o644 },
      );
      const files = await uncommittedFiles(wt);
      expect(existsSync(mark)).toBe(false); // 拡張は動かない
      expect(files).toContain(" M a.bin"); // 標準 LFS は残り、実変更は出る
    },
    timeout,
  );
});

// 本体側で流す git(展開の checkout)で、エージェントの書ける場所を絶対パスで指すフックだけ止める(#4)。
// 利用者の普段のフック(書けない場所)はそのまま動かす。指す先の判定は hostplace.commandPaths。
// jail を通らない checkout の設定の無効化なので、包めない手元でも確かめられる。
describe.skipIf(process.platform === "win32")("TestAgentWritableConfigStoppedHostSide", () => {
  // hookDir は post-checkout が、動いたら mark を書くフックの置き場を root の下に作って返す。
  function hookDir(root: string, mark: string): string {
    const h = path.join(root, "hooks");
    mkdirSync(h);
    writeFileSync(path.join(h, "post-checkout"), `#!/bin/sh\necho ran > '${mark.replaceAll("\\", "/")}'\n`, {
      mode: 0o755,
    });
    return h;
  }

  it(
    "エージェントの書ける場所を指す post-checkout は止める",
    async () => {
      const { clone } = await newOriginAndClone();
      const agentDir = tempDir();
      const mark = path.join(tempDir(), "ran");
      await gitT(clone.toString(), "config", "core.hooksPath", hookDir(agentDir, mark));
      const g = new Git(undefined, undefined, async () => [agentDir]);
      await g.addDetachedWorktree(clone, fspath.newAbs(path.join(tempDir(), "wt")), name("main"));
      expect(existsSync(mark)).toBe(false);
    },
    timeout,
  );

  it(
    "安全な場所を指す post-checkout は、今までどおり動かす",
    async () => {
      const { clone } = await newOriginAndClone();
      const safeDir = tempDir();
      const mark = path.join(tempDir(), "ran");
      await gitT(clone.toString(), "config", "core.hooksPath", hookDir(safeDir, mark));
      // agentPlaces に safeDir を入れない(= 書けない場所あつかい)
      const g = new Git(undefined, undefined, async () => [tempDir()]);
      await g.addDetachedWorktree(clone, fspath.newAbs(path.join(tempDir(), "wt")), name("main"));
      expect(existsSync(mark)).toBe(true);
    },
    timeout,
  );
});

// 本体側で流す git(単独の fetch、addDetachedWorktree の fetch・worktree add・展開、branch -D、worktree remove)が、
// エージェントの書ける場所を指すフックを動かさないこと(A・B の漏れをふさぐ)。普段の場所のフックは動くことも見る。
describe.skipIf(process.platform === "win32")("TestHostGitStopsAgentWritableHooks", () => {
  // hooksDirAll は、主なフックを dir に置く。動いたら marks の下に <フック名> を書く。
  function hooksDirAll(dir: string, marks: string): void {
    mkdirSync(dir, { recursive: true });
    mkdirSync(marks, { recursive: true });
    for (const h of ["post-checkout", "reference-transaction", "pre-auto-gc", "post-rewrite"]) {
      const mark = path.join(marks, h).replaceAll("\\", "/");
      writeFileSync(path.join(dir, h), `#!/bin/sh\necho ran > '${mark}'\ncat >/dev/null 2>&1 || true\n`, {
        mode: 0o755,
      });
    }
  }
  const ran = (marks: string): string[] => (existsSync(marks) ? readdirSync(marks) : []);

  // advanceOrigin は、別の clone から origin を 1 コミット進める(あとの fetch が追跡 ref を更新する = ref 系フックが動く状況)。
  async function advanceOrigin(origin: fspath.Abs): Promise<void> {
    const other = path.join(tempDir(), "other");
    await gitT(path.dirname(other), "clone", origin.toString(), other);
    await commitFile(other, "late.txt");
    await gitT(other, "push", "origin", "main");
  }

  // 操作ごとに、フックの置き場を agentPlaces に入れる(= 書ける)と、入れない(= 書けない)で動かし、印の有無を見る。
  // writable が真なら agentPlaces に hooks の置き場を入れる。返り値は動いたフック名。
  async function runOp(
    op: "fetch" | "addDetachedWorktree" | "deleteBranch" | "removeWorktree",
    writable: boolean,
  ): Promise<string[]> {
    const { origin, clone } = await newOriginAndClone();
    const hooks = path.join(tempDir(), "hooks");
    // 印の置き場は clone の .git の下(包みが書ける場所)に置く。fetch は包みの中で流れるので、
    // tempDir の下だと、動いたフックが印を書けず「動いていない」と誤判定する。
    const marks = path.join(clone.toString(), ".git", "marks");
    hooksDirAll(hooks, marks);
    await gitT(clone.toString(), "config", "core.hooksPath", hooks);
    const g = new Git(undefined, undefined, async () => (writable ? [hooks] : [tempDir()]));
    const wt = fspath.newAbs(path.join(tempDir(), "wt"));
    // 仕込みの git(ブランチ作成や worktree 作成)が付けた印を、測定の直前に消す。以降に印が出たら測定した操作が動かしたということ。
    const clear = (): void => {
      for (const f of ran(marks)) rmSync(path.join(marks, f), { force: true });
    };
    switch (op) {
      case "fetch":
        await advanceOrigin(origin);
        clear();
        await g.fetch(clone);
        break;
      case "addDetachedWorktree":
        clear();
        await g.addDetachedWorktree(clone, wt, name("main"));
        break;
      case "deleteBranch":
        await gitT(clone.toString(), "branch", "doomed");
        clear();
        await g.deleteBranch(clone, name("doomed"));
        break;
      case "removeWorktree": {
        // worktree は、フックを止める設定の無い状態で作る(作成でなく削除を見る)。
        const g0 = new Git();
        await gitT(clone.toString(), "config", "--unset", "core.hooksPath");
        await g0.addDetachedWorktree(clone, wt, name("main"));
        await gitT(clone.toString(), "config", "core.hooksPath", hooks);
        clear();
        await g.removeWorktree(clone, wt, true);
        break;
      }
    }
    return ran(marks);
  }

  for (const op of ["fetch", "addDetachedWorktree", "deleteBranch", "removeWorktree"] as const) {
    it(
      `${op}は、書ける場所を指すフックを動かさない`,
      async () => {
        expect(await runOp(op, true)).toEqual([]);
      },
      timeout,
    );
  }

  it(
    "書けない場所のフックは動かす: addDetachedWorktree の post-checkout",
    async () => {
      expect(await runOp("addDetachedWorktree", false)).toContain("post-checkout");
    },
    timeout,
  );

  it(
    "書けない場所のフックは動かす: fetch の reference-transaction",
    async () => {
      expect(await runOp("fetch", false)).toContain("reference-transaction");
    },
    timeout,
  );
});

// 本体側の展開(checkout)で、エージェントの書ける場所を指す core.fsmonitor と filter.smudge/process を動かさないこと。
// 書けない場所の filter.smudge は今までどおり動く(展開でファイルが変換される)ことも見る。
describe.skipIf(process.platform === "win32")("TestHostGitCheckoutFiltersAndFsmonitor", () => {
  function markScript(file: string, mark: string): void {
    writeFileSync(file, `#!/bin/sh\necho ran > '${mark.replaceAll("\\", "/")}'\ncat\n`, { mode: 0o755 });
  }

  it(
    "書ける場所を指す core.fsmonitor と filter.smudge は展開で動かさない",
    async () => {
      const { clone } = await newOriginAndClone();
      const agentDir = tempDir();
      const fsmonMark = path.join(tempDir(), "fsmon");
      const smudgeMark = path.join(tempDir(), "smudge");
      markScript(path.join(agentDir, "fsmon.sh"), fsmonMark);
      markScript(path.join(agentDir, "smudge.sh"), smudgeMark);
      await gitT(clone.toString(), "config", "core.fsmonitor", path.join(agentDir, "fsmon.sh"));
      await gitT(clone.toString(), "config", "filter.x.smudge", path.join(agentDir, "smudge.sh"));
      await gitT(clone.toString(), "config", "filter.x.clean", "cat"); // clean は安全な PATH コマンド(commit を通すため)
      await gitT(clone.toString(), "config", "filter.x.required", "true");
      await commitAttr(clone, "tracked.txt filter=x\n", "tracked.txt", "hi\n");
      // 仕込みの commit(生の git)で fsmonitor が動いて付いた印を消す。以降に印が出たら、アプリの展開が動かしたということ。
      rmSync(fsmonMark, { force: true });
      rmSync(smudgeMark, { force: true });
      const g = new Git(undefined, undefined, async () => [agentDir]);
      await g.addDetachedWorktree(clone, fspath.newAbs(path.join(tempDir(), "wt")), name("main"));
      expect(existsSync(fsmonMark)).toBe(false);
      expect(existsSync(smudgeMark)).toBe(false);
    },
    timeout,
  );

  it(
    "書けない場所の filter.smudge は展開で動かす(ファイルが変換される)",
    async () => {
      const { clone } = await newOriginAndClone();
      // smudge は大文字化する(PATH の tr。書けない場所あつかい)。commit 時に clean で小文字に戻す。
      await gitT(clone.toString(), "config", "filter.up.smudge", "tr a-z A-Z");
      await gitT(clone.toString(), "config", "filter.up.clean", "tr A-Z a-z");
      await gitT(clone.toString(), "config", "filter.up.required", "true");
      await commitAttr(clone, "word.txt filter=up\n", "word.txt", "hello\n");
      const g = new Git(undefined, undefined, async () => [tempDir()]);
      const wt = fspath.newAbs(path.join(tempDir(), "wt"));
      await g.addDetachedWorktree(clone, wt, name("main"));
      expect(readFileSync(path.join(wt.toString(), "word.txt"), "utf8")).toBe("HELLO\n");
    },
    timeout,
  );
});

// commitAttr は clone に .gitattributes と file を足して commit し、origin に push する(filter の効くファイルを用意する)。
async function commitAttr(clone: fspath.Abs, attrs: string, file: string, body: string): Promise<void> {
  writeFileSync(path.join(clone.toString(), ".gitattributes"), attrs, { mode: 0o644 });
  writeFileSync(path.join(clone.toString(), file), body, { mode: 0o644 });
  await gitT(clone.toString(), "add", "-A");
  await gitT(clone.toString(), "commit", "-m", "attr");
  await gitT(clone.toString(), "push", "origin", "main");
}

// core.sshCommand が書ける場所を指すとき、fetch は止めず、設定の名前を出して断る(hostplace と同じ)。
describe.skipIf(process.platform === "win32")("TestHostGitRefusesAgentWritableSshCommand", () => {
  it(
    "書ける場所の core.sshCommand で fetch は ConflictError",
    async () => {
      const { clone } = await newOriginAndClone();
      const agentDir = tempDir();
      const ssh = path.join(agentDir, "ssh");
      writeFileSync(ssh, '#!/bin/sh\nexec ssh "$@"\n', { mode: 0o755 });
      await gitT(clone.toString(), "config", "core.sshCommand", ssh);
      const g = new Git(undefined, undefined, async () => [agentDir]);
      const e = await rejection(g.fetch(clone));
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as Error).message).toContain("core.sshCommand");
      expect((e as Error).message).toContain(ssh);
    },
    timeout,
  );
});

// settleIndex: 独自の変換 filter があっても、addDetachedWorktree の直後と 3 秒後に「変更なし」になること。
// settleIndex を外すと、展開と同じ秒のままで racy になり「変更あり」が残るので、このテストが落ちる。
describe.skipIf(process.platform === "win32")("TestSettleIndexStabilizesCustomFilter", () => {
  it(
    "clean=小文字化・smudge=大文字化の filter でも、確定後は変更なし",
    async () => {
      const { clone } = await newOriginAndClone();
      await gitT(clone.toString(), "config", "filter.case.clean", "tr A-Z a-z");
      await gitT(clone.toString(), "config", "filter.case.smudge", "tr a-z A-Z");
      await gitT(clone.toString(), "config", "filter.case.required", "true");
      // working は HELLO、commit 時に clean で hello(blob)になる。展開の smudge で working は HELLO に戻る。
      await commitAttr(clone, "hello.txt filter=case\n", "hello.txt", "HELLO\n");
      const g = new Git(undefined, undefined, async () => [tempDir()]);
      const wt = fspath.newAbs(path.join(tempDir(), "wt"));
      await g.addDetachedWorktree(clone, wt, name("main"));
      expect(readFileSync(path.join(wt.toString(), "hello.txt"), "utf8")).toBe("HELLO\n"); // smudge は効いている
      expect((await g.dirtiness(wt)).isClean()).toBe(true); // 直後
      await new Promise((r) => setTimeout(r, 3000));
      expect((await g.dirtiness(wt)).isClean()).toBe(true); // 3 秒後
    },
    timeout,
  );
});

// post-checkout は、git worktree add と同じ 3 引数(前=0の並び、後=SHA、flag=1)で動くこと(git hook run のある git)。
describe.skipIf(process.platform === "win32")("TestPostCheckoutArgsMatchWorktreeAdd", () => {
  it(
    "書けない場所の post-checkout に、0の並び・SHA・1 が渡る",
    async () => {
      const ver = await run(["--version"]);
      const m = /(\d+)\.(\d+)/.exec(ver);
      const newGit = !!m && (Number(m[1]) > 2 || (Number(m[1]) === 2 && Number(m[2]) >= 36));
      if (!newGit) return; // git hook run の無い古い git は、第1引数が 0 にならない(別の経路)
      const { clone } = await newOriginAndClone();
      const safeDir = tempDir();
      const mark = path.join(tempDir(), "args");
      mkdirSync(path.join(safeDir, "hooks"));
      writeFileSync(
        path.join(safeDir, "hooks", "post-checkout"),
        `#!/bin/sh\necho "$1 $2 $3" > '${mark.replaceAll("\\", "/")}'\n`,
        { mode: 0o755 },
      );
      await gitT(clone.toString(), "config", "core.hooksPath", path.join(safeDir, "hooks"));
      const sha = await gitT(clone.toString(), "rev-parse", "HEAD");
      const g = new Git(undefined, undefined, async () => [tempDir()]);
      await g.addDetachedWorktree(clone, fspath.newAbs(path.join(tempDir(), "wt")), name("main"));
      expect(trimSpace(readFileSync(mark, "utf8"))).toBe(`${"0".repeat(40)} ${sha} 1`);
    },
    timeout,
  );
});

// C: サブモジュールの指す先が進んだ origin からの fetch が通る(--no-recurse-submodules で .git/modules を触らない)。
// 包みの無い手元では modules も書けるので自明に通るが、CI の Linux の本物の包みでは、潜ると modules が塞がれて落ちる。
describe.skipIf(process.platform === "win32")("TestFetchDoesNotRecurseSubmodules", () => {
  it(
    "サブモジュールが進んだ origin からの fetch が、包みの中でも通る",
    async () => {
      const root = tempDir();
      const allow = ["-c", "protocol.file.allow=always"];
      // サブモジュールの origin(bare)と作業用 clone
      const { origin: subOrigin, clone: subClone } = await newOriginAndClone(path.join(root, "sub"), "subwork");
      await commitFile(subClone.toString(), "s1.txt");
      await gitT(subClone.toString(), "push", "origin", "main");
      // 親の origin(bare)と clone。サブモジュールを足して push する。
      const { origin: supOrigin, clone: sup } = await newOriginAndClone(path.join(root, "sup"), "supwork");
      await gitT(sup.toString(), ...allow, "submodule", "add", subOrigin.toString(), "sub");
      await gitT(sup.toString(), "commit", "-m", "add sub");
      await gitT(sup.toString(), "push", "origin", "main");
      // サブモジュールを 1 コミット進め、親の別 clone から gitlink を更新して push(sup 自身は古いまま)
      await commitFile(subClone.toString(), "s2.txt");
      await gitT(subClone.toString(), "push", "origin", "main");
      const other = path.join(root, "other");
      await gitT(root, ...allow, "clone", "--recurse-submodules", supOrigin.toString(), other);
      await gitT(path.join(other, "sub"), "fetch", "origin", "main");
      await gitT(path.join(other, "sub"), "checkout", "origin/main");
      await gitT(other, "add", "sub");
      await gitT(other, "commit", "-m", "bump sub");
      await gitT(other, "push", "origin", "main");
      // sup は submodule.recurse=true(fetch が潜ろうとする)。--no-recurse-submodules で潜らないので通る(throw しなければ合格)。
      await gitT(sup.toString(), "config", "submodule.recurse", "true");
      await gitT(sup.toString(), "config", "protocol.file.allow", "always");
      await new Git().fetch(sup);
    },
    timeout,
  );
});
