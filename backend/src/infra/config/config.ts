// OS ごとに変わる場所を決める(macOS と Windows と Linux)。
// ディレクトリの名前は Go 版の tsumugi ではなく、アプリの識別子の dev.kukv.tsumugi-check にする(Go 版と場所をぶつけない)。
import * as fspath from "../../domain/fspath/fspath";

const dirName = "dev.kukv.tsumugi-check";

// Windows で動いているか。
export function isWindows(): boolean {
  return process.platform === "win32";
}

// アプリの状態の置き場所を返す。macOS は ~/Library/Application Support/dev.kukv.tsumugi-check、Windows は %AppData%\dev.kukv.tsumugi-check、
// Linux は ~/.local/share/dev.kukv.tsumugi-check(XDG の環境変数は見ない。場所が起動のしかたで変わらないように)。
export function appSupportDir(): fspath.Abs {
  if (process.platform === "win32") {
    return under(userConfigDir(), "アプリの設定の置き場所が分かりません", dirName);
  }
  if (process.platform === "linux") return underHome(".local", "share", dirName);
  return underHome("Library", "Application Support", dirName);
}

// リモート接続の鍵と、許した相手とつなぐ相手の一覧の置き場所。エージェントに読ませない(infra/agent)。
export function remoteDir(): string {
  return appSupportDir().join("remote").toString();
}

// サンドボックスの中の道具(npm など)に使わせるキャッシュの置き場所を返す。中身は消してよい。
// 空白のあるパスで動かないビルドの道具があるので、macOS でも状態の置き場所の下にしない。Windows ではサンドボックスを掛けないので使わない。
export function toolCacheDir(): fspath.Abs {
  const cache = process.platform === "darwin" ? ["Library", "Caches"] : [".cache"];
  return underHome(...cache, dirName, "agent-tools");
}

// ログの置き場所を返す。macOS は ~/Library/Logs/dev.kukv.tsumugi-check、Windows は %LOCALAPPDATA%\dev.kukv.tsumugi-check\logs、
// Linux は ~/.local/state/dev.kukv.tsumugi-check/logs。
export function logDir(): fspath.Abs {
  if (process.platform === "win32") {
    const dir = process.env["LOCALAPPDATA"] ?? "";
    if (dir === "") {
      throw new Error("環境変数 LOCALAPPDATA が空なので、ログの置き場所が分かりません");
    }
    return fspath.newAbs(dir).join(dirName, "logs");
  }
  if (process.platform === "linux") return underHome(".local", "state", dirName, "logs");
  return underHome("Library", "Logs", dirName);
}

function underHome(...elem: string[]): fspath.Abs {
  return under(userHomeDir(), "ホームディレクトリが分かりません", ...elem);
}

// dir が分からなければ what を前に付けて投げ、分かれば絶対パスにして elem を連ねる。
function under(dir: string | Error, what: string, ...elem: string[]): fspath.Abs {
  if (dir instanceof Error) throw new Error(`${what}: ${dir.message}`, { cause: dir });
  return fspath.newAbs(dir).join(...elem);
}

// ホームディレクトリ。Windows 以外は $HOME を見るだけにする(node の homedir のように passwd を引かない)。
function userHomeDir(): string | Error {
  const home = process.env["HOME"] ?? "";
  return home === "" ? new Error("$HOME is not defined") : home;
}

// Windows の設定の置き場所(%AppData% を見るだけ)。
function userConfigDir(): string | Error {
  const dir = process.env["APPDATA"] ?? "";
  return dir === "" ? new Error("%AppData% is not defined") : dir;
}
