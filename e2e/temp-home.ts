// 利用者の環境に触れずに動かすための、一時的なホーム。git の設定と、画面から選ぶリポも中に作る。
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// ホームと git の設定を home に向けた、環境変数の全部。
// 継いだ GIT_DIR などは git -C より優先されて利用者のリポに書いてしまい、XDG_ と CLAUDE は利用者の設定を指すので落とす。
// Git Bash の場所だけは、アプリが探すのに使うので残す
export function isolatedEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    const drop = /^(GIT_|XDG_|CLAUDE)/i.test(key) && key !== "CLAUDE_CODE_GIT_BASH_PATH";
    if (value !== undefined && !drop) env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_GLOBAL: path.join(home, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
}

// 一時的なホームを作る。中には、裸の origin を持ちコミットが 1 つあるリポ repos/app と、空の workspaces がある
export function createTempHome(): string {
  // Windows の 8.3 の名前と macOS の /var のリンクを、本体が返すパスとそろえる
  const home = realpathSync.native(mkdtempSync(path.join(tmpdir(), "tsumugi-e2e-")));
  try {
    writeFileSync(path.join(home, "gitconfig"), "[user]\n  name = e2e\n  email = e2e@example.com\n");
    mkdirSync(path.join(home, "workspaces"));
    createRepo(home, "app");
    return home;
  } catch (e) {
    removeTempHome(home);
    throw e;
  }
}

export function removeTempHome(home: string): void {
  try {
    // Windows では、終わった直後のプロセスがファイルをつかんでいることがある
    rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch (e) {
    // 投げると元の失敗が隠れるので、出すだけにする
    console.error(`一時的なホーム ${home} を消せません`, e);
  }
}

// 裸の origin を持ちコミットが 1 つあるリポ repos/<name> を作る
export function createRepo(home: string, name: string): void {
  const options = { cwd: home, env: isolatedEnv(home), windowsHide: true };
  // もうどこかのリポの中とみなされるなら、このあとの git が利用者のリポに書いてしまう
  if (spawnSync("git", ["rev-parse", "--git-dir"], options).status === 0) {
    throw new Error(`${home} が、ほかのリポの中とみなされています`);
  }
  const git = (...args: string[]) => execFileSync("git", args, { ...options, stdio: "pipe" });
  const origin = path.join(home, `${name}.git`);
  const repo = path.join(home, "repos", name);
  git("init", "--bare", "-b", "main", origin);
  git("init", "-b", "main", repo);
  git("-C", repo, "commit", "--allow-empty", "-m", "最初のコミット");
  git("-C", repo, "remote", "add", "origin", origin);
  git("-C", repo, "push", "-u", "origin", "main");
  git("-C", repo, "remote", "set-head", "origin", "main");
}
