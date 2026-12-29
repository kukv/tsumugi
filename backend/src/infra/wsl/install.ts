// Windows 版の配布物に入れた、WSL の中で動かす画面なしの tsumugi。
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { remoteDir } from "../config/config";
import { headlessCommand } from "./wsl";

// 実行ファイルの場所。アプリは bin/bun.exe で動くので、その隣の wsl/ に置く(.github/scripts/pack-windows.ps1)。
function headlessExe(): string {
  return path.join(path.dirname(process.execPath), "..", "wsl", "tsumugi-headless");
}

// headlessInstalled は、実行ファイルがあるか。開発モードと、入れていない配布物には無い。
export function headlessInstalled(): boolean {
  return existsSync(headlessExe());
}

// prepareHeadless は、画面なしの tsumugi をディストリビューションの中で起動するコマンドを返す。
// 無いフォルダはサンドボックスで塞げないので、読ませない場所(この PC の鍵の置き場所)を先に作る。
export async function prepareHeadless(): Promise<string[]> {
  const secret = remoteDir();
  await mkdir(secret, { recursive: true, mode: 0o700 });
  return headlessCommand(headlessExe(), secret);
}
