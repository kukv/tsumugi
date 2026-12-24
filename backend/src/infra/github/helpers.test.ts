// infra/github のテストで共有する補助(Go では github_test.go と remote_test.go に散っているもの)。テストは置かない。
import { afterEach } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// git を使うテストの時間の上限。Windows の CI では git の起動が遅い。
export const timeout = 30_000;

// git が無ければ git を使うテストを飛ばす(Go の repoWithOrigin の t.Skip)。
export const hasGit = Bun.which("git") !== null;

const saved = new Map<string, string | undefined>();
const temps: string[] = [];

// Go の t.Setenv。テストのあとに setup が戻す。
export function setenv(key: string, value: string): void {
  if (!saved.has(key)) saved.set(key, process.env[key]);
  process.env[key] = value;
}

// テストのファイルの先頭で呼ぶ。各テストのあとに、変えた環境変数を戻し、一時ディレクトリを消す。
export function setup(): void {
  afterEach(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    saved.clear();
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
}

// Go の t.TempDir()。macOS の /var → /private/var の symlink をたどった実体のパスにする。
export function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tsumugi-github-")));
  temps.push(dir);
  return dir;
}

// p が投げた値を返す。投げなければ失敗にする。
export async function rejection(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => {
      throw new Error("投げなかった");
    },
    (e: unknown) => e,
  );
}
