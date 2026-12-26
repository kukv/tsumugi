import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import * as fspath from "../../domain/fspath/fspath";
import * as repo from "../../domain/repo/repo";
import { run } from "../proc/proc";
import { Scanner } from "./reposcan";

// Git for Windows は node の devNull(\\.\nul)を読めないので、NUL を使う。
const nullFile = process.platform === "win32" ? "NUL" : devNull;

// git を使うテストの時間の上限。Windows の CI では git の起動が遅い。
const timeout = 30_000;

const noGit = Bun.which("git") === null;
const it = test.skipIf(noGit);

// シンボリックリンクを作れない(Windows でリンクを作る権限の無い runner など)ときは飛ばす。
// テストの中で飛ばせないので、読み込むときに作れるかを確かめる。
const cannotSymlink: boolean = (() => {
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-reposcan-probe-"));
  try {
    mkdirSync(path.join(dir, "target"));
    symlinkSync(path.join(dir, "target"), path.join(dir, "link"), "dir");
    return false;
  } catch {
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

// 権限で読めないディレクトリを作れない(Windows や root で動いている)ときは飛ばす。
const cannotLock: boolean = (() => {
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-reposcan-probe-"));
  const locked = path.join(dir, "locked");
  try {
    mkdirSync(locked, { mode: 0o000 });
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

const saved = new Map<string, string | undefined>();
const temps: string[] = [];
const cleanups: (() => void)[] = [];

function setenv(key: string, value: string): void {
  if (!saved.has(key)) saved.set(key, process.env[key]);
  process.env[key] = value;
}

afterEach(() => {
  for (const f of cleanups.splice(0)) f();
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// newRoot はユーザーの git の設定を切り離して、実パスにした置き場所を作る。
function newRoot(): string {
  setenv("GIT_CONFIG_GLOBAL", nullFile);
  setenv("GIT_CONFIG_SYSTEM", nullFile);
  setenv("GIT_CONFIG_NOSYSTEM", "1");
  setenv("GIT_AUTHOR_NAME", "t");
  setenv("GIT_AUTHOR_EMAIL", "t@example.com");
  setenv("GIT_COMMITTER_NAME", "t");
  setenv("GIT_COMMITTER_EMAIL", "t@example.com");
  // macOS の一時ディレクトリはシンボリックリンクの下なので、期待値は実パスで組む
  // 本体の fs/promises の realpath と同じ展開にする(Windows の Bun は RUNNER~1 のような 8.3 の名前を native の方でだけ展開する)。
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "tsumugi-reposcan-")));
  temps.push(dir);
  return dir;
}

async function gitT(...args: string[]): Promise<void> {
  const { code, stdout, stderr } = await run("git", args);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: exit status ${code}\n${stdout}${stderr}`);
}

async function initRepo(dir: string): Promise<void> {
  await gitT("init", "-q", "-b", "main", dir);
  await gitT("-C", dir, "remote", "add", "origin", "https://example.com/o/r.git");
}

function abs(p: string): fspath.Abs {
  return fspath.newAbs(p);
}

function scan(skip: fspath.Abs, ...roots: string[]): Promise<repo.Candidate[]> {
  return new Scanner().scan(roots.map(abs), skip);
}

function dirs(cs: readonly repo.Candidate[]): string[] {
  return cs.map((c) => c.dir.toString());
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => {
      throw new Error("投げなかった");
    },
    (e: unknown) => e,
  );
}

// 権限が無いことによる失敗か。包んだ元(cause)の code を見る。
function isPermission(e: unknown): boolean {
  const cause = e instanceof Error ? e.cause : undefined;
  const code = (cause as { code?: unknown } | undefined)?.code;
  return code === "EACCES" || code === "EPERM";
}

describe("TestScanFindsReposWithOrigin", () => {
  it(
    "ScanFindsReposWithOrigin",
    async () => {
      const root = newRoot();
      await initRepo(path.join(root, "a"));
      await gitT("init", "-q", path.join(root, "b"));
      await initRepo(path.join(root, "my app"));

      const got = await scan(fspath.zeroAbs, root);

      expect(dirs(got)).toEqual([path.join(root, "a"), path.join(root, "b"), path.join(root, "my app")]);
      expect(got.map((c) => c.problem)).toEqual([repo.problemNone, repo.problemNoOrigin, repo.problemBadName]);
    },
    timeout,
  );
});

describe("TestScanStopsAtRepoAndDepth", () => {
  it(
    "ScanStopsAtRepoAndDepth",
    async () => {
      const root = newRoot();
      await initRepo(path.join(root, "a"));
      await initRepo(path.join(root, "a", "nested"));
      await initRepo(path.join(root, "1", "2", "3", "r"));
      await initRepo(path.join(root, "1", "2", "3", "4", "r"));
      await initRepo(path.join(root, ".cache", "r"));

      const got = await scan(fspath.zeroAbs, root);

      expect(dirs(got)).toEqual([path.join(root, "1", "2", "3", "r"), path.join(root, "a")]);
    },
    timeout,
  );
});

describe("TestScanSkipsWorkspaceRootAndLinkedWorktrees", () => {
  it(
    "ScanSkipsWorkspaceRootAndLinkedWorktrees",
    async () => {
      const root = newRoot();
      const a = path.join(root, "a");
      await initRepo(a);
      await gitT("-C", a, "commit", "-q", "--allow-empty", "-m", "init");
      await gitT("-C", a, "worktree", "add", "-q", "--detach", path.join(root, "wt"));
      await initRepo(path.join(root, "work", "task", "r"));

      // 置き場所と大文字小文字が違っても同じフォルダとみなす
      const got = await scan(abs(path.join(root, "WORK")), root);

      expect(dirs(got)).toEqual([a]);
    },
    timeout,
  );
});

describe("TestScanResolvesSymlinks", () => {
  test.skipIf(noGit || cannotSymlink)(
    "ScanResolvesSymlinks",
    async () => {
      const root = newRoot();
      await initRepo(path.join(root, "a"));
      await initRepo(path.join(root, "work", "r"));
      const link = path.join(newRoot(), "link");
      symlinkSync(root, link, "dir");

      const got = await scan(abs(path.join(link, "work")), link, root);

      expect(dirs(got)).toEqual([path.join(root, "a")]);
      expect(got[0]?.path.toString()).toBe(path.join(root, "a"));
    },
    timeout,
  );
});

describe("TestScanDedupesOverlappingRoots", () => {
  it(
    "ScanDedupesOverlappingRoots",
    async () => {
      const root = newRoot();
      const sub = path.join(root, "sub");
      await initRepo(path.join(sub, "r"));
      await initRepo(path.join(root, "z"));

      const got = await scan(fspath.zeroAbs, sub, root);

      expect(dirs(got)).toEqual([path.join(sub, "r"), path.join(root, "z")]);
    },
    timeout,
  );
});

describe("TestScanSkipsMissingRoot", () => {
  it(
    "ScanSkipsMissingRoot",
    async () => {
      const root = newRoot();
      await initRepo(path.join(root, "a"));

      const got = await scan(fspath.zeroAbs, path.join(root, "missing"), root);

      expect(dirs(got)).toEqual([path.join(root, "a")]);
    },
    timeout,
  );
});

describe("TestScanUnreadableFolder", () => {
  test.skipIf(noGit || cannotLock)(
    "ScanUnreadableFolder",
    async () => {
      const root = newRoot();
      await initRepo(path.join(root, "a"));
      const locked = path.join(root, "locked");
      mkdirSync(locked, { mode: 0o000 });
      cleanups.push(() => chmodSync(locked, 0o755));

      // 途中の読めないフォルダは飛ばす
      expect(dirs(await scan(fspath.zeroAbs, root))).toEqual([path.join(root, "a")]);

      // 置き場所そのものが読めないのはエラー
      const e = await rejection(new Scanner().scan([abs(locked)], fspath.zeroAbs));
      expect(isPermission(e)).toBe(true);
      // count は投げるので exists は見えず、エラーだけを確かめる
      const ce = await rejection(new Scanner().count(abs(locked)));
      expect(isPermission(ce)).toBe(true);
    },
    timeout,
  );
});

describe("TestScanStopsWhenCanceled", () => {
  it(
    "ScanStopsWhenCanceled",
    async () => {
      const root = newRoot();
      await initRepo(path.join(root, "a"));
      const ac = new AbortController();
      ac.abort();

      const e = await rejection(new Scanner().scan([abs(root)], fspath.zeroAbs, ac.signal));

      expect(e).toBe(ac.signal.reason);
    },
    timeout,
  );
});

describe("TestCount", () => {
  it(
    "Count",
    async () => {
      const root = newRoot();
      await initRepo(path.join(root, "a"));
      await gitT("init", "-q", path.join(root, "b"));
      await initRepo(path.join(root, "my app"));
      const file = path.join(root, "file");
      writeFileSync(file, "", { mode: 0o644 });

      const cases: [string, boolean, number][] = [
        [root, true, 3],
        [path.join(root, "missing"), false, 0],
        [file, false, 0],
      ];
      for (const [r, exists, repos] of cases) {
        expect(await new Scanner().count(abs(r))).toEqual({ exists, repos });
      }
    },
    timeout,
  );

  test("数えているあいだもイベントループに処理を返す(先に積んだ setImmediate が、count が終わる前に動く)", async () => {
    const root = newRoot();
    for (const a of ["a", "b", "c"]) {
      for (const b of ["x", "y", "z"]) mkdirSync(path.join(root, a, b), { recursive: true });
    }
    // setTimeout(0) は bun では 1 ミリ秒あとなので、fs の 1 回の往復より遅いことがある。イベントループを 1 周すれば動く setImmediate で見る
    let fired = false;
    const immediate = setImmediate(() => {
      fired = true;
    });
    try {
      let firedBeforeDone = false;
      await new Scanner().count(abs(root)).then(() => {
        firedBeforeDone = fired;
      });
      expect(firedBeforeDone).toBe(true);
    } finally {
      clearImmediate(immediate);
    }
  });
});

describe("TestScanSkipsRepoGitCannotRead", () => {
  it(
    "ScanSkipsRepoGitCannotRead",
    async () => {
      const root = newRoot();
      await initRepo(path.join(root, "a"));
      const broken = path.join(root, "b");
      await initRepo(broken);
      writeFileSync(path.join(broken, ".git", "config"), "[broken", { mode: 0o644 });
      await initRepo(path.join(root, "c"));

      // 飛ばしたことはログに残す(出力には出さない)
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const got = await scan(fspath.zeroAbs, root);

        expect(dirs(got)).toEqual([path.join(root, "a"), path.join(root, "c")]);
        expect(warn).toHaveBeenCalledWith("リポジトリを読めないため飛ばします", expect.anything());
      } finally {
        warn.mockRestore();
      }
    },
    timeout,
  );
});

describe("TestScanDoesNotReadOuterRepoOrigin", () => {
  it(
    "ScanDoesNotReadOuterRepoOrigin",
    async () => {
      const outer = newRoot();
      await initRepo(outer);
      const root = path.join(outer, "root");
      mkdirSync(path.join(root, "empty", ".git"), { recursive: true });

      const got = await scan(fspath.zeroAbs, root);

      expect(dirs(got)).toEqual([path.join(root, "empty")]);
      expect(got[0]?.problem).toBe(repo.problemNoOrigin);
    },
    timeout,
  );
});
