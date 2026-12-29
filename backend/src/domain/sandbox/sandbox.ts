// 役割ごとの、サンドボックスでの Bash の書き込みの範囲。
import * as fspath from "../fspath/fspath";

// worktree の git の置き場(gitDir)と、本体と共通の置き場(commonDir)。
export type GitDirs = { readonly gitDir: fspath.Abs; readonly commonDir: fspath.Abs };

// 役割ごとに開ける所と塞ぐ所。cwd と一時ディレクトリは初めから開いているので含めない。
// denyWrite は allowWrite と cwd より勝つ。
// commonDirs は本体の共通の置き場。その下の commondir は git に別の置き場(hooks や設定)を読ませられるが、ふだんは無い。
// 塞ぐと空の身代わりを置く OS では本体の git が壊れるので、denyWrite に入れず、どう塞ぐかは infra が決める。
export type Scope = {
  readonly allowWrite: readonly fspath.Abs[];
  readonly denyWrite: readonly fspath.Abs[];
  readonly commonDirs?: readonly fspath.Abs[];
};

function unique(paths: readonly fspath.Abs[]): fspath.Abs[] {
  return paths.filter((p, i) => paths.findIndex((q) => q.equals(p)) === i);
}

// 本体の共通の置き場で塞ぐ所。HEAD と index は本体のチェックアウトのもの。
// hooks と config、サブモジュールの置き場(modules)は、サンドボックスの外で走る git に命令を仕込める。
// config.worktree は extensions.worktreeConfig が有効なら読まれる。refs はコミットに要るので塞がない。
export function guarded(commonDir: fspath.Abs): fspath.Abs[] {
  return ["HEAD", "index", "hooks", "config", "config.worktree", "modules"].map((name) => commonDir.join(name));
}

// worktree の git の置き場で塞ぐ所。書き換えると、サンドボックスの外で走る git に
// 別の共通の置き場(hooks)や設定を読ませられる。git は普段ここを書かない。
export function pointers(gitDir: fspath.Abs): fspath.Abs[] {
  return ["commondir", "gitdir", "config.worktree"].map((name) => gitDir.join(name));
}

// worktree の中で塞ぐ所。.git(git の置き場を指すファイル)を書き換えると、アプリが走らせる git status に
// 別の置き場(hooks や設定)を読ませられる。Claude の設定・.mcp.json・コマンド・サブエージェント・スキル・フックの定義を書き換えると、
// あとでそこで始まるセッションのフックや MCP サーバー、スラッシュコマンド、サブエージェント、スキルとして、サンドボックスの外でコードが走る。
// これらは Claude Code の既定(claude-agent-sdk)も塞ぐが、既定が効かない版・OS(Linux では元から無いと効かない)と既定の変化に備え、
// 既定に頼らず塞ぐ。これらを更新する merge/checkout は通らなくなるが、Edit/Write は guard が別に見るので普段の作業は止まらない。
export function project(worktree: fspath.Abs): fspath.Abs[] {
  return [
    worktree.join(".git"),
    worktree.join(".claude", "settings.json"),
    worktree.join(".claude", "settings.local.json"),
    worktree.join(".claude", "commands"),
    worktree.join(".claude", "agents"),
    worktree.join(".claude", "skills"),
    worktree.join(".claude", "hooks"),
    worktree.join(".mcp.json"),
  ];
}

// エージェントは cwd が担当の worktree なので、開ける所は足さない。
export function forAgent(worktree: fspath.Abs, own: GitDirs): Scope {
  return {
    allowWrite: [],
    denyWrite: [...guarded(own.commonDir), ...pointers(own.gitDir), ...project(worktree)],
    commonDirs: [own.commonDir],
  };
}

// コミットと fetch で書く、共通の置き場の下の場所。
// packed-refs.lock と packed-refs.new は、git が packed-refs を書き換えるときに作る。Linux では、まだ無いファイルを開けられず、
// packed-refs そのものも置き換えられないので、書き換えの要るもの(消えたブランチの fetch --prune など)は失敗する。
// 根を開ければ通るが、commondir やほかの worktree の指し先まで書けるようになるので開けない。
function writable(dirs: GitDirs): fspath.Abs[] {
  const shared = ["objects", "refs", "logs", "packed-refs", "packed-refs.lock", "packed-refs.new"];
  return [dirs.gitDir, ...shared.map((name) => dirs.commonDir.join(name))];
}

// リードは cwd が worktree でないので、コミットのために own の git の置き場を開ける。
// 共通の置き場の根は開けないので、modules・ほかの worktree の置き場は書けない。
// HEAD・index・hooks・config は、それに頼らず塞ぐ(Claude Code が共通の置き場の根を自分で開けることがある)。
// refs は開けるので、git update-ref で本体のブランチを動かせる穴は残ると割り切る。
// エージェントの worktree は塞ぐ。エージェントの git の置き場(共通の置き場の worktrees の下)は、根を開けず cwd の外でもあるので
// もともと書けない。塞ぐのに引かずに済むので、エージェントの worktree が消えていてもリードを起動できる。
// 自分の git の置き場は、指し先と設定だけ塞ぐ。自分の worktree は .git と Claude の設定を塞ぐ。
// taskDir はリードの cwd(タスクのフォルダ)。cwd は初めから開いているので、その下の Claude の設定を塞ぐ(既定に頼らない)。
export function forLead(
  own: readonly { readonly worktree: fspath.Abs; readonly dirs: GitDirs }[],
  agents: readonly fspath.Abs[],
  taskDir: fspath.Abs,
): Scope {
  return {
    allowWrite: unique(own.flatMap((o) => writable(o.dirs))),
    denyWrite: unique([
      ...agents,
      ...project(taskDir),
      ...own.flatMap((o) => [...guarded(o.dirs.commonDir), ...pointers(o.dirs.gitDir), ...project(o.worktree)]),
    ]),
    commonDirs: unique(own.map((o) => o.dirs.commonDir)),
  };
}
