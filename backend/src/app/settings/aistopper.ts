// 設定のサービスが使う境界の型。
import type * as model from "../../domain/model/model";

// AIStopper は、オフにした AI の会話を止める。実装は session.Manager。
export interface AIStopper {
  // stopAI は ai で動いている会話を全部止め、終わるまで待つ。
  stopAI(ai: model.AI): Promise<void>;
}

// AIChecker は、オンにする AI が使えるかを確かめる。実装は session.Checker。
export interface AIChecker {
  // check は使えなければ ConflictError を投げる。使えれば、モデルの一覧も取り直す。
  check(ai: model.AI, signal?: AbortSignal): Promise<void>;
}
