// オーケストレーションのサービスが使う境界の型(Go の internal/app/orchestration/service.go の interface に当たる)。
// サービスは写さない。ほかの interface(Spawner・Sessions)は、実装を移す段階で足す。
import type * as agent from "../../domain/agent/agent";
import type * as task from "../../domain/task/task";
import type * as timeline from "../../domain/timeline/timeline";

// Tasks はエージェント(オーケストレーターを含む)からタスクを引く。
export interface Tasks {
  findByAgent(id: agent.ID, signal?: AbortSignal): Promise<task.Task>;
}

// Timeline はエージェントの記録を読む(昇格の引き継ぎの要約に使う)。実装は infra/filestore(session.TimelineRepository と同じもの)。
export interface Timeline {
  // list は記録を古い順に返す。ファイルがなければ空。
  list(id: agent.ID, signal?: AbortSignal): Promise<timeline.Event[]>;
}
