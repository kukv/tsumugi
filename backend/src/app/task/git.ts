// タスクのサービスが使う git と gh の境界。
import type * as branch from "../../domain/branch/branch";
import type * as fspath from "../../domain/fspath/fspath";
import type * as task from "../../domain/task/task";

// Git は git と gh の操作。実装は infra/git に置く。
export interface Git {
  fetch(repoDir: fspath.Abs, signal?: AbortSignal): Promise<void>;
  // defaultBranch はデフォルトブランチを返す。分からなければ NotFoundError を投げる。
  defaultBranch(repoDir: fspath.Abs, signal?: AbortSignal): Promise<branch.Name>;
  remoteBranches(repoDir: fspath.Abs, signal?: AbortSignal): Promise<branch.Name[]>;
  branchExists(repoDir: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<boolean>;
  addDetachedWorktree(repoDir: fspath.Abs, path: fspath.Abs, base: branch.Name, signal?: AbortSignal): Promise<void>;
  switchCreate(worktree: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void>;
  // undoSwitchCreate は worktree で切ったばかりの b を取り消す。HEAD のコミットとファイルは動かさず、b だけを消す。
  // worktree が b にいなければ、何も変えずに投げる。
  undoSwitchCreate(worktree: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void>;
  // detach は worktree を origin/<base> の detached に戻す。誰も使っていないチェックアウトの switchCreate を取り消すときに使う。
  detach(worktree: fspath.Abs, base: branch.Name, signal?: AbortSignal): Promise<void>;
  dirtiness(worktree: fspath.Abs, signal?: AbortSignal): Promise<task.Dirtiness>;
  // branchDirtiness は worktree が無いときの dirtiness。未コミットは無しとし、b のコミットのうち origin に無いものを数える。
  // b が無ければ 0。
  branchDirtiness(repoDir: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<task.Dirtiness>;
  // countStray は worktree の HEAD のコミットのうち、ブランチ b にも origin のどこにも無いものを数える。
  countStray(worktree: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<number>;
  removeWorktree(repoDir: fspath.Abs, path: fspath.Abs, force: boolean, signal?: AbortSignal): Promise<void>;
  // pruneWorktrees はディレクトリが無くなった worktree の登録を消す(git worktree prune)。
  pruneWorktrees(repoDir: fspath.Abs, signal?: AbortSignal): Promise<void>;
  // deleteBranchIfMerged は b が base に取り込み済みのときだけ消し、消したかを返す。worktree を先に消しておく。
  deleteBranchIfMerged(repoDir: fspath.Abs, b: branch.Name, base: branch.Name, signal?: AbortSignal): Promise<boolean>;
  // deleteBranch は取り込み済みかを見ずに b を消す。b が無ければ何もしない。worktree を先に消しておく。
  deleteBranch(repoDir: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void>;
}
