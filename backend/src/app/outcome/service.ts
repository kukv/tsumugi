// 成果のサービスが使う境界の型(Go の internal/app/outcome/service.go の interface に当たる)。サービスは写さない。
import type * as agent from "../../domain/agent/agent";
import type * as branch from "../../domain/branch/branch";
import type * as fspath from "../../domain/fspath/fspath";
import type * as outcome from "../../domain/outcome/outcome";
import type * as task from "../../domain/task/task";

// Tasks はエージェント(オーケストレーターを含む)からタスクを引く。
export interface Tasks {
  findByAgent(id: agent.ID, signal?: AbortSignal): Promise<task.Task>;
}

// Git はエージェントの worktree とブランチを調べ、push する。実装は infra/git に置く。
export interface Git {
  // changes は origin/<base> から b までのコミット済みの差分と、未コミットのファイルを数える。
  changes(worktree: fspath.Abs, b: branch.Name, base: branch.Name, signal?: AbortSignal): Promise<outcome.Changes>;
  // commitSubjects は origin/<base> より進んだコミットの件名を、古い順に返す。
  commitSubjects(worktree: fspath.Abs, b: branch.Name, base: branch.Name, signal?: AbortSignal): Promise<string[]>;
  // push は force せずに b を origin の同じ名前へ送る。
  push(worktree: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void>;
}

// GitHub は PR を調べ、作る。実装は infra/github に置く。
export interface GitHub {
  // remote は本体の origin を読み、GitHub のリポジトリかを決める。
  remote(repoDir: fspath.Abs, signal?: AbortSignal): Promise<outcome.Remote>;
  // pullRequests は head の PR を、閉じたものも含めて返す。
  pullRequests(r: outcome.Remote, head: branch.Name, signal?: AbortSignal): Promise<outcome.PullRequest[]>;
  // createPullRequest は push 済みの head から base への PR を作る。
  createPullRequest(
    r: outcome.Remote,
    head: branch.Name,
    base: branch.Name,
    title: string,
    body: string,
    signal?: AbortSignal,
  ): Promise<void>;
}
