// 役割ごとの、サンドボックスでの Bash の書き込みと読み取りの範囲。
import * as fspath from "../fspath/fspath";

// worktree の git の置き場(gitDir)と、本体と共通の置き場(commonDir)。
export type GitDirs = { readonly gitDir: fspath.Abs; readonly commonDir: fspath.Abs };

// 役割ごとに開ける所と塞ぐ所。cwd と一時ディレクトリは初めから開いているので含めない。
// denyWrite は allowWrite と cwd より勝つ。denyRead は読ませない所(読み取りは、ほかは縛らない)。
export type Scope = {
  readonly allowWrite: readonly fspath.Abs[];
  readonly denyWrite: readonly fspath.Abs[];
  readonly denyRead: readonly fspath.Abs[];
};

function unique(paths: readonly fspath.Abs[]): fspath.Abs[] {
  return paths.filter((p, i) => paths.findIndex((q) => q.equals(p)) === i);
}

// 本体の共通の置き場で塞ぐ所。HEAD と index は本体のチェックアウトのもの。
// hooks、config、config.worktree、commondir(設定と参照の読み先を変える)、info/attributes は、サンドボックスの外で走る git に命令や変換を仕込める。
// info を丸ごと塞ぐと gc が info/refs を書けず、本体の自動の掃除が止まる。refs はコミットに要るので塞がない。
function guarded(commonDir: fspath.Abs): fspath.Abs[] {
  const names = ["HEAD", "index", "hooks", "config", "config.worktree", "commondir", "info/attributes"];
  return names.map((name) => commonDir.join(...name.split("/")));
}

// worktree の git の置き場で塞ぐ所。書き換えると、サンドボックスの外で走る git に
// 別の共通の置き場(hooks)や設定を読ませられる。git は普段ここを書かない。
function pointers(gitDir: fspath.Abs): fspath.Abs[] {
  return ["commondir", "gitdir", "config.worktree"].map((name) => gitDir.join(name));
}

// worktree の中で塞ぐ所。.git(git の置き場を指すファイル)を書き換えると、アプリが走らせる git status に
// 別の置き場(hooks や設定)を読ませられる。Claude の設定と .mcp.json を書き換えると、あとでそこを読むセッションの
// フックや MCP サーバーとして、サンドボックスの外でコードが走る。
// Claude Code が既定で塞ぐ所もあるが(役割で違う)、既定に頼らず塞ぐ。
function project(worktree: fspath.Abs): fspath.Abs[] {
  const claude = ["settings.json", "settings.local.json", "skills", "commands", "agents", "hooks"];
  return [worktree.join(".git"), ...claude.map((name) => worktree.join(".claude", name)), worktree.join(".mcp.json")];
}

// エージェントは cwd が担当の worktree なので、開ける所は足さない。
// repoDir はリポの本体、copies は全員の設定の写しの置き場所、copyGitDir は自分の写しの git の置き場(写しを作らない AI では undefined)。
// secrets は別の PC とつなぐ鍵の置き場所。役割を問わず、どれも読ませず、書かせない。
export function forAgent(o: {
  readonly worktree: fspath.Abs;
  readonly own: GitDirs;
  readonly repoDir: fspath.Abs;
  readonly copies: fspath.Abs;
  readonly copyGitDir: fspath.Abs | undefined;
  readonly secrets: readonly fspath.Abs[];
}): Scope {
  return {
    allowWrite: [],
    denyWrite: [
      ...guarded(o.own.commonDir),
      ...pointers(o.own.gitDir),
      ...project(o.worktree),
      o.copies,
      ...(o.copyGitDir === undefined ? [] : [o.copyGitDir]),
      o.repoDir.join(".claude"),
      ...o.secrets,
    ],
    denyRead: [...o.secrets],
  };
}

// コミットと fetch で書く、共通の置き場の下の場所。
// packed-refs.lock と packed-refs.new は、git が packed-refs を書き換えるときに作る。
export function writable(dirs: GitDirs): fspath.Abs[] {
  const shared = ["objects", "refs", "logs", "packed-refs", "packed-refs.lock", "packed-refs.new"];
  return [dirs.gitDir, ...shared.map((name) => dirs.commonDir.join(name))];
}

// リードは cwd が worktree でないので、コミットのために own の git の置き場を開ける。
// 共通の置き場の根は開けないので、modules・ほかの worktree の置き場は書けない。
// HEAD・index・hooks・config は、それに頼らず塞ぐ(Claude Code が共通の置き場の根を自分で開けることがある)。
// refs は開けるので、git update-ref で本体のブランチを動かせる穴は残ると割り切る。
// エージェントの worktree は塞ぐ。エージェントの git の置き場(共通の置き場の worktrees の下)は、根を開けず cwd の外でもあるので
// もともと書けない。塞ぐのに引かずに済むので、エージェントの worktree が消えていてもリードを起動できる。
// 自分の git の置き場は、指し先と設定だけ塞ぐ。自分の worktree は .git と Claude の設定を、本体は .claude を塞ぐ。
// タスクのフォルダはリポの中身が無いので .claude を丸ごと(作り替えも防ぐ)と .mcp.json を塞ぐ。
// 全員の設定の写しの置き場所(copies)も塞ぐ。
export function forLead(o: {
  readonly own: readonly { readonly worktree: fspath.Abs; readonly repoDir: fspath.Abs; readonly dirs: GitDirs }[];
  readonly agents: readonly fspath.Abs[];
  readonly taskDir: fspath.Abs;
  readonly copies: fspath.Abs;
  readonly secrets: readonly fspath.Abs[];
}): Scope {
  return {
    allowWrite: unique(o.own.flatMap((c) => writable(c.dirs))),
    denyWrite: unique([
      ...o.agents,
      ...o.own.flatMap((c) => [
        ...guarded(c.dirs.commonDir),
        ...pointers(c.dirs.gitDir),
        ...project(c.worktree),
        c.repoDir.join(".claude"),
      ]),
      o.taskDir.join(".claude"),
      o.taskDir.join(".mcp.json"),
      o.copies,
      ...o.secrets,
    ]),
    denyRead: [...o.secrets],
  };
}
