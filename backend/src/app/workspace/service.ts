// ワークスペースのサービスが使う境界の型(Go の internal/app/workspace/service.go の interface に当たる)。サービスは写さない。
import type * as fspath from "../../domain/fspath/fspath";
import type * as repo from "../../domain/repo/repo";

// RepoScanner は置き場所の下のリポジトリを探す。実装は infra/reposcan に置く。
export interface RepoScanner {
  // scan は roots の下のリポジトリを返す。skip の下には入らない。
  scan(roots: readonly fspath.Abs[], skip: fspath.Abs, signal?: AbortSignal): Promise<repo.Candidate[]>;
}
