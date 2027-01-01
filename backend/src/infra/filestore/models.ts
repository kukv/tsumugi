// 最後に取れたモデルの一覧(Claude は models.json、OpenAI は models.openai.json)の保存。
import { readFile } from "node:fs/promises";
import type { z } from "zod";
import type * as appsession from "../../app/session/repository";
import { errorText } from "../../domain/errors";
import * as model from "../../domain/model/model";
import { code, replaceFile, wrap } from "./files";
import * as schema from "./schema";
import type { Store } from "./store";

// ファイルの配列の 1 件。
const modelRow = schema.row({
  id: schema.text,
  name: schema.text,
  efforts: schema.list(schema.text),
});
type ModelRow = z.infer<typeof modelRow>;

const modelRows = schema.list(modelRow);

// 前の版のファイルをそのまま読めるよう、Claude のものには AI の名前を付けない。
function fileName(ai: model.AI): string {
  return ai === "claude" ? "models.json" : `models.${ai}.json`;
}

// ModelsRepository は app/session の ModelStore の実装。
export class ModelsRepository implements appsession.ModelStore {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private path(name: string): string {
    return this.store.dir.join(name).toString();
  }

  // last は ai の、最後に保存した一覧を返す。ファイルがなければ空。
  last(ai: model.AI): Promise<model.Model[]> {
    const name = fileName(ai);
    return this.store.locked(async () => {
      let text: string;
      try {
        text = await readFile(this.path(name), "utf8");
      } catch (e) {
        if (code(e) === "ENOENT") return [];
        throw wrap(`${name} を読めません`, e);
      }
      try {
        return schema
          .parse(modelRows, JSON.parse(text))
          .map(
            (r) => new model.Model({ id: model.newID(r.id), name: r.name, efforts: r.efforts.map(model.parseEffort) }),
          );
      } catch (e) {
        throw new Error(`${name} が壊れています: ${errorText(e)}`, { cause: e });
      }
    });
  }

  // saveLast は一覧を一時ファイルに書いてから rename で置き換える。
  saveLast(ai: model.AI, models: readonly model.Model[]): Promise<void> {
    const rows: ModelRow[] = models.map((m) => ({ id: m.id.toString(), name: m.name, efforts: [...m.efforts] }));
    const name = fileName(ai);
    const data = JSON.stringify(rows);
    return this.store.locked(() => replaceFile(this.store.io, this.path(name), data, name));
  }
}
