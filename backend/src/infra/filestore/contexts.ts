// エージェントごとの、最後に取れたコンテキストの使用率(contexts/<agent>.json)の保存。
import { mkdir, readFile, rm } from "node:fs/promises";
import type * as appsession from "../../app/session/repository";
import type * as apptask from "../../app/task/service";
import type * as agent from "../../domain/agent/agent";
import type { Maybe } from "../../domain/maybe";
import * as usage from "../../domain/usage/usage";
import { message } from "../proc/proc";
import * as decode from "./decode";
import { code, dirPerm, replaceFile, type Store, wrap } from "./store";

// ContextRow は contexts/<agent>.json の中身。
type ContextRow = {
  percent: number;
  tokens: number;
  maxTokens: number;
};

function decodeContextRow(v: unknown): ContextRow {
  const w = "contextRow";
  const o = decode.object(v, w);
  return {
    percent: decode.float(o, "percent", w),
    tokens: decode.float(o, "tokens", w),
    maxTokens: decode.float(o, "maxTokens", w),
  };
}

// ContextsRepository は app/session の ContextStore の実装。
// 問い合わせのたびに書くので state.json には入れず、エージェントごとのファイルに分ける
// (1 つが壊れても、ほかのエージェントと state.json を巻き込まない)。
export class ContextsRepository implements appsession.ContextStore, apptask.ContextDeleter {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private dir(): string {
    return this.store.dir.join("contexts").toString();
  }

  private path(id: agent.ID): string {
    return this.store.dir.join("contexts", `${id.toString()}.json`).toString();
  }

  // last は id の最後に保存した値を返す。ファイルがなければ ok が false。
  last(id: agent.ID, _signal?: AbortSignal): Promise<Maybe<usage.Context>> {
    return this.store.locked(async (): Promise<Maybe<usage.Context>> => {
      let text: string;
      try {
        text = await readFile(this.path(id), "utf8");
      } catch (e) {
        if (code(e) === "ENOENT") return { ok: false };
        throw wrap("コンテキストの使用率を読めません", e);
      }
      let row: ContextRow;
      try {
        row = decodeContextRow(decode.parseJSON(text));
      } catch (e) {
        // NotFoundError と取り違えないよう、素の Error にする
        throw new Error(`コンテキストの使用率 ${id.toString()} が壊れています: ${message(e)}`, { cause: e });
      }
      return { ok: true, value: new usage.Context(row) };
    });
  }

  // save は値を一時ファイルに書いてから rename で置き換える。
  save(id: agent.ID, c: usage.Context, _signal?: AbortSignal): Promise<void> {
    const row: ContextRow = { percent: c.percent, tokens: c.tokens, maxTokens: c.maxTokens };
    const data = JSON.stringify(row);
    return this.store.locked(async () => {
      try {
        await mkdir(this.dir(), { recursive: true, mode: dirPerm });
      } catch (e) {
        throw wrap("contexts を作れません", e);
      }
      await replaceFile(this.store.io, this.path(id), data, "コンテキストの使用率");
    });
  }

  // delete は id の値を消す。ファイルがなくても投げない。
  delete(id: agent.ID, _signal?: AbortSignal): Promise<void> {
    return this.store.locked(async () => {
      try {
        await rm(this.path(id));
      } catch (e) {
        if (code(e) === "ENOENT") return;
        throw wrap("コンテキストの使用率を消せません", e);
      }
    });
  }
}
