// 気づかせる仕組みが使う境界の型(Go の internal/app/attention/watcher.go の interface に当たる)。
// 見張りは写さない。ほかの interface(Notifier・Badge)は、実装を移す段階で足す。
import type * as agent from "../../domain/agent/agent";
import type * as task from "../../domain/task/task";

// Tasks はエージェントのいるタスクを引く。
export interface Tasks {
  findByAgent(id: agent.ID, signal?: AbortSignal): Promise<task.Task>;
}
