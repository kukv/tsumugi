import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import * as fspath from "../../domain/fspath/fspath";
import { type GuardScope, reasonSecret, type Secrets } from "../../domain/guard/guard";
import { run } from "../proc/proc";
import {
  canonicalPath,
  checkTool,
  detached,
  type GuardVerdict,
  reasonFailed,
  reasonUnreadable,
  resolveRealPath,
} from "./guard";
import {
  cannotSymlink,
  cleanup,
  gitT,
  leadScope,
  mustGit,
  newDetachedWorktree,
  noGit,
  noSecret,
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
  const unreadable = "tsumugi: ツールの入力が読めません。";
  const failed = "tsumugi: ツールの呼び出しを確認できませんでした。";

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
  const unreadable = "tsumugi: ツールの入力が読めません。";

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
  const failed = "tsumugi: ツールの呼び出しを確認できませんでした。";

  test("エージェントに渡した worktree は、渡したあとの呼び出しから編集できない", async () => {
    const taskDir = tempDir();
    const nimbus = path.join(taskDir, "nimbus");
    mkdirSync(nimbus);
    const s = leadScope(taskDir, { own: [nimbus], agents: [] }, { own: [], agents: [nimbus] });
    const edit = { file_path: path.join(nimbus, "a.txt"), old_string: "a", new_string: "b" };
    expect(await checkTool(s, "Edit", edit, taskDir)).toEqual({ deny: false });
    expect(await checkTool(s, "Edit", edit, taskDir)).toEqual({ deny: true, reason: outside });
  });

  test("範囲を引くところで投げたら拒否", async () => {
    const taskDir = tempDir();
    const s: GuardScope = {
      kind: "lead",
      taskDir: fspath.newAbs(taskDir),
      secrets: [noSecret],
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
      const s = leadScope(taskDir, { own: [wt.toString()], agents: [] });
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

// エージェントの spec の承認の状態は、道具が呼ばれるたびに approved で引く。
describe("TestAgentApproval", () => {
  const unapproved =
    "tsumugi: まだ spec が承認されていません。実装に入る前に spec を ws_spec でリードに送り、承認を待ってください。読む・調べる・ws_branch でブランチを切ることはできます。";
  const failed = "tsumugi: ツールの呼び出しを確認できませんでした。";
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

// Windows の 8.3 の短い名前を作れる環境か。
const noShortName: boolean = (() => {
  if (process.platform !== "win32") return true;
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-short-probe-"));
  try {
    mkdirSync(path.join(dir, "dev.kukv.tsumugi"));
    return !existsSync(path.join(dir, "DEVKUK~1.TSU"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

// 守るフォルダ(別の PC とつなぐ鍵の置き場所)の偽物と、その周りを作る。
function secretSetup() {
  const root = tempDir();
  const data = path.join(root, "データ");
  const support = path.join(data, "dev.kukv.tsumugi");
  const remote = path.join(support, "remote");
  const wt = path.join(root, "wt");
  for (const d of [
    remote,
    path.join(support, "attachments"),
    path.join(support, "claude-plugin"),
    path.join(wt, "remote"),
  ]) {
    mkdirSync(d, { recursive: true });
  }
  for (const f of [
    path.join(remote, "key"),
    path.join(support, "attachments", "x.png"),
    path.join(support, "claude-plugin", "SKILL.md"),
    path.join(support, "remote.json"),
    path.join(wt, "a.txt"),
    path.join(wt, "remote", "a.txt"),
  ]) {
    writeFileSync(f, "fake");
  }
  return { root, support, remote, key: path.join(remote, "key"), wt };
}

type Setup = ReturnType<typeof secretSetup>;
type Call = readonly [tool: string, input: unknown];

const secretRoles: [string, (e: Setup, secrets: Secrets) => GuardScope][] = [
  ["エージェント", (e, secrets) => ({ ...scope(e.wt), secrets })],
  ["リード", (e, secrets) => ({ ...leadScope(e.root, { own: [e.wt], agents: [] }), secrets })],
];

// 2 つ目の守るフォルダ。親ごと作らない。
function otherSecret(e: Setup) {
  const support = path.join(e.root, "データ", "dev.kukv.tsumugi.dev");
  const remote = path.join(support, "remote");
  return { support, remote, key: path.join(remote, "key") };
}

// 守るフォルダ(e.remote)が secrets の 1 番目でも 2 番目でも、同じに判定する。
const secretCases = secretRoles.flatMap(([role, make]): [string, string, (e: Setup) => GuardScope][] => [
  [role, "1 番目", (e) => make(e, [fspath.newAbs(e.remote), fspath.newAbs(otherSecret(e).remote)])],
  [role, "2 番目", (e) => make(e, [fspath.newAbs(otherSecret(e).remote), fspath.newAbs(e.remote)])],
]);

describe.each(secretCases)("守るフォルダ: %s(%s)", (_role, _position, make) => {
  async function expectDenied(e: Setup, calls: readonly Call[], cwd = e.wt): Promise<void> {
    for (const [tool, input] of calls) {
      expect({ tool, input, v: await checkTool(make(e), tool, input, cwd) }).toEqual({
        tool,
        input,
        v: { deny: true, reason: reasonSecret },
      });
    }
  }

  async function expectAllowed(e: Setup, calls: readonly Call[], cwd = e.wt): Promise<void> {
    for (const [tool, input] of calls) {
      expect({ tool, input, v: await checkTool(make(e), tool, input, cwd) }).toEqual({
        tool,
        input,
        v: { deny: false },
      });
    }
  }

  const direct = (e: Setup): Call[] => [
    ["Read", { file_path: e.key }],
    ["Grep", { pattern: "x", path: e.remote }],
    ["Glob", { pattern: "*", path: e.remote }],
    ["Edit", { file_path: e.key, old_string: "a", new_string: "b" }],
    ["Write", { file_path: path.join(e.remote, "new"), content: "x" }],
    ["Artifact", { file_path: e.key }],
    ["mcp__fs__read", { path: e.key }],
  ];
  const parents = (e: Setup): Call[] => [
    ["Grep", { pattern: "x", path: e.support }],
    ["Grep", { pattern: "x", path: e.root }],
    ["Grep", { pattern: "x", path: path.parse(e.root).root }],
    ["Glob", { pattern: "**/*", path: e.support }],
    ["Glob", { pattern: path.join(e.support, "*") }],
  ];
  const commands = (e: Setup): Call[] => [
    ["Bash", { command: `cat '${e.key}'` }],
    ["Monitor", { command: `tail -f '${e.key}'`, description: "d" }],
  ];

  test("直接のパス、親の検索、コマンドの字面は拒否", async () => {
    const e = secretSetup();
    await expectDenied(e, [...direct(e), ...parents(e), ...commands(e)]);
  });

  test("相対のパスと、無いフォルダと .. を通るパスは拒否", async () => {
    const e = secretSetup();
    const relative = path.join("..", "データ", "dev.kukv.tsumugi", "remote", "key");
    await expectDenied(e, [
      ["Read", { file_path: relative }],
      ["mcp__fs__read", { path: relative }],
      ["Read", { file_path: `${e.wt}/nodir/../../データ/dev.kukv.tsumugi/remote/key` }],
      ["Write", { file_path: `${e.wt}/nodir/../../データ/dev.kukv.tsumugi/remote/new` }],
    ]);
  });

  test.each<[string, (e: Setup) => Call[]]>([
    [
      "ファイル",
      (e) => [
        ["Read", { file_path: ` ${e.key}` }],
        ["Write", { file_path: `\t${e.key}\n`, content: "x" }],
      ],
    ],
    [
      "Grep",
      (e) => [
        ["Grep", { pattern: "x", path: ` ${e.remote}` }],
        ["Grep", { pattern: "x", path: `${e.remote} ` }],
        ["Grep", { pattern: "x", path: `${e.support} ` }],
      ],
    ],
    [
      "Glob",
      (e) => [
        ["Glob", { pattern: "*", path: ` ${e.remote}` }],
        ["Glob", { pattern: ` ${path.join(e.support, "*")}` }],
        ["Glob", { pattern: `${e.remote} ` }],
      ],
    ],
    [
      "ほかの道具",
      (e) => [
        ["mcp__fs__read", { path: ` ${e.key}` }],
        ["mcp__fs__read", { path: `${e.key}\n` }],
        ["mcp__fs__list", { path: `${e.support} ` }],
      ],
    ],
  ])("前後に空白のあるパスも拒否: %s", async (_n, calls) => {
    const e = secretSetup();
    await expectDenied(e, calls(e));
  });

  const relativeKey = path.join("..", "データ", "dev.kukv.tsumugi", "remote", "key");
  test.each<[string, (e: Setup) => Call]>([
    ["改行と .. の相対パス", () => ["Artifact", { file_path: `x\n/../${relativeKey}` }]],
    ["改行と .. の絶対パス", (e) => ["Artifact", { file_path: `${e.support}/x\n/../remote/key` }]],
    ["NUL と .. の相対パス", () => ["Artifact", { file_path: `x\0/../${relativeKey}` }]],
    ["/ を重ねた絶対パス", (e) => ["Artifact", { file_path: `${e.support}${"/".repeat(5000)}remote/key` }]],
    ["./ を重ねた相対パス", () => ["Artifact", { file_path: `${"./".repeat(3000)}${relativeKey}` }]],
    ["~user と .. の相対パス", () => ["Artifact", { file_path: `~x/../${relativeKey}` }]],
    ["~/ と .. の相対パス", () => ["Artifact", { file_path: `~/../${relativeKey}` }]],
    [
      "~ のあとに / を重ねたパス",
      (e) => ["Artifact", { file_path: `~${"/".repeat(5000)}${path.relative(homedir(), e.key)}` }],
    ],
    ["キー名が鍵のパス", (e) => ["mcp__x__y", { files: { [e.key]: "a" } }]],
  ])("知らない道具の変わった書き方も拒否: %s", async (_n, call) => {
    const e = secretSetup();
    await expectDenied(e, [call(e)]);
  });

  test("知らない道具の、改行のある普通の文章は通る", async () => {
    const e = secretSetup();
    const line = "- backend/src/a.ts の // コメントと ../docs/design.md を直す。\n";
    await expectAllowed(e, [
      ["mcp__tsumugi__ws_msg", { to: "lead", text: line.repeat(400) }],
      ["mcp__tsumugi__ws_msg", { to: "lead", text: "~10 件を直した" }],
      ["mcp__tsumugi__ws_msg", { to: "lead", text: "~/.config は触っていない。\n以上です。" }],
      ["mcp__tsumugi__ws_msg", { to: "lead", text: `直した所:\n${line.repeat(3)}\n以上です。` }],
    ]);
  });

  test("調べるパスの要素が多すぎる入力は読めないとして拒否", async () => {
    const e = secretSetup();
    const list = Array.from({ length: 30 }, (_, i) => `${"a/".repeat(2000)}${i}`);
    expect(await checkTool(make(e), "mcp__x__y", { list }, e.wt)).toEqual({ deny: true, reason: reasonUnreadable });
  });

  test("cwd が守るフォルダの中なら、どの道具も拒否", async () => {
    const e = secretSetup();
    await expectDenied(
      e,
      [
        ["ws_msg", { text: "a" }],
        ["Bash", { command: "ls" }],
        ["Read", { file_path: "key" }],
      ],
      e.remote,
    );
  });

  test("守るフォルダがまだ無くても拒否", async () => {
    const e = secretSetup();
    rmSync(e.remote, { recursive: true });
    await expectDenied(e, [...direct(e), ...parents(e), ...commands(e)]);
  });

  test.skipIf(cannotSymlink)("worktree の中のリンク越しは拒否", async () => {
    const e = secretSetup();
    symlink(e.remote, path.join(e.wt, "dir"), "dir");
    symlink(e.key, path.join(e.wt, "file"), "file");
    symlink(e.support, path.join(e.wt, "parent"), "dir");
    symlink(path.join(e.remote, "new"), path.join(e.wt, "dangling"), "file");
    await expectDenied(e, [
      ["Read", { file_path: path.join(e.wt, "dir", "key") }],
      ["Read", { file_path: "file" }],
      ["Grep", { pattern: "x", path: "dir" }],
      ["Grep", { pattern: "x", path: "parent" }],
      ["Glob", { pattern: "parent/*" }],
      ["Write", { file_path: path.join(e.wt, "dangling") }],
    ]);
  });

  test.skipIf(cannotSymlink)("守るフォルダ自体がリンクなら、指す先も拒否", async () => {
    const e = secretSetup();
    const real = path.join(e.root, "moved");
    mkdirSync(real);
    rmSync(e.remote, { recursive: true });
    symlink(real, e.remote, "dir");
    await expectDenied(e, [["Read", { file_path: path.join(real, "key") }]]);
  });

  // CI の「Security tests ran (Windows)」は、このファイルに飛ばしたテストが 1 件でもあると落ちる。
  // macOS でしか成り立たないので、skipIf でなく、macOS のときだけ登録する。
  if (process.platform === "darwin") {
    test("macOS の別の書き方も拒否", async () => {
      const e = secretSetup();
      const vol = (p: string) => {
        const s = statSync(p);
        return `/.vol/${s.dev}/${s.ino}`;
      };
      await expectDenied(e, [
        ["Read", { file_path: path.join(e.support, "REMOTE", "KEY") }],
        ["Read", { file_path: e.key.normalize("NFD") }],
        ["Read", { file_path: `/System/Volumes/Data${e.key}` }],
        ["Grep", { pattern: "x", path: `/System/Volumes/Data${e.support}` }],
        ["Read", { file_path: `${vol(e.remote)}/key` }],
        ["Read", { file_path: vol(e.key) }],
        ["Write", { file_path: `${vol(e.remote)}/new` }],
        ["Grep", { pattern: "x", path: vol(e.support) }],
        ["Grep", { pattern: "x", path: `${vol(e.remote)}/..` }],
        ["Write", { file_path: `${vol(e.remote)}/../remote/new` }],
        ["mcp__fs__read", { path: `${vol(e.remote)}/key` }],
      ]);
    });
  }

  test.skipIf(process.platform !== "win32")("Windows の別の書き方も拒否", async () => {
    const e = secretSetup();
    const slash = e.key.replaceAll("\\", "/");
    const gitBash = `/${slash.slice(0, 1).toLowerCase()}${slash.slice(2)}`;
    symlinkSync(e.remote, path.join(e.wt, "junction"), "junction");
    await expectDenied(e, [
      ["Read", { file_path: e.key }],
      ["Read", { file_path: slash }],
      ["Read", { file_path: gitBash }],
      ["Read", { file_path: `\\\\?\\${e.key}` }],
      ["Read", { file_path: path.join(e.wt, "junction", "key") }],
      ["Grep", { pattern: "x", path: e.key.slice(0, 3) }],
    ]);
  });

  test.skipIf(process.platform !== "win32")("Windows の共有名、ドライブの無い形、デバイスの形も拒否", async () => {
    const e = secretSetup();
    // e.key は一時フォルダの下なので C:\... の形。管理共有が使えなくても、字面で断る
    const unc = `\\\\localhost\\${e.key.slice(0, 1)}$${e.key.slice(2)}`;
    await expectDenied(e, [
      ["Read", { file_path: unc }],
      // cwd(e.wt)と同じドライブの根からのパス
      ["Read", { file_path: e.key.slice(2) }],
      ["Grep", { pattern: "x", path: `\\\\?\\${e.support}` }],
    ]);
  });

  test.skipIf(noShortName)("Windows の短い名前も拒否", async () => {
    const e = secretSetup();
    await expectDenied(e, [["Read", { file_path: e.key.replace("dev.kukv.tsumugi", "DEVKUK~1.TSU") }]]);
  });

  test("普段の作業は通る", async () => {
    const e = secretSetup();
    await expectAllowed(e, [
      ["Read", { file_path: path.join(e.wt, "a.txt") }],
      ["Read", { file_path: `${path.join(e.wt, "a.txt")} ` }],
      ["Grep", { pattern: "x", path: `${e.wt} ` }],
      ["mcp__fs__read", { path: `${path.join(e.wt, "a.txt")} ` }],
      ["Grep", { pattern: "x", path: e.wt }],
      ["Grep", { pattern: "remote/key" }],
      ["Glob", { pattern: "**/*.ts" }],
      ["Read", { file_path: path.join(e.wt, "remote", "a.txt") }],
      ["Read", { file_path: path.join(e.support, "attachments", "x.png") }],
      ["Read", { file_path: path.join(e.support, "claude-plugin", "SKILL.md") }],
      ["Read", { file_path: path.join(e.support, "remote.json") }],
      ["Bash", { command: "git remote -v" }],
      ["mcp__x__y", { command: 3, file_path: null }],
      ["mcp__tsumugi__ws_msg", { to: "lead", text: `調べた結果: ${"あ".repeat(2000)}` }],
      ["WebFetch", { url: "https://example.com/remote/key", prompt: "読んで" }],
    ]);
  });
});

describe.each(secretRoles)("守るフォルダが 2 つ: %s", (_role, make) => {
  const both = (e: Setup): GuardScope => make(e, [fspath.newAbs(e.remote), fspath.newAbs(otherSecret(e).remote)]);
  const calls = (s: { readonly support: string; readonly remote: string; readonly key: string }): Call[] => [
    ["Read", { file_path: s.key }],
    ["Write", { file_path: path.join(s.remote, "new"), content: "x" }],
    ["Grep", { pattern: "x", path: s.support }],
    ["Bash", { command: `cat '${s.key}'` }],
  ];
  async function expectVerdict(e: Setup, list: readonly Call[], v: GuardVerdict): Promise<void> {
    for (const [tool, input] of list) {
      expect({ tool, input, v: await checkTool(both(e), tool, input, e.wt) }).toEqual({ tool, input, v });
    }
  }
  const denied: GuardVerdict = { deny: true, reason: reasonSecret };

  test("どちらも拒否", async () => {
    const e = secretSetup();
    const other = otherSecret(e);
    mkdirSync(other.remote, { recursive: true });
    writeFileSync(other.key, "fake");
    await expectVerdict(e, [...calls(e), ...calls(other)], denied);
  });

  test("2 つ目が親ごと無くても拒否し、フォルダを作らない", async () => {
    const e = secretSetup();
    const other = otherSecret(e);
    await expectVerdict(e, calls(other), denied);
    await expectVerdict(e, [["Read", { file_path: path.join(e.wt, "a.txt") }]], { deny: false });
    expect(existsSync(other.support)).toBe(false);
  });

  test.skipIf(cannotSymlink)("2 つ目がリンクなら、指す先も拒否", async () => {
    const e = secretSetup();
    const other = otherSecret(e);
    const real = path.join(e.root, "moved");
    mkdirSync(real);
    mkdirSync(other.support);
    symlink(real, other.remote, "dir");
    await expectVerdict(e, [["Read", { file_path: path.join(real, "key") }]], denied);
  });

  test.skipIf(cannotSymlink)("2 つ目が解けないリンクの輪なら、どの道具も拒否", async () => {
    const e = secretSetup();
    const other = otherSecret(e);
    mkdirSync(other.support);
    const back = path.join(other.support, "back");
    symlink(back, other.remote);
    symlink(other.remote, back);
    await expectVerdict(e, [["Read", { file_path: path.join(e.wt, "a.txt") }]], {
      deny: true,
      reason: reasonFailed,
    });
  });

  test("もう片方のデータのうち、鍵でないものは通る", async () => {
    const e = secretSetup();
    const { support } = otherSecret(e);
    const attachments = path.join(support, "attachments");
    mkdirSync(attachments, { recursive: true });
    const files = [
      path.join(support, "state.json"),
      path.join(support, "remote.json"),
      path.join(attachments, "x.png"),
    ];
    for (const f of files) writeFileSync(f, "fake");
    await expectVerdict(
      e,
      [...files.map((f): Call => ["Read", { file_path: f }]), ["Grep", { pattern: "x", path: attachments }]],
      { deny: false },
    );
  });
});

describe("守るフォルダ: ほかの道具と cwd", () => {
  test("matcher に無かった道具は、承認の状態とタスクの worktree を引かない", async () => {
    const e = secretSetup();
    const boom = async (): Promise<never> => {
      throw new Error("boom");
    };
    const roles: GuardScope[] = [
      { ...scope(e.wt, "", fspath.newAbs(e.remote)), approved: boom },
      { ...leadScope(e.root), secrets: [fspath.newAbs(e.remote)], current: boom },
    ];
    for (const s of roles) {
      for (const tool of ["Read", "Grep", "mcp__tsumugi__ws_ls"]) {
        expect(await checkTool(s, tool, { file_path: path.join(e.wt, "a.txt") }, e.wt)).toEqual({ deny: false });
      }
    }
  });

  test("cwd が絶対パスでなければ拒否", async () => {
    const wt = tempDir();
    expect(await checkTool(scope(wt), "Read", { file_path: path.join(wt, "a.txt") }, "wt")).toEqual({
      deny: true,
      reason: "tsumugi: ツールの入力が読めません。",
    });
  });

  test.skipIf(cannotSymlink)("解けないリンクの輪は拒否", async () => {
    const wt = tempDir();
    symlink("b", path.join(wt, "a"));
    symlink("a", path.join(wt, "b"));
    for (const tool of ["Read", "mcp__x__y"]) {
      expect(await checkTool(scope(wt), tool, { file_path: path.join(wt, "a", "x") }, wt)).toEqual({
        deny: true,
        reason: "tsumugi: ツールの呼び出しを確認できませんでした。",
      });
    }
  });

  test("長すぎる名前は、解けなくても拒否しない", async () => {
    const wt = tempDir();
    const long = "a".repeat(1000);
    // Windows の一時フォルダは短い名前で渡ることがあり、ある所は OS の realpath で長い名前にそろう
    expect(await canonicalPath(path.join(wt, long, "x"))).toBe(path.join(await realpath(wt), long, "x"));
  });
});

// いまは通す。塞ぐと決めたら、このテストを変える。
describe("Claude の設定への書き込み", () => {
  const files = [
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".mcp.json",
    ".claude/skills/x/SKILL.md",
    ".claude/commands/x.md",
  ];

  test("承認済みのエージェントは、自分の worktree の Claude の設定に Write と Edit ができる(いまは通す)", async () => {
    const wt = tempDir();
    for (const file of files) {
      for (const tool of ["Write", "Edit"]) {
        expect(await checkTool(scope(wt), tool, { file_path: path.join(wt, file) }, wt)).toEqual({ deny: false });
      }
    }
  });

  test("リードも、自分の worktree の Claude の設定に Write と Edit ができる(いまは通す)", async () => {
    const taskDir = tempDir();
    const own = path.join(taskDir, "nimbus");
    mkdirSync(own);
    for (const file of files) {
      for (const tool of ["Write", "Edit"]) {
        const s = leadScope(taskDir, { own: [own], agents: [] });
        expect(await checkTool(s, tool, { file_path: path.join(own, file) }, taskDir)).toEqual({ deny: false });
      }
    }
  });
});

// 設定の写しは作業フォルダの外なので、書く道具はどちらの役割でも断る。
describe("TestGuardConfigRoot", () => {
  test("エージェントもリードも、設定の写しには書けない", async () => {
    const task = tempDir();
    const wt = path.join(task, "nimbus");
    mkdirSync(wt);
    const write = { file_path: path.join(tempDir(), "config-roots", "a", ".claude", "settings.json") };
    for (const s of [scope(wt, task), leadScope(task, { own: [wt], agents: [] })]) {
      expect(await checkTool(s, "Write", write, wt)).toMatchObject({ deny: true });
      expect(await checkTool(s, "Edit", write, wt)).toMatchObject({ deny: true });
    }
  });
});
