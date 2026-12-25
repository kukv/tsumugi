// 設定のサービスが使う境界の型。
import type * as fspath from "../../domain/fspath/fspath";

// Dirs は置き場所のディレクトリの操作。実装は infra/workspacedir に置く。
export interface Dirs {
  // ensureDir は dir を無ければ作る。すでにあれば何もしない。
  ensureDir(dir: fspath.Abs, signal?: AbortSignal): Promise<void>;
}
