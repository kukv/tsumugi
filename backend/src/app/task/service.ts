// タスクのサービスが使う境界の型(Go の internal/app/task/service.go の interface に当たる)。サービスは写さない。
import type * as fspath from "../../domain/fspath/fspath";

// Dirs はディレクトリの操作。app で fs を直接呼ばず、ここを通す。実装は infra/workspacedir に置く。
export interface Dirs {
  exists(dir: fspath.Abs, signal?: AbortSignal): Promise<boolean>;
  removeAll(dir: fspath.Abs, signal?: AbortSignal): Promise<void>;
}
