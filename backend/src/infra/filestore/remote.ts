// リモート接続のオンオフ(remote.json)の保存。
import { readFile } from "node:fs/promises";
import type { z } from "zod";
import type * as appsettings from "../../app/settings/repository";
import { errorText } from "../../domain/errors";
import { code, replaceFile, wrap } from "./files";
import * as schema from "./schema";
import type { Store } from "./store";

// remote.json の中身。
const remoteRow = schema.row({
  enabled: schema.flag,
});
type RemoteRow = z.infer<typeof remoteRow>;

// RemoteRepository は app/settings の RemoteRepository の実装。
export class RemoteRepository implements appsettings.RemoteRepository {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private path(): string {
    return this.store.dir.join("remote.json").toString();
  }

  // load は最後に保存した値を返す。ファイルがなければ false。
  load(): Promise<boolean> {
    return this.store.locked(async () => {
      let text: string;
      try {
        text = await readFile(this.path(), "utf8");
      } catch (e) {
        if (code(e) === "ENOENT") return false;
        throw wrap("remote.json を読めません", e);
      }
      try {
        return schema.parse(remoteRow, JSON.parse(text)).enabled;
      } catch (e) {
        throw new Error(`remote.json が壊れています: ${errorText(e)}`, { cause: e });
      }
    });
  }

  // save は値を一時ファイルに書いてから rename で置き換える。
  save(on: boolean): Promise<void> {
    const row: RemoteRow = { enabled: on };
    const data = JSON.stringify(row);
    return this.store.locked(() => replaceFile(this.store.io, this.path(), data, "remote.json"));
  }
}
