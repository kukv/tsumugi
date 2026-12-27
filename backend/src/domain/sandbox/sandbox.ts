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

// シニアは cwd が担当の worktree なので、開ける所は足さない。
export function forSenior(own: GitDirs): Scope {
  return { allowWrite: [], denyWrite: guarded(own.commonDir) };
}

// リードは cwd が worktree でないので、コミットのために own の共通の置き場を開ける。
// シニアの worktree とその git の置き場は塞ぐ。
export function forLead(
  own: readonly GitDirs[],
  seniors: readonly { readonly worktree: fspath.Abs; readonly dirs: GitDirs }[],
): Scope {
  const commonDirs = [...own, ...seniors.map((s) => s.dirs)].map((d) => d.commonDir);
  return {
    allowWrite: unique(own.map((d) => d.commonDir)),
    denyWrite: unique([...commonDirs.flatMap(guarded), ...seniors.flatMap((s) => [s.worktree, s.dirs.gitDir])]),
  };
}
