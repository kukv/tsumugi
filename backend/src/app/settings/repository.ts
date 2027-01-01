// 設定の保存先の境界の型。
import type * as model from "../../domain/model/model";
import type * as settings from "../../domain/settings/settings";

// Repository は設定の保存先。実装は infra/filestore に置く。
export interface Repository {
  // load は保存した設定を返す。保存がなければ置き場所が未設定の設定。
  load(signal?: AbortSignal): Promise<settings.Settings>;
  save(s: settings.Settings, signal?: AbortSignal): Promise<void>;
}

// ModelLister は ai の、最後に取れたモデルの一覧を返す(取れていなければ空)。実装は infra/filestore。
export interface ModelLister {
  last(ai: model.AI, signal?: AbortSignal): Promise<readonly model.Model[]>;
}

// RemoteRepository はリモート接続のオンオフの保存先。実装は infra/filestore に置く。
export interface RemoteRepository {
  // load は保存した値を返す。まだ保存していなければ false。壊れているか読めなければ投げる。
  load(signal?: AbortSignal): Promise<boolean>;
  save(on: boolean, signal?: AbortSignal): Promise<void>;
}
