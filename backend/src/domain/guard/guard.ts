// PreToolUse フックで、エージェントの道具の呼び出しを拒否するかを判定する。
import {
  allow,
  bashRunsGit,
  commits,
  dirPrefix,
  editTarget,
  pathTerminators,
  reasonBranch,
  reasonPowerShell,
  switchesBranch,
  usesWorktree,
} from "./parts";
import { canon, caseKey, foldCommand, foldKey, type PathStyle, spellings, styleOf } from "./pathstyle";
import { firstWrite, splitParts } from "./readonly";

export { decideLead, type LeadScope } from "./lead";
export { reasonBranch } from "./parts";
export { type AgentGuard, type GuardScope, isLeadGuard, type LeadGuard, type LeadWorktrees } from "./scope";
export { canon, isAbs, isWindows, key, type PathStyle, styleOf, styleUnix, styleWindows } from "./pathstyle";

// CLI から届いた道具の呼び出しの生の値。
// path は Edit / Write / MultiEdit の file_path か、NotebookEdit の notebook_path。
export type Request = {
  readonly tool: string;
  readonly path: string;
  readonly command: string;
  readonly cwd: string;
  // worktree にまだブランチが無いか。
  readonly detached: boolean;
  // シニアの spec がまだ承認されていないか。decideLead は見ない。
  readonly unapproved: boolean;
};

// エージェントが触れてよい範囲。hook が fspath.Abs で検証してから文字列で渡す
// (fspath.Abs は動いている OS で絶対パスかを決めるので、Mac 上で Windows の書き方を確かめられないため)。
// taskDir はタスクのディレクトリ。空なら、タスクのディレクトリの下の絶対パスで、ほかの worktree を指すかは見ない。
// others はタスクのほかの worktree(リードのものも、ほかのシニアのものも)。指すコマンドは読むだけに限る。
export type Scope = {
  readonly worktree: string;
  readonly taskDir: string;
  readonly others: readonly string[];
};

// 判定の結果。deny のときだけ reason に利用者へ見せる理由が入る。
export type Decision = {
  readonly deny: boolean;
  readonly reason: string;
};

const reasonNoBranch =
  "tsumugi: まだブランチがありません。変更の内容に合う名前を付けて ws_branch を呼び、ブランチを切ってからやり直してください。";
const reasonSibling = "tsumugi: 同じタスクのほかの worktree には触れません。";
export const reasonOthersReadOnly = "tsumugi: 同じタスクのほかの worktree は読むだけにしてください。";
export const reasonUnapproved =
  "tsumugi: まだ spec が承認されていません。実装に入る前に spec を ws_spec でリードに送り、承認を待ってください。読む・調べる・ws_branch でブランチを切ることはできます。";

// worktree の外のファイル編集と、ブランチの切り替えと、同じタスクのほかの worktree を指すコマンドを拒否する。
// タスクのディレクトリの下の絶対パスでほかの worktree を指すコマンドは、読むだけでも拒否する。
// 相対パス・cd・git -C などでほかの worktree(s.others)を指すコマンドは、リードと同じ決まりで、読むだけのものに限る(readonly.ts)。
// ブランチがまだ無いあいだ(r.detached)は、worktree の中の編集とコミットも拒否し、ws_branch を使うよう伝える。
// spec がまだ承認されていないあいだ(r.unapproved)も、worktree の中の編集とコミットを拒否する。両方なら先に spec を送らせる。
// PowerShell の道具は、ガードがそのコマンドを見ないので、書き方に関わらず拒否する。
// パスの書き方は styleOf(s.worktree) で決める。
// resolve はシンボリックリンクを解いた実パスを返す(ファイルシステムに触れる処理を呼び出し側に任せ、判定を純粋に保つ)。
// resolve には canon した、.. を字面でたたむ前のパスを渡す(リンクの先で .. をたどるため)。たどりきれないときは "" を返す(拒否する)。
export function decide(r: Request, s: Scope, resolve: (p: string) => string): Decision {
  const style = styleOf(s.worktree);
  switch (r.tool) {
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit":
      return decideEdit(r, s.worktree, style, resolve);
    case "PowerShell":
      return { deny: true, reason: reasonPowerShell };
    case "Bash":
      if (bashRunsGit(r.command, style, usesWorktree)) {
        return { deny: true, reason: reasonBranch };
      }
      if (bashRunsGit(r.command, style, switchesBranch)) {
        if (r.detached) {
          return { deny: true, reason: reasonNoBranch };
        }
        return { deny: true, reason: reasonBranch };
      }
      if (s.taskDir !== "" && bashTouchesSibling(r.command, s, style)) {
        return { deny: true, reason: reasonSibling };
      }
      if (firstWrite(splitParts(r.command, r.cwd, s.taskDir, style), style, s.others) >= 0) {
        return { deny: true, reason: reasonOthersReadOnly };
      }
      if (r.unapproved && bashRunsGit(r.command, style, commits)) {
        return { deny: true, reason: reasonUnapproved };
      }
      if (r.detached && bashRunsGit(r.command, style, commits)) {
        return { deny: true, reason: reasonNoBranch };
      }
  }
  return allow;
}

// s の中で chars のどれかが最初に現れる位置を返す。無ければ -1。
function indexAny(s: string, chars: string): number {
  for (let i = 0; i < s.length; i++) {
    if (chars.includes(s.charAt(i))) {
      return i;
    }
  }
  return -1;
}

// コマンドの中の taskDir/ で始まるパスのどれかが、自分の worktree の外を指すかを見る。
// パスは字面で比べ(シンボリックリンクは解かない)、相対パスは見ない(ベストエフォート)。
// Windows の書き方では、コマンドの写しの区切りと大文字と小文字をそろえ、C:/... と Git Bash の /c/... の両方の書き方で探す。
function bashTouchesSibling(command: string, s: Scope, style: PathStyle): boolean {
  command = foldCommand(style, command);
  const taskKey = dirPrefix(foldKey(style, s.taskDir));
  const wtKey = foldKey(style, s.worktree);
  for (const prefix of spellings(style, taskKey)) {
    for (let rest = command; ;) {
      const i = rest.indexOf(prefix);
      if (i < 0) {
        break;
      }
      rest = rest.slice(i);
      // taskDir 自体に空白などが含まれることがあるので、終わりは taskDir/ の後ろから探す
      let end = rest.length;
      const j = indexAny(rest.slice(prefix.length), pathTerminators);
      if (j >= 0) {
        end = prefix.length + j;
      }
      const p = foldKey(style, rest.slice(0, end));
      rest = rest.slice(prefix.length);
      // タスクのディレクトリそのものと、.. で外へ出たものは見ない
      if (!p.startsWith(taskKey)) {
        continue;
      }
      if (p !== wtKey && !p.startsWith(dirPrefix(wtKey))) {
        return true;
      }
    }
  }
  return false;
}

function decideEdit(r: Request, worktree: string, style: PathStyle, resolve: (p: string) => string): Decision {
  const outside: Decision = {
    deny: true,
    reason: "tsumugi: 担当の worktree（" + worktree + "）の外のファイルは編集できません。",
  };
  const resolved = editTarget(r, style, resolve, outside);
  if (typeof resolved !== "string") {
    return resolved;
  }
  const realRoot = resolve(canon(style, worktree));
  if (realRoot === "") {
    return outside;
  }
  // 大文字と小文字は区別せずに比べる(caseKey。editTarget も同じ形で返す)
  const root = caseKey(style, realRoot);
  if (resolved === root || resolved.startsWith(dirPrefix(root))) {
    if (r.unapproved) {
      return { deny: true, reason: reasonUnapproved };
    }
    if (r.detached) {
      return { deny: true, reason: reasonNoBranch };
    }
    return allow;
  }
  return outside;
}
