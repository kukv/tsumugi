// 設定のサービスが使う境界の型。

// Importer は既存のワークスペースを取り込む。実装は workspace.Service。
export interface Importer {
  // importOnce は保存した置き場所から取り込む。取り込み済みなら何もしない。
  importOnce(signal?: AbortSignal): Promise<void>;
}
