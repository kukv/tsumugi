// 最後に取れたモデルの一覧(models.json)の保存。
import { readFile } from "node:fs/promises";
import type * as appsession from "../../app/session/repository";
import * as model from "../../domain/model/model";
import { message } from "../proc/proc";
import * as decode from "./decode";
import { code, replaceFile, type Store, wrap } from "./store";

// ModelRow は models.json の配列の 1 件。
type ModelRow = {
  id: string;
  name: string;
  efforts: string[];
};

function decodeModelRow(v: unknown): ModelRow {
  const w = "modelRow";
  const o = decode.object(v, w);
  return {
    id: decode.str(o, "id", w),
    name: decode.str(o, "name", w),
    efforts: decode.stringList(o, "efforts", w),
  };
}

// ModelsRepository は app/session の ModelStore の実装。
export class ModelsRepository implements appsession.ModelStore {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private path(): string {
    return this.store.dir.join("models.json").toString();
  }

  // last は最後に保存した一覧を返す。ファイルがなければ空。
  last(_signal?: AbortSignal): Promise<model.Model[]> {
    return this.store.locked(async () => {
      let text: string;
      try {
        text = await readFile(this.path(), "utf8");
      } catch (e) {
        if (code(e) === "ENOENT") return [];
        throw wrap("models.json を読めません", e);
      }
      try {
        return decode
          .array(decode.parseJSON(text), "[]modelRow", decodeModelRow)
          .map(
            (r) => new model.Model({ id: model.newID(r.id), name: r.name, efforts: r.efforts.map(model.parseEffort) }),
          );
      } catch (e) {
        throw new Error(`models.json が壊れています: ${message(e)}`, { cause: e });
      }
    });
  }

  // saveLast は一覧を一時ファイルに書いてから rename で置き換える。
  saveLast(models: readonly model.Model[], _signal?: AbortSignal): Promise<void> {
    const rows: ModelRow[] = models.map((m) => ({ id: m.id.toString(), name: m.name, efforts: [...m.efforts] }));
    const data = JSON.stringify(rows);
    return this.store.locked(() => replaceFile(this.store.io, this.path(), data, "models.json"));
  }
}
