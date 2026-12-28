// 最後に取れたコマンドの一覧(commands.json)の保存。
import { readFile } from "node:fs/promises";
import type { z } from "zod";
import type * as appsession from "../../app/session/repository";
import * as command from "../../domain/command/command";
import { errorText } from "../../domain/errors";
import { code, replaceFile, wrap } from "./files";
import * as schema from "./schema";
import type { Store } from "./store";

// commands.json の配列の 1 件。
const commandRow = schema.row({
  name: schema.text,
  description: schema.optionalText,
  argumentHint: schema.optionalText,
});
type CommandRow = z.infer<typeof commandRow>;

const commandRows = schema.list(commandRow);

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
  last(): Promise<command.Command[]> {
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
        rows = schema.parse(commandRows, JSON.parse(text));
      } catch (e) {
        // NotFoundError と取り違えないよう、素の Error にする
        throw new Error(`commands.json が壊れています: ${errorText(e)}`, { cause: e });
      }
      return rows.map(
        (r) =>
          new command.Command({ name: r.name, description: r.description ?? "", argumentHint: r.argumentHint ?? "" }),
      );
    });
  }

  // saveLast は一覧を一時ファイルに書いてから rename で置き換える。
  saveLast(cmds: readonly command.Command[]): Promise<void> {
    const rows = cmds.map((c): CommandRow => ({
      name: c.name,
      description: c.description || undefined,
      argumentHint: c.argumentHint || undefined,
    }));
    const data = JSON.stringify(rows);
    return this.store.locked(() => replaceFile(this.store.io, this.path(), data, "commands.json"));
  }
}
