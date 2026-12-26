// PreToolUse フックで、リードの道具の呼び出しを拒否するかを判定する。
import type { Decision, Request } from "./guard";
import {
  allow,
  bashRunsGit,
  commits,
  editTarget,
  gitCommand,
  reasonBranch,
  reasonPowerShell,
  switchesBranch,
  usesWorktree,
} from "./parts";
import { canon, caseKey, foldKey, type PathStyle, styleOf } from "./pathstyle";
import { firstWrite, lastElement, splitParts, within } from "./readonly";

// リードが触れてよい範囲。パスはどれも絶対パスの文字列。
// own はリードの worktree(どのシニアにも渡していないチェックアウト)で、detached はその worktree にまだブランチが無いか。
// seniors はシニアの worktree。
export type LeadScope = {
  readonly taskDir: string;
  readonly own: readonly { readonly dir: string; readonly detached: boolean }[];
  readonly seniors: readonly string[];
};

const reasonLeadOutside = "tsumugi: リードの worktree の外のファイルは編集できません。";
const reasonSeniorReadOnly = "tsumugi: シニアの worktree は読むだけにしてください。";

function reasonLeadNoBranch(name: string): string {
  return (
    "tsumugi: worktree（" +
    name +
    "）にまだブランチがありません。変更の内容に合う名前と worktree の名前（" +
    name +
    "）を ws_branch に渡してブランチを切り、やり直してください。"
  );
}

// リードの worktree の外のファイル編集と、ブランチの切り替えと、シニアの worktree に書くコマンドを拒否する。
// ブランチがまだ無いリードの worktree では、編集とコミットも拒否し、ws_branch に worktree の名前を渡すよう伝える。
// r.detached は見ない(worktree ごとの detached を s.own が持つ)。
// パスの書き方は styleOf(s.taskDir) で決める。resolve の約束は decide と同じ。
export function decideLead(r: Request, s: LeadScope, resolve: (p: string) => string): Decision {
  const style = styleOf(s.taskDir);
  switch (r.tool) {
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit":
      return decideLeadEdit(r, s, style, resolve);
    case "PowerShell":
      return { deny: true, reason: reasonPowerShell };
    case "Bash":
      return decideLeadBash(r, s, style);
  }
  return allow;
}

// 編集の対象がリードの worktree の中かを、大文字と小文字を区別せずに(caseKey で)比べる。
function decideLeadEdit(r: Request, s: LeadScope, style: PathStyle, resolve: (p: string) => string): Decision {
  const outside: Decision = { deny: true, reason: reasonLeadOutside };
  const resolved = editTarget(r, style, resolve, outside);
  if (typeof resolved !== "string") {
    return resolved;
  }
  for (const o of s.own) {
    const realRoot = resolve(canon(style, o.dir));
    if (realRoot === "") {
      continue;
    }
    if (within(resolved, caseKey(style, realRoot))) {
      if (o.detached) {
        return { deny: true, reason: reasonLeadNoBranch(lastElement(style, o.dir)) };
      }
      return allow;
    }
  }
  return outside;
}

// Bash のコマンドを、シェルの完全な構文解析をせずに文字列で見る(最善努力)。迷ったら拒否する側に倒す。
// 区切った各部分のうち、シニアの worktree を指す部分は、読むだけのコマンドでなければ拒否する(readonly.ts の firstWrite)。
// 指さない部分は、git worktree とブランチの切り替えと、ブランチの無いリードの worktree でのコミットだけを止める。
function decideLeadBash(r: Request, s: LeadScope, style: PathStyle): Decision {
  if (bashRunsGit(r.command, style, usesWorktree) || bashRunsGit(r.command, style, switchesBranch)) {
    return { deny: true, reason: reasonBranch };
  }
  const own = s.own.map((o) => ({ key: foldKey(style, o.dir), name: lastElement(style, o.dir), detached: o.detached }));
  const parts = splitParts(r.command, r.cwd, s.taskDir, style);
  const write = firstWrite(parts, style, s.seniors);
  for (const [k, p] of parts.entries()) {
    if (k === write) {
      return { deny: true, reason: reasonSeniorReadOnly };
    }
    const [sub, args] = gitCommand(p.words, style);
    if (commits(sub, args)) {
      for (const o of own) {
        if (o.detached && within(p.at, o.key)) {
          return { deny: true, reason: reasonLeadNoBranch(o.name) };
        }
      }
    }
  }
  return allow;
}
