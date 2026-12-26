import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fspath from "../../domain/fspath/fspath";
import type { GuardScope } from "../../domain/guard/guard";
import { run } from "../proc/proc";
import { checkTool, detached, resolveRealPath } from "./guard";
import {
  cannotSymlink,
  cleanup,
  gitT,
  leadScope,
  mustGit,
  newDetachedWorktree,
  noGit,
  scope,
  symlink,
  tempDir,
  timeout,
} from "./helpers.test";

afterEach(cleanup);

describe("TestResolveRealPath", () => {
  test("まだ無いパスは存在する親まで解決して残りをつなぐ", async () => {
    const root = tempDir();
    expect(await resolveRealPath(path.join(root, "a", "b", "c.txt"))).toBe(path.join(root, "a", "b", "c.txt"));
  });

  test.skipIf(cannotSymlink)("外を指すシンボリックリンク越しは実体のパスになる", async () => {
    const root = tempDir();
    const outside = path.join(root, "outside");
    mkdirSync(outside, { recursive: true });
    const wt = path.join(root, "wt");
    mkdirSync(wt, { recursive: true });
    symlink(outside, path.join(wt, "link"), "dir");
    expect(await resolveRealPath(path.join(wt, "link", "new.txt"))).toBe(path.join(outside, "new.txt"));
  });

  test.skipIf(cannotSymlink)("外を指す切れたリンクは指す先のパスになる", async () => {
    const root = tempDir();
    const wt = path.join(root, "wt-dangling");
    mkdirSync(wt, { recursive: true });
    const target = path.join(root, "outside2", "missing.txt");
    symlink(target, path.join(wt, "dangling"));
    expect(await resolveRealPath(path.join(wt, "dangling"))).toBe(target);
  });

  test.skipIf(cannotSymlink)("相対の切れたリンクはリンクのある場所から解く", async () => {
    const root = tempDir();
    const wt = path.join(root, "wt-relative");
    mkdirSync(path.join(wt, "sub"), { recursive: true });
    symlink(path.join("..", "new", "x.txt"), path.join(wt, "sub", "link"));
    expect(await resolveRealPath(path.join(wt, "sub", "link"))).toBe(path.join(wt, "new", "x.txt"));
  });

  test.skipIf(cannotSymlink)(".. はリンクを解いてからたどる", async () => {
    const root = tempDir();
    const outside = path.join(root, "far", "deep");
    mkdirSync(outside, { recursive: true });
    const wt = path.join(root, "wt-dotdot");
    mkdirSync(wt, { recursive: true });
    symlink(outside, path.join(wt, "link"), "dir");
    // 字面では wt/x.txt だが、実際には far/x.txt
    expect(await resolveRealPath(wt + "/link/../x.txt")).toBe(path.join(root, "far", "x.txt"));
  });

  test.skipIf(cannotSymlink)("リンクの輪でも止まる", async () => {
    const root = tempDir();
    const dir = path.join(root, "loop");
    mkdirSync(dir, { recursive: true });
    symlink("b", path.join(dir, "a"));
    symlink("a", path.join(dir, "b"));
    // たどりきれないときは字面を返さず、どの worktree とも一致しない "" にして拒否に倒す
    expect(await resolveRealPath(path.join(dir, "a", "x"))).toBe("");
  });

  test("/var と /private/var の揺れを吸収する", async () => {
    const dir = tempDir(false);
    expect(await resolveRealPath(path.join(dir, "x"))).toBe(
      await resolveRealPath(path.join(await resolveRealPath(dir), "x")),
    );
  });
});

describe("TestResolveRealPathWithVolume", () => {
  test.skipIf(process.platform !== "win32" || cannotSymlink)("ResolveRealPathWithVolume", async () => {
    const root = tempDir();
    const far = path.join(root, "far");
    const wt = path.join(root, "wt");
    mkdirSync(far);
    mkdirSync(wt);
    symlink(far, path.join(wt, "link"), "dir");
    const want = path.join(far, "x");
    const backslash = wt + "\\link\\x";
    const vol = path.win32.parse(root).root.replace(/\\$/, "");
    for (const p of [backslash, backslash.replaceAll("\\", "/")]) {
      const got = await resolveRealPath(p);
      expect(got).toBe(want);
      // ドライブ文字が残っている
      expect(vol).not.toBe("");
      expect(got.startsWith(vol)).toBe(true);
    }
  });
});

describe("TestResolveRealPathRootRelativeLink", () => {
  test.skipIf(process.platform !== "win32" || cannotSymlink)("ResolveRealPathRootRelativeLink", async () => {
    const root = tempDir();
    // \ を指すリンクは、リンクのある場所ではなく、今のドライブの根を指す
    // node と bun の symlink は \ を作業ディレクトリのドライブ(CI では D:)の絶対パスに直して書くので、
    // \ のまま書くよう、cmd の mklink /D で作る
    const made = await run("cmd", ["/c", "mklink", "/D", path.join(root, "rootlink"), "\\"]);
    expect(made.code).toBe(0);
    const got = await resolveRealPath(path.join(root, "rootlink", "Windows", "x"));
    const vol = path.win32.parse(root).root.replace(/\\$/, "");
    expect(got).toBe(vol + "\\Windows\\x");
  });
});

// Windows でジャンクションを作れるかを試す。
const cannotJunction: boolean = (() => {
  if (process.platform !== "win32") return true;
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-guard-probe-"));
  try {
    mkdirSync(path.join(dir, "target"));
    symlinkSync(path.join(dir, "target"), path.join(dir, "junction"), "junction");
    return false;
  } catch {
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

describe("TestResolveRealPathJunction", () => {
  // cmd.exe を使わず、node の symlink の "junction" で作る。
  function setup(): { far: string; wt: string; junction: string } {
    const root = tempDir();
    const far = path.join(root, "far");
    const wt = path.join(root, "wt");
    mkdirSync(far);
    mkdirSync(wt);
    const junction = path.join(wt, "junction");
    symlink(far, junction, "junction");
    return { far, wt, junction };
  }

  test.skipIf(cannotJunction)("ResolveRealPathJunction", async () => {
    const { far, junction } = setup();
    expect(await resolveRealPath(path.join(junction, "x"))).toBe(path.join(far, "x"));
  });

  test.skipIf(cannotJunction)("ジャンクション越しの外への Write は拒否", async () => {
    const { wt, junction } = setup();
    const got = await checkTool(scope(wt), "Write", { file_path: path.join(junction, "x") }, wt);
    expect(got.deny).toBe(true);
  });
});

describe("TestDetached", () => {
  test.skipIf(noGit)(
    "ブランチを切ると false になる",
    async () => {
      const wt = await newDetachedWorktree();
      expect(await detached(wt)).toBe(true);
      await mustGit(wt.toString(), "switch", "-c", "x");
      expect(await detached(wt)).toBe(false);
    },
    timeout,
  );

  test.skipIf(noGit)(
    "gitdir が相対パスでも worktree から解く",
    async () => {
      const wt = await newDetachedWorktree();
      writeFileSync(path.join(wt.toString(), ".git"), "gitdir: ../repo/.git/worktrees/wt\n");
      expect(await detached(wt)).toBe(true);
    },
    timeout,
  );

  // am の途中も rebase-apply を置く
  for (const backend of ["--merge", "--apply"]) {
    test.skipIf(noGit)(
      `衝突で止まった rebase ${backend} の途中は false`,
      async () => {
        const wt = await newDetachedWorktree();
        const dir = wt.toString();
        for (const b of ["x", "y"]) {
          await mustGit(dir, "switch", "-c", b, "main");
          writeFileSync(path.join(dir, "a.txt"), b);
          await mustGit(dir, "commit", "-am", b);
        }
        // 衝突するはず
        expect((await gitT(dir, "rebase", backend, "x")).code).not.toBe(0);
        // HEAD がブランチを指していないことを確かめておく（そうでないと途中かを見ていない）
        expect((await gitT(dir, "symbolic-ref", "HEAD")).code).not.toBe(0);
        expect(await detached(wt)).toBe(false);
      },
      timeout,
    );
  }

  test.skipIf(noGit)(
    "bisect の途中は false",
    async () => {
      const wt = await newDetachedWorktree();
      await mustGit(wt.toString(), "bisect", "start");
      expect(await detached(wt)).toBe(false);
    },
    timeout,
  );

  test(".git が無ければ false", async () => {
    expect(await detached(fspath.newAbs(tempDir()))).toBe(false);
  });

  test.skipIf(noGit)(
    "HEAD を読めなければ false",
    async () => {
      const wt = await newDetachedWorktree();
      writeFileSync(path.join(wt.toString(), ".git"), "gitdir: /nonexistent/tsumugi\n");
      expect(await detached(wt)).toBe(false);
    },
    timeout,
  );
});

// Review Focus 2: 入力が文字列でない・判定が投げた → 拒否(fail closed)。
describe("Review Focus", () => {
  const unreadable = "tsumugi: 道具の入力が読めません。";
  const failed = "tsumugi: 道具の呼び出しを確かめられませんでした。";

  for (const bad of [42, null, ["/etc/passwd"], { p: "/etc/passwd" }, true]) {
    test(`Write の file_path が ${JSON.stringify(bad)} なら拒否`, async () => {
      const wt = tempDir();
      expect(await checkTool(scope(wt), "Write", { file_path: bad }, wt)).toEqual({ deny: true, reason: unreadable });
    });

    test(`Bash の command が ${JSON.stringify(bad)} なら拒否`, async () => {
      // command が "" の Bash は decide が許すので、文字列でない値を "" にそろえるだけでは通ってしまう
      const wt = tempDir();
      expect(await checkTool(scope(wt), "Bash", { command: bad }, wt)).toEqual({ deny: true, reason: unreadable });
    });

    test(`NotebookEdit の notebook_path が ${JSON.stringify(bad)} なら拒否`, async () => {
      const wt = tempDir();
      expect(await checkTool(scope(wt), "NotebookEdit", { notebook_path: bad }, wt)).toEqual({
        deny: true,
        reason: unreadable,
      });
    });
  }

  for (const bad of [undefined, null, 42, "Write", [{ file_path: "/x" }]]) {
    test(`tool_input が ${JSON.stringify(bad) ?? "undefined"} なら拒否`, async () => {
      const wt = tempDir();
      expect(await checkTool(scope(wt), "Bash", bad, wt)).toEqual({ deny: true, reason: unreadable });
    });
  }

  test("file_path が文字列でなく notebook_path が中のパスでも拒否", async () => {
    // file_path が空なら notebook_path を見る。文字列でない file_path を "" にして notebook_path へ逃がさない
    const wt = tempDir();
    const got = await checkTool(scope(wt), "Edit", { file_path: 1, notebook_path: path.join(wt, "a.ipynb") }, wt);
    expect(got).toEqual({ deny: true, reason: unreadable });
  });

  test("文字列の入力はそのまま判定する", async () => {
    const wt = tempDir();
    expect(await checkTool(scope(wt), "Write", { file_path: path.join(wt, "a.txt"), content: 1 }, wt)).toEqual({
      deny: false,
    });
    expect(await checkTool(scope(wt), "Bash", { command: "git switch main" }, wt)).toEqual({
      deny: true,
      reason: "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。",
    });
  });

  // Monitor は任意のシェルのコマンドを流すので、command を Bash と同じに判定する
  test("Monitor の git switch main は拒否", async () => {
    const wt = tempDir();
    expect(await checkTool(scope(wt), "Monitor", { command: "git switch main", description: "見張る" }, wt)).toEqual({
      deny: true,
      reason: "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。",
    });
  });

  test("Monitor の害の無いコマンドは許可", async () => {
    const wt = tempDir();
    expect(await checkTool(scope(wt), "Monitor", { command: "tail -f log.txt", description: "見張る" }, wt)).toEqual({
      deny: false,
    });
  });

  for (const bad of [42, null, ["git", "switch", "main"]]) {
    test(`Monitor の command が ${JSON.stringify(bad)} なら拒否`, async () => {
      const wt = tempDir();
      expect(await checkTool(scope(wt), "Monitor", { command: bad }, wt)).toEqual({ deny: true, reason: unreadable });
    });
  }

  test("detached は取り消されたら false にせず投げる", async () => {
    // 投げれば checkTool が拒否にする。false にすると「ブランチがある」とみなして通してしまう
    const wt = tempDir();
    writeFileSync(path.join(wt, ".git"), "gitdir: /nonexistent\n");
    const ac = new AbortController();
    ac.abort();
    await expect(detached(fspath.newAbs(wt), ac.signal)).rejects.toThrow();
  });

  test("判定の途中で投げたら拒否", async () => {
    const wt = tempDir();
    const broken = {
      get worktree(): fspath.Abs {
        throw new Error("boom");
      },
      kind: "agent",
      taskDir: fspath.zeroAbs,
    } as GuardScope;
    expect(await checkTool(broken, "Write", { file_path: path.join(wt, "a.txt") }, wt)).toEqual({
      deny: true,
      reason: failed,
    });
  });

  test("取り消されていたら拒否", async () => {
    const wt = tempDir();
    const ac = new AbortController();
    ac.abort();
    expect(await checkTool(scope(wt), "Write", { file_path: path.join(wt, "a.txt") }, wt, ac.signal)).toEqual({
      deny: true,
      reason: failed,
    });
  });
});

// Agent の isolation: "worktree" は CLI が自分で git worktree とブランチを作るので、EnterWorktree を禁じても抜けられてしまう。
describe("Agent の isolation", () => {
  const branch = "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。";
  const unreadable = "tsumugi: 道具の入力が読めません。";

  test("isolation が worktree なら拒否", async () => {
    const wt = tempDir();
    const got = await checkTool(scope(wt), "Agent", { description: "d", prompt: "p", isolation: "worktree" }, wt);
    expect(got).toEqual({ deny: true, reason: branch });
  });

  test("isolation が無ければ許可", async () => {
    const wt = tempDir();
    expect(await checkTool(scope(wt), "Agent", { description: "d", prompt: "p" }, wt)).toEqual({ deny: false });
    expect(await checkTool(scope(wt), "Agent", { description: "d", prompt: "p", isolation: undefined }, wt)).toEqual({
      deny: false,
    });
  });

  test("isolation が remote なら許可(手元には何も書かない)", async () => {
    const wt = tempDir();
    expect(await checkTool(scope(wt), "Agent", { description: "d", prompt: "p", isolation: "remote" }, wt)).toEqual({
      deny: false,
    });
  });

  for (const bad of [42, null, ["worktree"], { worktree: true }, true]) {
    test(`isolation が ${JSON.stringify(bad)} なら拒否`, async () => {
      const wt = tempDir();
      expect(await checkTool(scope(wt), "Agent", { prompt: "p", isolation: bad }, wt)).toEqual({
        deny: true,
        reason: unreadable,
      });
    });
  }

  for (const bad of [undefined, null, 42, "worktree", [{ isolation: "worktree" }]]) {
    test(`tool_input が ${JSON.stringify(bad) ?? "undefined"} なら拒否`, async () => {
      const wt = tempDir();
      expect(await checkTool(scope(wt), "Agent", bad, wt)).toEqual({ deny: true, reason: unreadable });
    });
  }
});

// リードの範囲は、道具が呼ばれるたびに今のタスクから引く。
describe("TestLeadScopeFollowsSpawn", () => {
  const outside = "tsumugi: リードの worktree の外のファイルは編集できません。";
  const failed = "tsumugi: 道具の呼び出しを確かめられませんでした。";

  test("シニアに渡した worktree は、渡したあとの呼び出しから編集できない", async () => {
    const taskDir = tempDir();
    const nimbus = path.join(taskDir, "nimbus");
    mkdirSync(nimbus);
    const s = leadScope(taskDir, { own: [nimbus], seniors: [] }, { own: [], seniors: [nimbus] });
    const edit = { file_path: path.join(nimbus, "a.txt"), old_string: "a", new_string: "b" };
    expect(await checkTool(s, "Edit", edit, taskDir)).toEqual({ deny: false });
    expect(await checkTool(s, "Edit", edit, taskDir)).toEqual({ deny: true, reason: outside });
  });

  test("範囲を引くところで投げたら拒否", async () => {
    const taskDir = tempDir();
    const s: GuardScope = {
      kind: "lead",
      taskDir: fspath.newAbs(taskDir),
      current: async () => {
        throw new Error("boom");
      },
    };
    expect(await checkTool(s, "Write", { file_path: path.join(taskDir, "a.txt") }, taskDir)).toEqual({
      deny: true,
      reason: failed,
    });
  });

  test.skipIf(noGit)(
    "ブランチの無いリードの worktree は編集できない",
    async () => {
      const wt = await newDetachedWorktree();
      const taskDir = path.dirname(wt.toString());
      const s = leadScope(taskDir, { own: [wt.toString()], seniors: [] });
      const write = { file_path: path.join(wt.toString(), "a.txt") };
      expect(await checkTool(s, "Write", write, taskDir)).toEqual({
        deny: true,
        reason:
          "tsumugi: worktree（wt）にまだブランチがありません。変更の内容に合う名前と worktree の名前（wt）を ws_branch に渡してブランチを切り、やり直してください。",
      });
      await mustGit(wt.toString(), "switch", "-c", "x");
      expect(await checkTool(s, "Write", write, taskDir)).toEqual({ deny: false });
    },
    timeout,
  );
});

// シニアの spec の承認の状態は、道具が呼ばれるたびに approved で引く。
describe("TestAgentApproval", () => {
  const unapproved =
    "tsumugi: まだ spec が承認されていません。実装に入る前に spec を ws_spec でリードに送り、承認を待ってください。読む・調べる・ws_branch でブランチを切ることはできます。";
  const failed = "tsumugi: 道具の呼び出しを確かめられませんでした。";
  const withApproved = (wt: string, approved: () => Promise<boolean>): GuardScope => ({ ...scope(wt), approved });

  test("承認待ちなら worktree の中への Write を拒否し、承認済みなら通す", async () => {
    const wt = tempDir();
    const write = { file_path: path.join(wt, "a.txt") };
    expect(
      await checkTool(
        withApproved(wt, async () => false),
        "Write",
        write,
        wt,
      ),
    ).toEqual({
      deny: true,
      reason: unapproved,
    });
    expect(
      await checkTool(
        withApproved(wt, async () => true),
        "Write",
        write,
        wt,
      ),
    ).toEqual({ deny: false });
  });

  test("承認待ちなら Bash と Monitor の git commit を拒否し、承認済みなら通す", async () => {
    const wt = tempDir();
    const commit = { command: "git commit -m x", description: "コミット" };
    for (const tool of ["Bash", "Monitor"]) {
      expect({
        tool,
        d: await checkTool(
          withApproved(wt, async () => false),
          tool,
          commit,
          wt,
        ),
      }).toEqual({
        tool,
        d: { deny: true, reason: unapproved },
      });
      expect({
        tool,
        d: await checkTool(
          withApproved(wt, async () => true),
          tool,
          commit,
          wt,
        ),
      }).toEqual({
        tool,
        d: { deny: false },
      });
    }
  });

  test("承認の状態を引くところで投げたら拒否", async () => {
    const wt = tempDir();
    const s = withApproved(wt, async () => {
      throw new Error("boom");
    });
    expect(await checkTool(s, "Write", { file_path: path.join(wt, "a.txt") }, wt)).toEqual({
      deny: true,
      reason: failed,
    });
  });

  test("承認の状態は呼ばれるたびに引く", async () => {
    const wt = tempDir();
    let calls = 0;
    const s = withApproved(wt, async () => {
      calls++;
      return calls >= 2;
    });
    const write = { file_path: path.join(wt, "a.txt") };
    expect(await checkTool(s, "Write", write, wt)).toEqual({ deny: true, reason: unapproved });
    expect(await checkTool(s, "Write", write, wt)).toEqual({ deny: false });
    expect(calls).toBe(2);
  });

  test("承認待ちでも Agent の呼び出しは今どおり判定する", async () => {
    const wt = tempDir();
    const s = withApproved(wt, async () => false);
    expect(await checkTool(s, "Agent", { description: "d", prompt: "p" }, wt)).toEqual({ deny: false });
    expect(await checkTool(s, "Agent", { description: "d", prompt: "p", isolation: "worktree" }, wt)).toEqual({
      deny: true,
      reason: "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。",
    });
  });
});

// シニアのほかの worktree は、道具が呼ばれるたびに others で引き、指すコマンドは読むだけに限る。
describe("TestAgentOthers", () => {
  const readOnly = "tsumugi: 同じタスクのほかの worktree は読むだけにしてください。";
  const failed = "tsumugi: 道具の呼び出しを確かめられませんでした。";

  test("ほかの worktree に書く Bash と Monitor を拒否し、読むだけなら通す", async () => {
    const task = tempDir();
    const wt = path.join(task, "aurora");
    const s = scope(wt, task, [path.join(task, "nimbus")]);
    for (const tool of ["Bash", "Monitor"]) {
      expect({ tool, d: await checkTool(s, tool, { command: "rm ../nimbus/f" }, wt) }).toEqual({
        tool,
        d: { deny: true, reason: readOnly },
      });
      expect({ tool, d: await checkTool(s, tool, { command: "cat ../nimbus/f" }, wt) }).toEqual({
        tool,
        d: { deny: false },
      });
    }
  });

  test("ほかの worktree を引くところで投げたら拒否", async () => {
    const wt = tempDir();
    const s: GuardScope = {
      ...scope(wt),
      others: async () => {
        throw new Error("boom");
      },
    };
    expect(await checkTool(s, "Bash", { command: "ls" }, wt)).toEqual({ deny: true, reason: failed });
  });
});
