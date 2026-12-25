// エージェントの成果(差分)を git で調べる。
// Git のメソッドの本体。git.ts の Git から 1 行で呼ぶ。
import type * as branch from "../../domain/branch/branch";
import { quote } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as outcome from "../../domain/outcome/outcome";
import { trimSpace } from "../../domain/strings";
import { remote, revListCount, runEnv, uncommittedFiles } from "./git";

// changes は origin/<base> から b までのコミット済みの差分と、worktree の未コミットのファイルを数える。fetch はしない。
export async function changes(
  worktree: fspath.Abs,
  b: branch.Name,
  base: branch.Name,
  signal?: AbortSignal,
): Promise<outcome.Changes> {
  // --shortstat の文を読むので、翻訳されないようにする
  const stat = await runEnv(
    { LC_ALL: "C" },
    [
      "-C",
      worktree.toString(),
      "diff",
      "--no-ext-diff",
      "--shortstat",
      `refs/remotes/${remote}/${base.toString()}...refs/heads/${b.toString()}`,
    ],
    signal,
  );
  const c = parseShortstat(stat);
  const commits = await revListCount(worktree, [aheadRange(b, base)], signal);
  const uncommitted = await uncommittedFiles(worktree, signal);
  return new outcome.Changes({ ...c, commits, uncommitted: uncommitted.length });
}

// aheadRange は b のコミットのうち origin/<base> に無いものの範囲。
function aheadRange(b: branch.Name, base: branch.Name): string {
  return `refs/remotes/${remote}/${base.toString()}..refs/heads/${b.toString()}`;
}

// parseShortstat は「 2 files changed, 3 insertions(+), 1 deletion(-)」の形を読む。
// 差分が無ければ空で、増えた行と減った行は片方だけのこともある。
function parseShortstat(raw: string): { files: number; added: number; deleted: number } {
  const c = { files: 0, added: 0, deleted: 0 };
  const s = trimSpace(raw);
  if (s === "") return c;
  for (const part of s.split(", ")) {
    const at = part.indexOf(" ");
    const num = at < 0 ? part : part.slice(0, at);
    const kind = at < 0 ? "" : part.slice(at + 1);
    // 符号と数字だけを受け付ける
    const ok = /^[+-]?[0-9]+$/.test(num);
    const n = Number.parseInt(num, 10);
    if (ok && kind.startsWith("file")) c.files = n;
    else if (ok && kind.startsWith("insertion")) c.added = n;
    else if (ok && kind.startsWith("deletion")) c.deleted = n;
    else throw new Error(`git diff --shortstat: unexpected output ${quote(s)}`);
  }
  return c;
}
