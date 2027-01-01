// infra/agent のガードのテスト(guard.test.ts と claude/hook.test.ts)で共有する補助。テストは置かない。
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import * as fspath from "../../domain/fspath/fspath";
import type { AgentGuard, LeadGuard, LeadWorktrees } from "../../domain/guard/guard";
import { run } from "../proc/proc";

// git を使うテストの時間の上限。Windows の CI では git の起動が遅い。
export const timeout = 30_000;

// Git for Windows は node の devNull(\\.\nul)を読めないので、NUL を使う。
const nullFile = process.platform === "win32" ? "NUL" : devNull;

// git が無ければ git を使うテストを飛ばす。
export const noGit = Bun.which("git") === null;

// シンボリックリンクを作れない(Windows で権限が無い)ときは飛ばす。
export const cannotSymlink: boolean = (() => {
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-guard-probe-"));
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

const dirs: string[] = [];

// tempDir で作ったディレクトリを消す。afterEach で呼ぶ。
export function cleanup(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

// テストごとの一時ディレクトリ。real なら実パスにして返す。
export function tempDir(real = true): string {
  const d = mkdtempSync(path.join(tmpdir(), "tsumugi-guard-"));
  dirs.push(d);
  return real ? realpathSync(d) : d;
}

export function symlink(target: string, link: string, type: "dir" | "file" | "junction" = "file"): void {
  symlinkSync(target, link, type);
}

// 利用者の git の設定に左右されずに git を流す。
export async function gitT(dir: string, ...args: string[]): Promise<{ code: number; out: string }> {
  const { code, stdout, stderr } = await run("git", ["-C", dir, ...args], {
    env: {
      GIT_CONFIG_GLOBAL: nullFile,
      GIT_CONFIG_SYSTEM: nullFile,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  });
  return { code, out: stdout + stderr };
}

export async function mustGit(dir: string, ...args: string[]): Promise<void> {
  const { code, out } = await gitT(dir, ...args);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: exit status ${code}\n${out}`);
}

// ブランチの無い worktree を本物の git で作る。
export async function newDetachedWorktree(): Promise<fspath.Abs> {
  const root = tempDir();
  const repo = path.join(root, "repo");
  await mustGit(root, "init", "-b", "main", repo);
  writeFileSync(path.join(repo, "a.txt"), "base");
  await mustGit(repo, "add", "a.txt");
  await mustGit(repo, "commit", "-m", "base");
  const wt = fspath.newAbs(path.join(root, "wt"));
  await mustGit(repo, "worktree", "add", "--detach", wt.toString());
  return wt;
}

// 守るフォルダの既定の場所(作らない)。
export const noSecret = fspath.newAbs(path.join(tmpdir(), "tsumugi-guard-none", "remote"));

// worktree と taskDir の範囲を作る。空はゼロ値。spec は承認済みとする。
export function scope(worktree: string, taskDir = "", secret = noSecret): AgentGuard {
  return {
    kind: "agent",
    worktree: worktree === "" ? fspath.zeroAbs : fspath.newAbs(worktree),
    taskDir: taskDir === "" ? fspath.zeroAbs : fspath.newAbs(taskDir),
    approved: async () => true,
    secrets: [secret],
  };
}

// リードの範囲を作る。current は呼ばれるたびに worktrees の次を返す(尽きたら最後のものを返す)。
export function leadScope(taskDir: string, ...worktrees: { own: string[]; agents: string[] }[]): LeadGuard {
  let i = 0;
  return {
    kind: "lead",
    taskDir: fspath.newAbs(taskDir),
    secrets: [noSecret],
    current: async (): Promise<LeadWorktrees> => {
      const w = worktrees[Math.min(i, worktrees.length - 1)];
      i++;
      if (w === undefined) throw new Error("worktree がありません");
      return { own: w.own.map((d) => fspath.newAbs(d)), agents: w.agents.map((d) => fspath.newAbs(d)) };
    },
  };
}
