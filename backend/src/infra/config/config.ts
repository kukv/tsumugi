// OS ごとに変わる場所を決める(macOS と Windows)。
// ディレクトリの名前は Go 版の tsumugi ではなく、アプリの識別子の dev.kukv.tsumugi にする(Go 版と場所をぶつけない)。
import { homedir } from "node:os";
import * as fspath from "../../domain/fspath/fspath";

const appID = "dev.kukv.tsumugi";

// 状態とログの置き場所の名前に足す印を渡す環境変数。開発モードの起動(mise run dev)が dev を渡し、ふだん使うアプリのデータと分ける。
const profileEnv = "TSUMUGI_PROFILE";

// 状態とログの置き場所のフォルダ名。印が使えない値なら投げる(黙ってふだんのデータを使わない)。
function dirName(): string {
  const profile = process.env[profileEnv] ?? "";
  if (profile === "") return appID;
  if (!/^[a-z0-9-]+$/.test(profile)) {
    throw new Error(`環境変数 ${profileEnv} には、英小文字と数字とハイフンだけを使えます`);
  }
  return `${appID}.${profile}`;
}

// Windows で動いているか。
export function isWindows(): boolean {
  return process.platform === "win32";
}

// アプリの状態の置き場所を返す。macOS は ~/Library/Application Support/dev.kukv.tsumugi、Windows は %AppData%\dev.kukv.tsumugi。
export function appSupportDir(): fspath.Abs {
  return supportDirOf(dirName());
}

// name のフォルダ名を持つ、状態の置き場所。
function supportDirOf(name: string): fspath.Abs {
  if (process.platform === "win32") {
    return under(userConfigDir(), "アプリの設定の置き場所が分かりません", name);
  }
  return underHome("Library", "Application Support", name);
}

// 鍵の置き場所。dir は自分のもの、others はふだんと開発モードのアプリのうち自分でないもので、どれもエージェントから守る。
// アプリが開くのは dir だけ。unavailable があれば鍵を置かず、その文を出してリモート接続を使わせない。
export type RemoteDir = {
  readonly dir: fspath.Abs;
  readonly others: readonly fspath.Abs[];
  readonly unavailable: string | undefined;
};

// 別の PC とつなぐ鍵と、許した相手の記録を置く場所。エージェントとリードの道具には触らせない。
// macOS は状態の置き場所の直下の remote、Windows は移動プロファイルでほかの PC に写らないよう %LOCALAPPDATA% の側。
// %LOCALAPPDATA% が使えなくても投げない。前に置いた鍵が残りうるので、ホームから組んだ既定の場所を守る。
export function remoteDir(): RemoteDir {
  const name = dirName();
  const otherNames = [appID, `${appID}.dev`].filter((n) => n !== name);
  if (process.platform !== "win32") {
    const at = (n: string) => supportDirOf(n).join("remote");
    return { dir: at(name), others: otherNames.map(at), unavailable: undefined };
  }
  let local: fspath.Abs;
  let unavailable: string | undefined;
  try {
    local = fspath.newAbs(process.env["LOCALAPPDATA"] ?? "");
  } catch {
    local = fspath.newAbs(homedir()).join("AppData", "Local");
    unavailable =
      "この PC の鍵の置き場所が分からないので、リモート接続を使えません。環境変数 LOCALAPPDATA を確かめて、tsumugi を開き直してください";
  }
  const at = (n: string) => local.join(n, "remote");
  return { dir: at(name), others: otherNames.map(at), unavailable };
}

// ログの置き場所を返す。macOS は ~/Library/Logs/dev.kukv.tsumugi、Windows は %LOCALAPPDATA%\dev.kukv.tsumugi\logs。
export function logDir(): fspath.Abs {
  if (process.platform === "win32") {
    const dir = process.env["LOCALAPPDATA"] ?? "";
    if (dir === "") {
      throw new Error("環境変数 LOCALAPPDATA が空なので、ログの置き場所が分かりません");
    }
    return fspath.newAbs(dir).join(dirName(), "logs");
  }
  return underHome("Library", "Logs", dirName());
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
