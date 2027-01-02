// infra/git のテストで共有する補助。テストは置かない。
import { afterAll, afterEach } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import * as branch from "../../domain/branch/branch";
import * as fspath from "../../domain/fspath/fspath";
import { trimSpace } from "../../domain/strings";
import { run } from "../proc/proc";

// Git for Windows は node の devNull(\\.\nul)を読めないので、NUL を使う。
const nullFile = process.platform === "win32" ? "NUL" : devNull;

// git を使うテストの時間の上限。Windows の CI では git の起動が遅い。
export const timeout = 30_000;

// git が無ければ git を使うテストを飛ばす。
export const hasGit = Bun.which("git") !== null;

const saved = new Map<string, string | undefined>();
const temps: string[] = [];
// newOriginAndClone が写す元。ファイルごとに 1 回だけ作る
let template: string | undefined;

function setenv(key: string, value: string): void {
  if (!saved.has(key)) saved.set(key, process.env[key]);
  process.env[key] = value;
}

// テストのファイルの先頭で呼ぶ。各テストのあとに、変えた環境変数を戻し、一時ディレクトリを消す。写す元は、最後に消す。
export function setup(): void {
  afterEach(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    saved.clear();
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  afterAll(() => {
    if (template !== undefined) rmSync(template, { recursive: true, force: true });
    template = undefined;
  });
}

// isolate はユーザーの git の設定に左右されないようにする(利用者の設定のファイルは読みも書きもしない)。
export function isolate(): void {
  setenv("GIT_CONFIG_GLOBAL", nullFile);
  setenv("GIT_CONFIG_SYSTEM", nullFile);
  setenv("GIT_CONFIG_NOSYSTEM", "1");
  setenv("GIT_AUTHOR_NAME", "t");
  setenv("GIT_AUTHOR_EMAIL", "t@example.com");
  setenv("GIT_COMMITTER_NAME", "t");
  setenv("GIT_COMMITTER_EMAIL", "t@example.com");
}

// テストごとの一時ディレクトリ。macOS の /var → /private/var の symlink をたどった実体のパスにする。
export function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tsumugi-git-")));
  temps.push(dir);
  return dir;
}

// git を dir で流し、標準出力と標準エラーを合わせて前後の空白を落としたものを返す。失敗したら投げる。
export async function gitT(dir: string, ...args: string[]): Promise<string> {
  const { code, stdout, stderr } = await run("git", ["-C", dir, ...args]);
  if (code !== 0) {
    throw new Error(`git ${args.join(" ")}: exit status ${code}\n${stdout}${stderr}`);
  }
  return trimSpace(stdout + stderr);
}

export async function commitFile(dir: string, name: string): Promise<void> {
  writeFileSync(path.join(dir, name), name, { mode: 0o644 });
  await gitT(dir, "add", name);
  await gitT(dir, "commit", "-m", name);
}

// newOriginAndClone は bare の origin と、リポジトリの本体に見立てた clone を作る。
// root を渡すと、その下に origin.git と cloneName を作る(無ければ root を作る)。
// git の起動は遅い(Windows では特に)ので、1 回だけ作ったものを写し、origin の場所だけを直す。
export async function newOriginAndClone(
  root: string = tempDir(),
  cloneName = "clone",
): Promise<{ origin: fspath.Abs; clone: fspath.Abs }> {
  isolate();
  template ??= await newTemplate();
  mkdirSync(root, { recursive: true });
  const originDir = path.join(root, "origin.git");
  const cloneDir = path.join(root, cloneName);
  cpSync(path.join(template, "origin.git"), originDir, { recursive: true });
  cpSync(path.join(template, "clone"), cloneDir, { recursive: true });
  await gitT(cloneDir, "remote", "set-url", "origin", originDir);
  return { origin: fspath.newAbs(originDir), clone: fspath.newAbs(cloneDir) };
}

async function newTemplate(): Promise<string> {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "tsumugi-git-")));
  const originDir = path.join(root, "origin.git");
  const cloneDir = path.join(root, "clone");
  await gitT(root, "init", "--bare", "-b", "main", originDir);
  await gitT(root, "init", "-b", "main", cloneDir);
  await gitT(cloneDir, "remote", "add", "origin", originDir);
  await commitFile(cloneDir, "README");
  await gitT(cloneDir, "push", "-u", "origin", "main");
  await gitT(cloneDir, "remote", "set-head", "origin", "main");
  return root;
}

export function name(s: string): branch.Name {
  return branch.newName(s);
}
