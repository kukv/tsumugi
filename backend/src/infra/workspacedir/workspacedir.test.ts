import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ConflictError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import * as workspace from "../../domain/workspace/workspace";
import { Dirs } from "./workspacedir";

const temps: string[] = [];
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const f of cleanups.splice(0)) f();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// テストごとの一時ディレクトリ。
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-workspacedir-"));
  temps.push(dir);
  return dir;
}

function abs(p: string): fspath.Abs {
  return fspath.newAbs(p);
}

function mkdir(p: string): void {
  mkdirSync(p, { recursive: true, mode: 0o755 });
}

// Windows では行き先がディレクトリならディレクトリのリンクにする(ジャンクションにはしない)。
function symlink(oldname: string, newname: string): void {
  let isDir = false;
  try {
    isDir = statSync(path.resolve(path.dirname(newname), oldname)).isDirectory();
  } catch {
    // 行き先が無ければファイルのリンク
  }
  symlinkSync(oldname, newname, isDir ? "dir" : "file");
}

// Windows ではリンクを作る権限の無い runner がある。
// テストの中で飛ばせないので、読み込むときに作れるかを確かめる。それ以外の OS では作れなければテストが落ちる。
const cannotSymlink: boolean = (() => {
  if (process.platform !== "win32") return false;
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-workspacedir-probe-"));
  try {
    mkdirSync(path.join(dir, "target"));
    symlink(path.join(dir, "target"), path.join(dir, "link"));
    return false;
  } catch {
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

// 権限で読めないディレクトリを作れない(Windows や root で動いている)ときは飛ばす。
const cannotLock: boolean = (() => {
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-workspacedir-probe-"));
  const locked = path.join(dir, "locked");
  try {
    mkdirSync(locked);
    chmodSync(locked, 0o000);
    readdirSync(locked);
    return true;
  } catch {
    return false;
  } finally {
    try {
      chmodSync(locked, 0o755);
    } catch {
      // mkdirSync が失敗して無い
    }
    rmSync(dir, { recursive: true, force: true });
  }
})();

const withLinks = test.skipIf(cannotSymlink);

// linkWorkspace は dir の中に、target へのシンボリックリンクを names の数だけ作る。
function linkWorkspace(dir: string, target: string, ...names: string[]): void {
  mkdir(dir);
  for (const n of names) symlink(target, path.join(dir, n));
}

function lstatOk(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("投げなかった");
}

describe("TestScanWorkspaces", () => {
  withLinks("ScanWorkspaces", async () => {
    const base = tempDir();
    const realGhq = path.join(base, "real-ghq");
    mkdir(path.join(realGhq, "github.com", "o", "a"));
    mkdir(path.join(realGhq, "github.com", "o", "b"));
    const outside = path.join(base, "outside");
    mkdir(outside);
    // リポジトリの置き場所自体がシンボリックリンク越し
    const linkedGhq = path.join(base, "ghq");
    symlink(realGhq, linkedGhq);

    const root = path.join(base, "workspaces");
    const ws = path.join(root, "work");
    mkdir(ws);
    mkdir(path.join(root, "empty"));
    writeFileSync(path.join(root, "stray.txt"), "", { mode: 0o644 });
    // 実パスで張ったリンクと、リポジトリの置き場所の側のパスで張ったリンク
    symlink(path.join(realGhq, "github.com", "o", "a"), path.join(ws, "a"));
    symlink(path.join(linkedGhq, "github.com", "o", "b"), path.join(ws, "b"));
    symlink(outside, path.join(ws, "out"));
    writeFileSync(path.join(ws, "file.txt"), "", { mode: 0o644 });
    mkdir(path.join(ws, "tasks"));

    const got = await new Dirs().scan(abs(root), [abs(linkedGhq)]);

    expect(got).toHaveLength(2);
    const byName = new Map(got.map((w) => [w.name.toString(), w]));
    const w = byName.get("work");
    // 本体と同じ fs/promises の realpath で期待値を作る(Windows の Bun は RUNNER~1 のような 8.3 の名前をこちらでだけ展開する)。
    const realA = await realpath(path.join(realGhq, "github.com", "o", "a"));
    const realB = path.join(path.dirname(realA), "b");
    expect(w?.repos.map(String)).toEqual([realA, realB]);
    expect(w?.dir.toString()).toBe(ws);
    expect(byName.get("empty")?.repos).toEqual([]);
  });
});

// ワークスペースの置き場所をリポジトリの置き場所と同じにしても、リポジトリ(.git がディレクトリでもファイルでも)はワークスペースにしない
describe("TestScanSkipsRepositories", () => {
  test("ScanSkipsRepositories", async () => {
    const root = tempDir();
    mkdir(path.join(root, "repo", ".git"));
    mkdir(path.join(root, "linked-worktree"));
    writeFileSync(path.join(root, "linked-worktree", ".git"), "gitdir: /x\n", { mode: 0o644 });
    mkdir(path.join(root, "work"));

    const got = await new Dirs().scan(abs(root), []);

    expect(got.map((w) => w.name.toString())).toEqual(["work"]);
  });
});

describe("TestScanMissingRootIsEmpty", () => {
  test("ScanMissingRootIsEmpty", async () => {
    const got = await new Dirs().scan(abs(path.join(tempDir(), "none")), [abs(tempDir())]);

    expect(got).toEqual([]);
  });
});

describe("TestCreateWorkspaceDir", () => {
  test("CreateWorkspaceDir", async () => {
    const root = path.join(tempDir(), "workspaces");
    const d = new Dirs();

    const dir = await d.create(abs(root), workspace.newName("work"));

    expect(dir.toString()).toBe(path.join(root, "work"));
    expect(statSync(dir.toString()).isDirectory()).toBe(true);
    const e = await rejection(d.create(abs(root), workspace.newName("work")));
    expect(e).toBeInstanceOf(ConflictError);
  });
});

describe("TestExistsAndRemoveAll", () => {
  test("ExistsAndRemoveAll", async () => {
    const base = tempDir();
    const d = new Dirs();
    const dir = abs(path.join(base, "x"));

    // 無いはず
    expect(await d.exists(dir)).toBe(false);
    mkdir(path.join(dir.toString(), "sub"));
    // あるはず
    expect(await d.exists(dir)).toBe(true);
    await d.removeAll(dir);
    // 消えている
    expect(await d.exists(dir)).toBe(false);
    // 無いものを消してもエラーにしない
    await d.removeAll(dir);
  });
});

describe("TestScanWithMissingRepoRoot", () => {
  test("ScanWithMissingRepoRoot", async () => {
    const root = path.join(tempDir(), "workspaces");
    mkdir(path.join(root, "work"));

    const got = await new Dirs().scan(abs(root), [abs(path.join(tempDir(), "no-repos"))]);

    expect(got).toHaveLength(1);
    expect(got[0]?.repos).toEqual([]);
  });
});

describe("TestScanSkipsUnreadableWorkspace", () => {
  test.skipIf(cannotLock)("ScanSkipsUnreadableWorkspace", async () => {
    const root = tempDir();
    mkdir(path.join(root, "ok"));
    const locked = path.join(root, "locked");
    mkdir(locked);
    chmodSync(locked, 0o000);
    // 一時ディレクトリを消せるよう戻す
    cleanups.push(() => chmodSync(locked, 0o755));

    // 読めないワークスペースで止まらない。飛ばしたことはログに残す(出力には出さない)
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const got = await new Dirs().scan(abs(root), [abs(tempDir())]);

      expect(got.map((w) => w.name.toString())).toEqual(["ok"]);
      expect(warn).toHaveBeenCalledWith("ワークスペースのディレクトリを読めないので飛ばします", expect.anything());
    } finally {
      warn.mockRestore();
    }
  });
});

describe("TestScanTakesLinksUnderAnyRepoRoot", () => {
  withLinks("ScanTakesLinksUnderAnyRepoRoot", async () => {
    const base = await realpath(tempDir());
    const rootA = path.join(base, "a");
    const rootB = path.join(base, "b");
    const outside = path.join(base, "outside");
    for (const p of [path.join(rootA, "x"), path.join(rootB, "o", "y"), path.join(outside, "z")]) mkdir(p);
    const root = path.join(base, "workspaces");
    const ws = path.join(root, "work");
    linkWorkspace(ws, path.join(rootA, "x"), "x");
    linkWorkspace(ws, path.join(rootB, "o", "y"), "y");
    linkWorkspace(ws, path.join(outside, "z"), "z");
    // 無い置き場所は飛ばす
    const missing = path.join(base, "missing");

    const got = await new Dirs().scan(abs(root), [abs(missing), abs(rootA), abs(rootB)]);

    expect(got).toHaveLength(1);
    expect(got[0]?.repos.map(String)).toEqual([path.join(rootA, "x"), path.join(rootB, "o", "y")]);
  });
});

describe("TestRemoveIfOnlyLinks", () => {
  withLinks("RemoveIfOnlyLinks", async () => {
    const base = tempDir();
    const target = path.join(base, "ghq", "repo");
    mkdir(target);
    const dir = path.join(base, "ws", "alpha");
    linkWorkspace(dir, target, "a", "b");
    mkdir(path.join(dir, "tasks"));

    expect(await new Dirs().removeIfOnlyLinks(abs(dir))).toBe(true);

    // dir が残っていない
    expect(lstatOk(dir)).toBe(false);
    // リンクの行き先は消えない
    expect(statSync(target).isDirectory()).toBe(true);
  });
});

describe("TestRemoveIfOnlyLinksKeepsOtherFiles", () => {
  withLinks("RemoveIfOnlyLinksKeepsOtherFiles", async () => {
    const base = tempDir();
    const target = path.join(base, "repo");
    mkdir(target);
    const dir = path.join(base, "alpha");
    linkWorkspace(dir, target, "a");
    writeFileSync(path.join(dir, "notes.md"), "x", { mode: 0o600 });

    expect(await new Dirs().removeIfOnlyLinks(abs(dir))).toBe(false);

    // リンクが消えていない
    expect(lstatOk(path.join(dir, "a"))).toBe(true);
  });
});

describe("TestRemoveIfOnlyLinksKeepsNonEmptyTasks", () => {
  withLinks("RemoveIfOnlyLinksKeepsNonEmptyTasks", async () => {
    const base = tempDir();
    const target = path.join(base, "repo");
    mkdir(target);
    const dir = path.join(base, "alpha");
    linkWorkspace(dir, target, "a");
    mkdir(path.join(dir, "tasks", "x"));

    expect(await new Dirs().removeIfOnlyLinks(abs(dir))).toBe(false);

    // リンクが消えていない
    expect(lstatOk(path.join(dir, "a"))).toBe(true);
  });
});

describe("TestRemoveIfOnlyLinksMissing", () => {
  test("RemoveIfOnlyLinksMissing", async () => {
    const dir = path.join(tempDir(), "nope");

    expect(await new Dirs().removeIfOnlyLinks(abs(dir))).toBe(true);
  });
});

describe("TestRemoveIfOnlyLinksKeepsSymlinkedDir", () => {
  withLinks("RemoveIfOnlyLinksKeepsSymlinkedDir", async () => {
    const base = tempDir();
    const target = path.join(base, "repo");
    mkdir(target);
    // 行き先は、リンクと空の tasks/ だけ(dir そのものなら消してよい中身)
    const realDir = path.join(base, "realDir");
    linkWorkspace(realDir, target, "a");
    mkdir(path.join(realDir, "tasks"));
    const dir = path.join(base, "alpha");
    symlink(realDir, dir);

    expect(await new Dirs().removeIfOnlyLinks(abs(dir))).toBe(false);

    // dir のリンクが消えていない
    expect(lstatOk(dir)).toBe(true);
    // リンクの行き先の中身が消えていない
    for (const p of [path.join(realDir, "a"), path.join(realDir, "tasks")]) expect(lstatOk(p)).toBe(true);
  });
});

describe("TestEnsureDir", () => {
  test("EnsureDir", async () => {
    const base = abs(tempDir());
    const d = new Dirs();

    const dir = base.join("a", "b");
    // 無ければ作り、あれば何もしない
    for (let i = 0; i < 2; i++) {
      await d.ensureDir(dir);
      expect(statSync(dir.toString()).isDirectory()).toBe(true);
    }

    // ファイルを指定すると ConflictError
    const file = base.join("file");
    writeFileSync(file.toString(), "", { mode: 0o600 });
    const e = await rejection(d.ensureDir(file));
    expect(e).toBeInstanceOf(ConflictError);
  });
});

describe("TestReadPolicy", () => {
  test("ReadPolicy", async () => {
    const base = abs(tempDir());
    const d = new Dirs();

    // 無ければ無いと返す
    expect(await d.readPolicy(base)).toEqual({ ok: false });

    // あれば中身を UTF-8 で返す
    writeFileSync(path.join(base.toString(), "tsumugi.md"), "## エージェント\n日本語\n", { mode: 0o600 });
    expect(await d.readPolicy(base)).toEqual({ ok: true, value: "## エージェント\n日本語\n" });
  });

  test("フォルダなら投げる", async () => {
    const base = abs(tempDir());
    mkdir(path.join(base.toString(), "tsumugi.md"));
    const e = await rejection(new Dirs().readPolicy(base));
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).toStartWith(`read ${path.join(base.toString(), "tsumugi.md")}: `);
  });

  test("取り消されていたら reason を投げる", async () => {
    const ac = new AbortController();
    const reason = new Error("取り消し");
    ac.abort(reason);
    expect(await rejection(new Dirs().readPolicy(abs(tempDir()), ac.signal))).toBe(reason);
  });
});

describe("TestRemoveIfOnlyLinksWithPolicy", () => {
  withLinks("リンクと空の tasks/ と tsumugi.md だけなら消して true", async () => {
    const base = tempDir();
    const target = path.join(base, "repo");
    mkdir(target);
    const dir = path.join(base, "alpha");
    linkWorkspace(dir, target, "a");
    mkdir(path.join(dir, "tasks"));
    writeFileSync(path.join(dir, "tsumugi.md"), "## エージェント\n", { mode: 0o600 });

    expect(await new Dirs().removeIfOnlyLinks(abs(dir))).toBe(true);
    expect(lstatOk(dir)).toBe(false);
    expect(statSync(target).isDirectory()).toBe(true);
  });

  withLinks("ほかのファイルがあれば何も消さず、tsumugi.md も残して false", async () => {
    const base = tempDir();
    const target = path.join(base, "repo");
    mkdir(target);
    const dir = path.join(base, "alpha");
    linkWorkspace(dir, target, "a");
    writeFileSync(path.join(dir, "notes.md"), "x", { mode: 0o600 });
    writeFileSync(path.join(dir, "tsumugi.md"), "## エージェント\n", { mode: 0o600 });

    expect(await new Dirs().removeIfOnlyLinks(abs(dir))).toBe(false);
    expect(lstatOk(path.join(dir, "a"))).toBe(true);
    expect(lstatOk(path.join(dir, "tsumugi.md"))).toBe(true);
  });

  test("tsumugi.md がフォルダなら消さずに false", async () => {
    const dir = path.join(tempDir(), "alpha");
    mkdir(path.join(dir, "tsumugi.md"));

    expect(await new Dirs().removeIfOnlyLinks(abs(dir))).toBe(false);
    expect(lstatOk(path.join(dir, "tsumugi.md"))).toBe(true);
  });
});

describe("TestEnsurePolicy", () => {
  test("無ければ template を書いてパスを返す", async () => {
    const base = abs(tempDir());
    const want = path.join(base.toString(), "tsumugi.md");
    const p = await new Dirs().ensurePolicy(base, "# 雛形\n");
    expect(p.toString()).toBe(want);
    expect(readFileSync(want, "utf8")).toBe("# 雛形\n");
  });

  test("あれば中身を変えずにパスを返す", async () => {
    const base = abs(tempDir());
    const want = path.join(base.toString(), "tsumugi.md");
    writeFileSync(want, "# 自分の方針\n", { mode: 0o600 });
    const p = await new Dirs().ensurePolicy(base, "# 雛形\n");
    expect(p.toString()).toBe(want);
    expect(readFileSync(want, "utf8")).toBe("# 自分の方針\n");
  });

  test("取り消されていたら reason を投げる", async () => {
    const ac = new AbortController();
    const reason = new Error("取り消し");
    ac.abort(reason);
    expect(await rejection(new Dirs().ensurePolicy(abs(tempDir()), "x", ac.signal))).toBe(reason);
  });

  test("ワークスペースのフォルダが無ければ ConflictError", async () => {
    const got = await rejection(new Dirs().ensurePolicy(abs(path.join(tempDir(), "gone")), "x"));
    expect(got).toBeInstanceOf(ConflictError);
    expect((got as Error).message).toBe(
      "いまの状態ではできません: 方針ファイルを書けません: ワークスペースのフォルダがありません",
    );
  });

  test("tsumugi.md がフォルダなら ConflictError", async () => {
    const base = tempDir();
    mkdir(path.join(base, "tsumugi.md"));
    const got = await rejection(new Dirs().ensurePolicy(abs(base), "x"));
    expect(got).toBeInstanceOf(ConflictError);
    expect((got as Error).message).toBe(
      "いまの状態ではできません: 方針ファイルを開けません: tsumugi.md がファイルではありません",
    );
  });

  withLinks("tsumugi.md が行き先の無いリンクなら ConflictError で、行き先を作らない", async () => {
    const base = tempDir();
    symlink(path.join(base, "missing.md"), path.join(base, "tsumugi.md"));
    expect(await rejection(new Dirs().ensurePolicy(abs(base), "x"))).toBeInstanceOf(ConflictError);
    expect(lstatOk(path.join(base, "missing.md"))).toBe(false);
  });

  withLinks("tsumugi.md がファイルを指すリンクなら、書かずにパスを返す", async () => {
    const base = tempDir();
    const target = path.join(base, "mine.md");
    writeFileSync(target, "# 自分の方針\n", { mode: 0o600 });
    symlink(target, path.join(base, "tsumugi.md"));
    const p = await new Dirs().ensurePolicy(abs(base), "x");
    expect(p.toString()).toBe(path.join(base, "tsumugi.md"));
    expect(readFileSync(target, "utf8")).toBe("# 自分の方針\n");
  });
});

describe("TestLoadAndSavePolicy", () => {
  test("無ければ無いと返し、保存で作る", async () => {
    const base = abs(tempDir());
    const d = new Dirs();
    expect(await d.loadPolicy(base)).toEqual({ ok: false });
    await d.savePolicy(base, "## リード\n日本語\n");
    expect(await d.loadPolicy(base)).toEqual({ ok: true, value: "## リード\n日本語\n" });
  });

  test("短い文で上書きしても、前の中身が残らない", async () => {
    const base = abs(tempDir());
    const d = new Dirs();
    await d.savePolicy(base, "長い方針の文\n");
    await d.savePolicy(base, "短い\n");
    expect(await d.loadPolicy(base)).toEqual({ ok: true, value: "短い\n" });
  });

  test("ワークスペースのフォルダが無ければ ConflictError", async () => {
    const gone = abs(path.join(tempDir(), "gone"));
    const d = new Dirs();
    for (const got of [await rejection(d.loadPolicy(gone)), await rejection(d.savePolicy(gone, "x"))]) {
      expect(got).toBeInstanceOf(ConflictError);
      expect((got as Error).message).toBe(
        "いまの状態ではできません: 方針ファイルを書けません: ワークスペースのフォルダがありません",
      );
    }
  });

  test("tsumugi.md がフォルダなら ConflictError", async () => {
    const base = tempDir();
    mkdir(path.join(base, "tsumugi.md"));
    const got = await rejection(new Dirs().loadPolicy(abs(base)));
    expect(got).toBeInstanceOf(ConflictError);
    expect((got as Error).message).toBe(
      "いまの状態ではできません: 方針ファイルを開けません: tsumugi.md がファイルではありません",
    );
  });

  test("UTF-8 でなければ ConflictError", async () => {
    const base = tempDir();
    // Shift_JIS の「方針」
    writeFileSync(path.join(base, "tsumugi.md"), Buffer.from([0x95, 0xfb, 0x90, 0x6a]), { mode: 0o600 });
    const got = await rejection(new Dirs().loadPolicy(abs(base)));
    expect(got).toBeInstanceOf(ConflictError);
    expect((got as Error).message).toBe(
      "いまの状態ではできません: 方針ファイルを開けません: tsumugi.md の文字コードが UTF-8 ではありません",
    );
  });

  test("書く権限が無ければ ConflictError で、中身を変えない", async () => {
    const base = tempDir();
    const p = path.join(base, "tsumugi.md");
    writeFileSync(p, "# 自分の方針\n", { mode: 0o600 });
    chmodSync(p, 0o400);
    // Windows では読み取り専用のままだと後始末で消せない
    cleanups.push(() => chmodSync(p, 0o600));
    const got = await rejection(new Dirs().savePolicy(abs(base), "x"));
    expect(got).toBeInstanceOf(ConflictError);
    expect((got as Error).message).toBe(
      "いまの状態ではできません: 方針ファイルを書けません: 書き込みの権限がありません",
    );
    expect(readFileSync(p, "utf8")).toBe("# 自分の方針\n");
  });

  withLinks("リンクなら行き先に書き、リンクのまま残す", async () => {
    const base = tempDir();
    const target = path.join(base, "mine.md");
    writeFileSync(target, "# 前\n", { mode: 0o600 });
    symlink(target, path.join(base, "tsumugi.md"));
    await new Dirs().savePolicy(abs(base), "# 後\n");
    expect(readFileSync(target, "utf8")).toBe("# 後\n");
    expect(lstatSync(path.join(base, "tsumugi.md")).isSymbolicLink()).toBe(true);
  });

  withLinks("行き先の無いリンクなら ConflictError", async () => {
    const base = tempDir();
    symlink(path.join(base, "missing.md"), path.join(base, "tsumugi.md"));
    expect(await rejection(new Dirs().loadPolicy(abs(base)))).toBeInstanceOf(ConflictError);
  });
});

// Windows の Bun の rm と removeIfOnlyLinks が、リンクの中へ入って行き先を消さないことを確かめる。
describe("Review Focus", () => {
  // newLinkedWorkspace は、中身のあるディレクトリを指すディレクトリのリンクを置いたワークスペースを作る。
  function newLinkedWorkspace(): { dir: string; target: string; inner: string } {
    const base = tempDir();
    const target = path.join(base, "repo");
    const inner = path.join(target, "src", "main.go");
    mkdir(path.dirname(inner));
    writeFileSync(inner, "package main\n", { mode: 0o644 });
    const dir = path.join(base, "ws", "alpha");
    linkWorkspace(dir, target, "repo");
    return { dir, target, inner };
  }

  withLinks("removeAll はリンクの行き先とその中身を残す", async () => {
    const { dir, target, inner } = newLinkedWorkspace();

    await new Dirs().removeAll(abs(dir));

    expect(lstatOk(dir)).toBe(false);
    expect(statSync(target).isDirectory()).toBe(true);
    expect(statSync(inner).isFile()).toBe(true);
  });

  withLinks("removeIfOnlyLinks はリンクの行き先とその中身を残す", async () => {
    const { dir, target, inner } = newLinkedWorkspace();

    expect(await new Dirs().removeIfOnlyLinks(abs(dir))).toBe(true);

    expect(lstatOk(dir)).toBe(false);
    expect(statSync(target).isDirectory()).toBe(true);
    expect(statSync(inner).isFile()).toBe(true);
  });
});
