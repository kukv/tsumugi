// タスクの保存先の境界の型。
import type * as agent from "../../domain/agent/agent";
import type * as task from "../../domain/task/task";

// Repository はタスクの保存先。実装は infra/filestore に置く。
export interface Repository {
  list(signal?: AbortSignal): Promise<task.Task[]>;
  // unreadable は保存データが壊れていて、list に入らないものを返す。
  unreadable(signal?: AbortSignal): Promise<task.Unreadable[]>;
  // find は id のタスクを返す。なければ NotFoundError を投げる。
  find(id: task.ID, signal?: AbortSignal): Promise<task.Task>;
  // findByAgent は id のエージェントを持つタスクを返す。なければ NotFoundError を投げる。
  findByAgent(id: agent.ID, signal?: AbortSignal): Promise<task.Task>;
  save(t: task.Task, signal?: AbortSignal): Promise<void>;
  // update は id のタスクを読み、fn を当てて保存する。読んでから書くまでを他の更新と取り合わない。
  // fn は保存先の排他の中で呼ばれるので、fn から保存先や git を呼ばない(同期の関数にする)。fn が投げたら何も書かない。
  update(id: task.ID, fn: (cur: task.Task) => task.Task, signal?: AbortSignal): Promise<task.Task>;
  delete(id: task.ID, signal?: AbortSignal): Promise<void>;
}
