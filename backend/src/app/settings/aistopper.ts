// 設定のサービスが使う境界の型。
import type * as model from "../../domain/model/model";

// AIStopper は、オフにした AI の会話を止める。実装は session.Manager。
export interface AIStopper {
  // stopAI は ai で動いている会話を全部止め、終わるまで待つ。
  stopAI(ai: model.AI): Promise<void>;
}
