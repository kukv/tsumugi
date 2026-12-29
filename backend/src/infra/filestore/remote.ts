// リモート接続のオンオフ(remote.json)の保存。
// state.json に項目を足すと、前の版で保存したときに落ちるので、別のファイルに分ける。
import { readFile } from "node:fs/promises";
import type { z } from "zod";
import type * as appsettings from "../../app/settings/remote";
import { errorText } from "../../domain/errors";
import { code, replaceFile } from "./files";
import * as schema from "./schema";
import type { Store } from "./store";

const remoteRow = schema.row({ enabled: schema.flag });
type RemoteRow = z.infer<typeof remoteRow>;

// RemoteRepository は app/settings の RemoteSwitch の実装。
export class RemoteRepository implements appsettings.RemoteSwitch {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private path(): string {
    return this.store.dir.join("remote.json").toString();
  }

  // enabled は保存した値を返す。ファイルが無ければオフ。
  // 読めないときは投げずに、ログに残してオフにする(勝手につながず、設定の画面も開けるように)。次の保存で書き直す。
  enabled(): Promise<boolean> {
    return this.store.locked(async () => {
      try {
        return schema.parse(remoteRow, JSON.parse(await readFile(this.path(), "utf8"))).enabled;
      } catch (e) {
        if (code(e) !== "ENOENT") {
          console.warn("remote.json を読めないので、リモート接続をオフにします", { err: errorText(e) });
        }
        return false;
      }
    });
  }

  // save は一時ファイルに書いてから rename で置き換える。
  save(on: boolean): Promise<void> {
    const row: RemoteRow = { enabled: on };
    return this.store.locked(() => replaceFile(this.store.io, this.path(), JSON.stringify(row), "remote.json"));
  }
}
