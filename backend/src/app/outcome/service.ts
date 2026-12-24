// 成果のサービスが使う境界の型(Go の internal/app/outcome/service.go の interface に当たる)。サービスは写さない。
import type * as branch from "../../domain/branch/branch";
import type * as fspath from "../../domain/fspath/fspath";
import type * as outcome from "../../domain/outcome/outcome";

// Git はエージェントの worktree とブランチを調べ、push する。実装は infra/git に置く。
export interface Git {
  // changes は origin/<base> から b までのコミット済みの差分と、未コミットのファイルを数える。
  changes(worktree: fspath.Abs, b: branch.Name, base: branch.Name, signal?: AbortSignal): Promise<outcome.Changes>;
  // commitSubjects は origin/<base> より進んだコミットの件名を、古い順に返す。
  commitSubjects(worktree: fspath.Abs, b: branch.Name, base: branch.Name, signal?: AbortSignal): Promise<string[]>;
  // push は force せずに b を origin の同じ名前へ送る。
  push(worktree: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void>;
}
