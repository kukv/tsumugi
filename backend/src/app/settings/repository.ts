// 設定の保存先の境界の型(Go の internal/app/settings/repository.go に当たる)。
import type * as settings from "../../domain/settings/settings";

// Repository は設定の保存先。実装は infra/filestore に置く。
export interface Repository {
  // load は保存した設定を返す。保存がなければ未設定(zeroLocations)の設定。
  load(signal?: AbortSignal): Promise<settings.Settings>;
  save(s: settings.Settings, signal?: AbortSignal): Promise<void>;
}
