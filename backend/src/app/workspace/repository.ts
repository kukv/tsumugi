// ワークスペースの保存先の境界の型(Go の internal/app/workspace/repository.go に当たる)。
import type * as workspace from "../../domain/workspace/workspace";

// Repository はワークスペースの保存先。実装は infra/filestore に置く。
export interface Repository {
  list(signal?: AbortSignal): Promise<workspace.Workspace[]>;
  // find は name のワークスペースを返す。なければ NotFoundError を投げる。
  find(name: workspace.Name, signal?: AbortSignal): Promise<workspace.Workspace>;
  save(w: workspace.Workspace, signal?: AbortSignal): Promise<void>;
  // delete は name のワークスペースの記録を消す。なければ NotFoundError を投げる。
  delete(name: workspace.Name, signal?: AbortSignal): Promise<void>;
  // imported は初回の取り込みが済んでいるかを返す。
  imported(signal?: AbortSignal): Promise<boolean>;
  markImported(signal?: AbortSignal): Promise<void>;
}
