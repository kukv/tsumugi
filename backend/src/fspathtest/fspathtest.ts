// テストの中のパスを、動いている OS に合わせる補助(Go の internal/fspathtest に当たる)。
// テストは `/a/b` のような Unix の書き方で書き、Windows では `C:\a\b` として扱う。
import * as fspath from "../domain/fspath/fspath";

// Unix ではそのまま、Windows では "C:" + 区切りを \ にしたものを返す。
export function path(unix: string): string {
  if (process.platform === "win32") {
    return "C:" + unix.replaceAll("/", "\\");
  }
  return unix;
}

// fspath.newAbs(path(unix)) を返す。
export function abs(unix: string): fspath.Abs {
  return fspath.newAbs(path(unix));
}
