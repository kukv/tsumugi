// 最後に取れたコマンドの一覧(Claude は commands.json、OpenAI は commands.openai.json)の保存。
import { readFile } from "node:fs/promises";
import type { z } from "zod";
import type * as appsession from "../../app/session/repository";
import * as command from "../../domain/command/command";
import { errorText } from "../../domain/errors";
import type * as model from "../../domain/model/model";
import { code, replaceFile, wrap } from "./files";
import * as schema from "./schema";
import type { Store } from "./store";

// ファイルの配列の 1 件。
const commandRow = schema.row({
  name: schema.text,
  description: schema.optionalText,
  argumentHint: schema.optionalText,
});
type CommandRow = z.infer<typeof commandRow>;

const commandRows = schema.list(commandRow);

// 前の版のファイルをそのまま読めるよう、Claude のものには AI の名前を付けない。
function fileName(ai: model.AI): string {
  return ai === "claude" ? "commands.json" : `commands.${ai}.json`;
}

// CommandsRepository は app/session の CommandStore の実装。
// 件数が多いので state.json には入れず、別のファイルに書く。
export class CommandsRepository implements appsession.CommandStore {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private path(name: string): string {
    return this.store.dir.join(name).toString();
  }

  // last は ai の、最後に保存した一覧を返す。ファイルがなければ空。
  last(ai: model.AI): Promise<command.Command[]> {
    const name = fileName(ai);
    return this.store.locked(async () => {
      let text: string;
      try {
        text = await readFile(this.path(name), "utf8");
      } catch (e) {
        if (code(e) === "ENOENT") return [];
        throw wrap(`${name} を読めません`, e);
      }
      let rows: CommandRow[];
      try {
        rows = schema.parse(commandRows, JSON.parse(text));
      } catch (e) {
        // NotFoundError と取り違えないよう、素の Error にする
        throw new Error(`${name} が壊れています: ${errorText(e)}`, { cause: e });
      }
      return rows.map(
        (r) =>
          new command.Command({ name: r.name, description: r.description ?? "", argumentHint: r.argumentHint ?? "" }),
      );
    });
  }

  // saveLast は一覧を一時ファイルに書いてから rename で置き換える。
  saveLast(ai: model.AI, cmds: readonly command.Command[]): Promise<void> {
    const rows = cmds.map((c): CommandRow => ({
      name: c.name,
      description: c.description || undefined,
      argumentHint: c.argumentHint || undefined,
    }));
    const name = fileName(ai);
    const data = JSON.stringify(rows);
    return this.store.locked(() => replaceFile(this.store.io, this.path(name), data, name));
  }
}
