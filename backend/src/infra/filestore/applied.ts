// 実際に使われたモデルとエフォートの記録(applied.json)の保存。
import { readFile } from "node:fs/promises";
import type * as appsession from "../../app/session/repository";
import * as agent from "../../domain/agent/agent";
import * as model from "../../domain/model/model";
import { message } from "../proc/proc";
import * as decode from "./decode";
import { code, replaceFile, type Store, wrap } from "./store";

// AppliedRow は applied.json の配列の 1 件。model と effort は選んだもの(空は既定)、name と appliedEffort は実際のもの。
type AppliedRow = {
  agent: string;
  model: string;
  effort: string;
  name: string;
  appliedEffort: string;
};

function decodeAppliedRow(v: unknown): AppliedRow {
  const w = "appliedRow";
  const o = decode.object(v, w);
  return {
    agent: decode.str(o, "agent", w),
    model: decode.str(o, "model", w),
    effort: decode.str(o, "effort", w),
    name: decode.str(o, "name", w),
    appliedEffort: decode.str(o, "appliedEffort", w),
  };
}

function toRecord(r: AppliedRow): model.AppliedRecord {
  return {
    agent: agent.parseID(r.agent),
    choice: new model.Choice({ model: model.parseID(r.model), effort: model.parseEffort(r.effort) }),
    applied: { name: r.name, effort: model.parseEffort(r.appliedEffort) },
  };
}

function toRow(r: model.AppliedRecord): AppliedRow {
  return {
    agent: r.agent.toString(),
    model: r.choice.model.toString(),
    effort: r.choice.effort,
    name: r.applied.name,
    appliedEffort: r.applied.effort,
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
  list(_signal?: AbortSignal): Promise<readonly model.AppliedRecord[]> {
    return this.store.locked(() => this.read());
  }

  // save は記録を足し、一時ファイルに書いてから rename で置き換える。
  // 前の記録が読めなければ、捨てて書き直す(claude からいつでも取り直せる)。
  save(r: model.AppliedRecord, _signal?: AbortSignal): Promise<void> {
    return this.store.locked(async () => {
      let list: readonly model.AppliedRecord[] = [];
      try {
        list = await this.read();
      } catch (e) {
        console.warn("applied.json を読めないので、書き直します", { err: message(e) });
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
      return decode.array(decode.parseJSON(text), "[]appliedRow", decodeAppliedRow).map(toRecord);
    } catch (e) {
      throw new Error(`applied.json が壊れています: ${message(e)}`, { cause: e });
    }
  }
}
