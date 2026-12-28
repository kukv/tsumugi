// 設定の保存先の境界の型。
import type * as settings from "../../domain/settings/settings";

// Repository は設定の保存先。実装は infra/filestore に置く。
export interface Repository {
  // load は保存した設定を返す。保存がなければ置き場所が未設定の設定。
  load(signal?: AbortSignal): Promise<settings.Settings>;
  save(s: settings.Settings, signal?: AbortSignal): Promise<void>;
}
