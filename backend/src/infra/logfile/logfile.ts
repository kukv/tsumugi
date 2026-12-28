// アプリのログを書くファイルを開く。
import { closeSync, fstatSync, mkdirSync, openSync, renameSync, statSync, writeSync } from "node:fs";
import { errorText } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";

const name = "tsumugi.log";
// maxSize に達したログは、次に開くときに 1 つ前の分(tsumugi.log.1)へ移す。
export const maxSize = 5 << 20;

// 開いたログのファイル。書き込みは同期で、書いた分はすぐファイルに入る。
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
  // Windows の Bun はディレクトリも "a" で開けてしまうので、ここで弾く。
  if (fstatSync(fd).isDirectory()) {
    closeSync(fd);
    throw wrap("ログを開けません", new Error(`open ${path}: is a directory`));
  }
  return new File(fd);
}

function wrap(what: string, e: unknown): Error {
  return new Error(`${what}: ${errorText(e)}`, { cause: e });
}
