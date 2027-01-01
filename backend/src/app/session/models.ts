// 画面で選ぶモデルの一覧。
import { errorText } from "../../domain/errors";
import * as model from "../../domain/model/model";
import type { Process } from "./cli";
import type { ModelStore } from "./repository";

export class Models {
  private readonly store: ModelStore;

  constructor(store: ModelStore) {
    this.store = store;
  }

  // watch は ai のプロセスが知らせるモデルの一覧を、最後の一覧として保存する。取れないままプロセスが終わったら何もしない。
  async watch(ai: model.AI, p: Process): Promise<void> {
    const got = await p.models();
    if (got !== undefined) await this.store.saveLast(ai, got);
  }

  // list は ai の、画面で選ぶモデルの一覧(先頭は既定)を返す。最後の一覧を読めないときはログに残し、既定だけを返す。
  async list(ai: model.AI, signal?: AbortSignal): Promise<readonly model.Option[]> {
    let last: readonly model.Model[] = [];
    try {
      last = await this.store.last(ai, signal);
    } catch (err) {
      console.warn("最後のモデルの一覧を読めません", { err: errorText(err) });
    }
    return model.options(last);
  }
}
