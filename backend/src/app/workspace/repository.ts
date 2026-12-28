// ワークスペースの保存先の境界の型。
import type * as workspace from "../../domain/workspace/workspace";

// Repository はワークスペースの保存先。実装は infra/filestore に置く。
export interface Repository {
  list(signal?: AbortSignal): Promise<workspace.Workspace[]>;
  // unreadable は保存データが壊れていて、list に入らないものを返す。
  unreadable(signal?: AbortSignal): Promise<workspace.Unreadable[]>;
  // find は name のワークスペースを返す。なければ NotFoundError を投げる。
  find(name: workspace.Name, signal?: AbortSignal): Promise<workspace.Workspace>;
  save(w: workspace.Workspace, signal?: AbortSignal): Promise<void>;
  // update は name のワークスペースを読み、fn を当てて保存し、保存したものを返す。all は今のワークスペース全部。
  // 読んでから書くまで、ほかの更新を挟まない。fn が投げたら何も書かずにそのエラーを投げる。なければ NotFoundError を投げる。
  update(
    name: workspace.Name,
    fn: (cur: workspace.Workspace, all: readonly workspace.Workspace[]) => workspace.Workspace,
    signal?: AbortSignal,
  ): Promise<workspace.Workspace>;
  // delete は name のワークスペースの記録を消す。なければ NotFoundError を投げる。
  delete(name: workspace.Name, signal?: AbortSignal): Promise<void>;
  // imported は初回の取り込みが済んでいるかを返す。
  imported(signal?: AbortSignal): Promise<boolean>;
  markImported(signal?: AbortSignal): Promise<void>;
}
