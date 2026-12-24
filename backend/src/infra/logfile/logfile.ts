// アプリのログを書くファイルを開く(Go の internal/infra/logfile に当たる)。
import { closeSync, fstatSync, mkdirSync, openSync, renameSync, statSync, writeSync } from "node:fs";
import type * as fspath from "../../domain/fspath/fspath";

const name = "tsumugi.log";
// maxSize に達したログは、次に開くときに 1 つ前の分(tsumugi.log.1)へ移す。
export const maxSize = 5 << 20;

// 開いたログのファイル(Go の *os.File のうち、ログに使う分)。書き込みは同期で、書いた分はすぐファイルに入る。
export class File {
  private readonly fd: number;

  constructor(fd: number) {
    this.fd = fd;
  }

  writeString(s: string): void {
    writeSync(this.fd, s);
  }

  close(): void {
    closeSync(this.fd);
  }
}

// dir の tsumugi.log を、続きに書き足す形で開く。dir が無ければ作る。
export function open(dir: fspath.Abs): File {
  try {
    mkdirSync(dir.toString(), { recursive: true, mode: 0o700 });
  } catch (e) {
    throw wrap("ログのディレクトリを作れません", e);
  }
  const path = dir.join(name).toString();
  let size: number | undefined;
  try {
    size = statSync(path, { throwIfNoEntry: false })?.size;
  } catch (e) {
    throw wrap("ログを調べられません", e);
  }
  if (size !== undefined && size >= maxSize) {
    try {
      renameSync(path, `${path}.1`);
    } catch (e) {
      throw wrap("古いログを移せません", e);
    }
  }
  let fd: number;
  try {
    fd = openSync(path, "a", 0o600);
  } catch (e) {
    throw wrap("ログを開けません", e);
  }
  // Windows の Bun はディレクトリも "a" で開けてしまう(Go の os.OpenFile は失敗する)ので、ここで弾く。
  if (fstatSync(fd).isDirectory()) {
    closeSync(fd);
    throw wrap("ログを開けません", new Error(`open ${path}: is a directory`));
  }
  return new File(fd);
}

function wrap(what: string, e: unknown): Error {
  return new Error(`${what}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
}
