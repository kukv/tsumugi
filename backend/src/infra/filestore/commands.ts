// 最後に取れたコマンドの一覧(commands.json)の保存(Go の internal/infra/filestore/commands.go に当たる)。
import { readFile } from "node:fs/promises";
import type * as appsession from "../../app/session/repository";
import * as command from "../../domain/command/command";
import { message } from "../proc/proc";
import * as decode from "./decode";
import { code, replaceFile, type Store, wrap } from "./store";

// CommandRow は commands.json の配列の 1 件。
type CommandRow = {
  name: string;
  description: string; // 空なら書かない
  argumentHint: string; // 空なら書かない
};

function decodeCommandRow(v: unknown): CommandRow {
  const w = "commandRow";
  const o = decode.object(v, w);
  return {
    name: decode.str(o, "name", w),
    description: decode.str(o, "description", w),
    argumentHint: decode.str(o, "argumentHint", w),
  };
}

function encodeCommandRow(r: CommandRow): Record<string, unknown> {
  const out: Record<string, unknown> = { name: r.name };
  if (r.description !== "") out["description"] = r.description;
  if (r.argumentHint !== "") out["argumentHint"] = r.argumentHint;
  return out;
}

// CommandsRepository は app/session の CommandStore の実装。
// 件数が多いので state.json には入れず、commands.json に分けて書く。
export class CommandsRepository implements appsession.CommandStore {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private path(): string {
    return this.store.dir.join("commands.json").toString();
  }

  // last は最後に保存した一覧を返す。ファイルがなければ空。
  last(_signal?: AbortSignal): Promise<command.Command[]> {
    return this.store.locked(async () => {
      let text: string;
      try {
        text = await readFile(this.path(), "utf8");
      } catch (e) {
        if (code(e) === "ENOENT") return [];
        throw wrap("commands.json を読めません", e);
      }
      let rows: CommandRow[];
      try {
        rows = decode.array(decode.parseJSON(text), "[]commandRow", decodeCommandRow);
      } catch (e) {
        // NotFoundError と取り違えないよう、素の Error にする(Go の %v)
        throw new Error(`commands.json が壊れています: ${message(e)}`, { cause: e });
      }
      return rows.map(
        (r) => new command.Command({ name: r.name, description: r.description, argumentHint: r.argumentHint }),
      );
    });
  }

  // saveLast は一覧を一時ファイルに書いてから rename で置き換える。
  saveLast(cmds: readonly command.Command[], _signal?: AbortSignal): Promise<void> {
    const rows = cmds.map((c) =>
      encodeCommandRow({ name: c.name, description: c.description, argumentHint: c.argumentHint }),
    );
    const data = JSON.stringify(rows);
    return this.store.locked(() => replaceFile(this.store.io, this.path(), data, "commands.json"));
  }
}
