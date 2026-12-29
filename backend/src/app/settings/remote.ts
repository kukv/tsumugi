// リモート接続のオンオフの保存先の境界の型。

// RemoteSwitch はリモート接続のオンオフの保存先。実装は infra/filestore に置く。
export interface RemoteSwitch {
  // enabled は保存した値を返す。保存が無いか読めなければ false(オフ)。
  enabled(signal?: AbortSignal): Promise<boolean>;
  save(on: boolean, signal?: AbortSignal): Promise<void>;
}
