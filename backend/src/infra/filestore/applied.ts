// 実際に使われたモデルとエフォートの記録(applied.json)の保存。
import { readFile } from "node:fs/promises";
import type { z } from "zod";
import type * as appsession from "../../app/session/repository";
import * as agent from "../../domain/agent/agent";
import { errorText } from "../../domain/errors";
import * as model from "../../domain/model/model";
import { code, replaceFile, wrap } from "./files";
import * as schema from "./schema";
import type { Store } from "./store";

// applied.json の配列の 1 件。model と effort は選んだもの(空は既定)、name と appliedEffort は実際のもの。ai は無ければ claude。
const appliedRow = schema.row({
  agent: schema.text,
  model: schema.text,
  effort: schema.text,
  name: schema.text,
  appliedEffort: schema.text,
  ai: schema.optionalText,
});
type AppliedRow = z.infer<typeof appliedRow>;

const appliedRows = schema.list(appliedRow);

function toRecord(r: AppliedRow): model.AppliedRecord {
  return {
    agent: agent.parseID(r.agent),
    choice: new model.Choice({
      ai: model.parseAI(r.ai ?? "claude"),
      model: model.parseID(r.model),
      effort: model.parseEffort(r.effort),
    }),
    applied: { name: r.name, effort: model.parseEffort(r.appliedEffort) },
  };
}

function toRow(r: model.AppliedRecord): AppliedRow {
  return {
    agent: r.agent.toString(),
    model: r.choice.model?.toString() ?? "",
    effort: r.choice.effort,
    name: r.applied.name,
    appliedEffort: r.applied.effort,
    ai: r.choice.ai === "claude" ? undefined : r.choice.ai,
  };
}

// AppliedRepository は app/session の AppliedStore の実装。
export class AppliedRepository implements appsession.AppliedStore {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private path(): string {
    return this.store.dir.join("applied.json").toString();
  }

  // list は記録を新しい順に返す。ファイルがなければ空。
  list(): Promise<readonly model.AppliedRecord[]> {
    return this.store.locked(() => this.read());
  }

  // save は記録を足し、一時ファイルに書いてから rename で置き換える。
  // 前の記録が読めなければ、捨てて書き直す(claude からいつでも取り直せる)。
  save(r: model.AppliedRecord): Promise<void> {
    return this.store.locked(async () => {
      let list: readonly model.AppliedRecord[] = [];
      try {
        list = await this.read();
      } catch (e) {
        console.warn("applied.json を読めないので、書き直します", { err: errorText(e) });
      }
      const data = JSON.stringify(model.remember(list, r).map(toRow));
      await replaceFile(this.store.io, this.path(), data, "applied.json");
    });
  }

  // store.locked の中で呼ぶ。
  private async read(): Promise<readonly model.AppliedRecord[]> {
    let text: string;
    try {
      text = await readFile(this.path(), "utf8");
    } catch (e) {
      if (code(e) === "ENOENT") return [];
      throw wrap("applied.json を読めません", e);
    }
    try {
      return schema.parse(appliedRows, JSON.parse(text)).map(toRecord);
    } catch (e) {
      throw new Error(`applied.json が壊れています: ${errorText(e)}`, { cause: e });
    }
  }
}
