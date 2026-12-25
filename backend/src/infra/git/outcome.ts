// エージェントの成果(差分、件名、push)を git で調べる。
// Git のメソッドの本体。git.ts の Git から 1 行で呼ぶ。
import type * as branch from "../../domain/branch/branch";
import { ConflictError, quote } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as outcome from "../../domain/outcome/outcome";
import { trimSpace } from "../../domain/strings";
import type * as proc from "../proc/proc";
import { exitStatus, message, withTimeout } from "../proc/proc";
import { execGit, remote, revListCount, run, runEnv, uncommittedFiles } from "./git";

// pushTimeout は git push を待つ上限。pre-push フックが走ることがあるので長くとる。
const pushTimeout = 5 * 60_000;

// pushReasonLines は画面に出す push の失敗の理由の行数。フックは何百行も書くことがある。
const pushReasonLines = 10;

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

// commitSubjects は origin/<base> より進んだコミットの件名を、古い順に返す。
export async function commitSubjects(
  worktree: fspath.Abs,
  b: branch.Name,
  base: branch.Name,
  signal?: AbortSignal,
): Promise<string[]> {
  const out = await run(
    ["-C", worktree.toString(), "log", "--no-show-signature", "--reverse", "--format=%s", aheadRange(b, base)],
    signal,
  );
  if (out === "") return [];
  return (out.endsWith("\n") ? out.slice(0, -1) : out).split("\n");
}

// push は force せずに b だけを origin の同じ名前へ送る(タグは送らない)。
// -u で、worktree が本体と共有する .git/config に b の追跡先が書かれる。
// 失敗は ConflictError で包み、git とフックの出力の終わりの行を理由にする。全文はログに残す。
// 取り消しと時間切れも ConflictError で包み、cause に signal の reason を持つ。
export async function push(worktree: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void> {
  const ctx = withTimeout(signal, pushTimeout);
  const ref = `refs/heads/${b.toString()}`;
  let r: proc.RunResult | undefined;
  let err: unknown;
  try {
    r = await execGit(
      {},
      [
        "-C",
        worktree.toString(),
        "-c",
        "advice.pushUpdateRejected=false",
        "push",
        "--no-follow-tags",
        "-u",
        remote,
        `${ref}:${ref}`,
      ],
      ctx,
    );
    if (r.code === 0) return;
    err = exitStatus(r.code);
  } catch (e) {
    // 起動できなかったか、取り消された
    err = message(e);
  }
  // pre-push フックは標準出力にだけ書くことがある。git の失敗の行が終わりに残るよう、標準エラーを後に置く
  const output = r === undefined ? "" : trimSpace(`${trimSpace(r.stdout)}\n${r.stderr}`);
  console.error("push できませんでした", { worktree: worktree.toString(), branch: b.toString(), err, output });
  let reason = lastLines(output, pushReasonLines);
  if (reason === "") reason = String(err);
  // 取り消しと時間切れでは、git の出力が残らないので理由を足す
  if (ctx.aborted) {
    throw new ConflictError(`push が時間切れか取り消しで止まりました(${message(ctx.reason)}): ${reason}`, {
      cause: ctx.reason,
    });
  }
  throw new ConflictError(`push できませんでした: ${reason}`);
}

// lastLines は s の終わりの n 行を返す。
function lastLines(s: string, n: number): string {
  const lines = s.split("\n");
  return lines.slice(Math.max(0, lines.length - n)).join("\n");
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
