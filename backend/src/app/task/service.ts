// タスクのサービスが使う境界の型(Go の internal/app/task/service.go の interface に当たる)。サービスは写さない。
import type * as agent from "../../domain/agent/agent";
import type * as fspath from "../../domain/fspath/fspath";
import type * as workspace from "../../domain/workspace/workspace";

// WorkspaceFinder はワークスペースを名前で引く。
export interface WorkspaceFinder {
  find(name: workspace.Name, signal?: AbortSignal): Promise<workspace.Workspace>;
}

// TimelineDeleter はエージェントの記録を消す。
export interface TimelineDeleter {
  delete(id: agent.ID, signal?: AbortSignal): Promise<void>;
}

// OutboxDeleter はエージェントの溜め置きのメッセージを消す。
export interface OutboxDeleter {
  delete(id: agent.ID, signal?: AbortSignal): Promise<void>;
}

// Dirs はディレクトリの操作。app で fs を直接呼ばず、ここを通す。実装は infra/workspacedir に置く。
export interface Dirs {
  exists(dir: fspath.Abs, signal?: AbortSignal): Promise<boolean>;
  removeAll(dir: fspath.Abs, signal?: AbortSignal): Promise<void>;
}
