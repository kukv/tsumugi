// 役割ごとの、サンドボックスでの Bash の書き込みの範囲。
import * as fspath from "../fspath/fspath";

// worktree の git の置き場(gitDir)と、本体と共通の置き場(commonDir)。
export type GitDirs = { readonly gitDir: fspath.Abs; readonly commonDir: fspath.Abs };

// 役割ごとに開ける所と塞ぐ所。cwd と一時ディレクトリは初めから開いているので含めない。
// denyWrite は allowWrite と cwd より勝つ。
export type Scope = {
  readonly allowWrite: readonly fspath.Abs[];
  readonly denyWrite: readonly fspath.Abs[];
};

function unique(paths: readonly fspath.Abs[]): fspath.Abs[] {
  return paths.filter((p, i) => paths.findIndex((q) => q.equals(p)) === i);
}

// 本体の共通の置き場で塞ぐ所。HEAD と index は本体のチェックアウトのもの。
// hooks と config は、サンドボックスの外で走る git に命令を仕込める。
// refs はコミットに要るので塞がない。
function guarded(commonDir: fspath.Abs): fspath.Abs[] {
  return ["HEAD", "index", "hooks", "config"].map((name) => commonDir.join(name));
}

// worktree の git の置き場で塞ぐ所。書き換えると、サンドボックスの外で走る git に
// 別の共通の置き場(hooks)や設定を読ませられる。git は普段ここを書かない。
function pointers(gitDir: fspath.Abs): fspath.Abs[] {
  return ["commondir", "gitdir", "config.worktree"].map((name) => gitDir.join(name));
}

// シニアは cwd が担当の worktree なので、開ける所は足さない。
export function forSenior(own: GitDirs): Scope {
  return { allowWrite: [], denyWrite: [...guarded(own.commonDir), ...pointers(own.gitDir)] };
}

// コミットと fetch で書く、共通の置き場の下の場所。
// packed-refs.lock と packed-refs.new は、git が packed-refs を書き換えるときに作る。
function writable(dirs: GitDirs): fspath.Abs[] {
  const shared = ["objects", "refs", "logs", "packed-refs", "packed-refs.lock", "packed-refs.new"];
  return [dirs.gitDir, ...shared.map((name) => dirs.commonDir.join(name))];
}

// リードは cwd が worktree でないので、コミットのために own の git の置き場を開ける。
// 共通の置き場の根は開けないので、hooks・config・modules・ほかの worktree の置き場は書けない。
// refs は開けるので、git update-ref で本体のブランチを動かせる穴は残ると割り切る。
// シニアの worktree とその git の置き場は塞ぐ。自分の git の置き場は、指し先と設定だけ塞ぐ。
export function forLead(
  own: readonly GitDirs[],
  seniors: readonly { readonly worktree: fspath.Abs; readonly dirs: GitDirs }[],
): Scope {
  return {
    allowWrite: unique(own.flatMap(writable)),
    denyWrite: unique([
      ...seniors.flatMap((s) => [s.worktree, s.dirs.gitDir]),
      ...own.flatMap((d) => pointers(d.gitDir)),
    ]),
  };
}
