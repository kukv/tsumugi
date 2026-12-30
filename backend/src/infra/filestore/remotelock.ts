// 鍵の置き場所の錠(app/remote の Lock の実装)。lock.db を排他で開いたままにする。中身は書かない。
// OS の錠なので、アプリが落ちても外れる。
// POSIX の錠は、同じプロセスがファイルを開いて閉じると外れうるので、lock.db はほかの所で開かない。
import { writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import type * as appremote from "../../app/remote/repository";
import type * as fspath from "../../domain/fspath/fspath";
import { code } from "./files";
import { lockFile, secureRemoteDir } from "./remotepeers";

// SQLITE_BUSY。別の接続が持っている。
const busy = 5;

const errcode = (e: unknown) => (e as { errcode?: unknown }).errcode;

// パスを入れず、番号だけを出す。
function failed(e: unknown): Error {
  const n = errcode(e) ?? code(e);
  const what = typeof n === "number" || typeof n === "string" ? String(n) : "不明";
  return new Error(`${lockFile} を使えません: ${what}`, { cause: e });
}

// 取った側は、この実体への参照もアプリが終わるまで持ち続ける(消えると、GC で錠が黙って外れる)。
// 持っている間に lock.db かフォルダを消すと、別の tsumugi も取れてしまう。
export class RemoteDirLock implements appremote.Lock {
  private readonly dir: fspath.Abs;
  // 参照が消えると錠が黙って外れることがあるので、持っている間はここに置く
  private db: DatabaseSync | undefined;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(dir: fspath.Abs) {
    this.dir = dir;
  }

  acquire(): Promise<boolean> {
    return this.locked(async () => {
      if (this.db !== undefined) return true;
      await secureRemoteDir(this.dir);
      try {
        await mkdir(this.dir.toString(), { recursive: true, mode: 0o700 });
        return this.open(this.dir.join(lockFile).toString());
      } catch (e) {
        throw failed(e);
      }
    });
  }

  release(): Promise<void> {
    return this.locked(async () => {
      this.db?.close();
      this.db = undefined;
    });
  }

  private open(file: string): boolean {
    // wx は、今あるファイルを開かない(同じプロセスの別の実体が持っているかもしれない)
    try {
      writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    } catch (e) {
      if (code(e) !== "EEXIST") throw e;
    }
    const db = new DatabaseSync(file);
    try {
      // journal をメモリに置き、横に lock.db-journal を作らせない
      db.exec("PRAGMA journal_mode=MEMORY; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;");
    } catch (e) {
      db.close();
      if (errcode(e) === busy) return false;
      throw e;
    }
    this.db = db;
    return true;
  }

  // 取るのと外すのを、呼んだ順に 1 本で並べる。
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.catch(() => {});
    return result;
  }
}
