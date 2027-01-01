// アプリが落ちて残った、守りの口(ソケット)とフックのスクリプト(guard.ts の newOpenGuard が作る)の片付け。
import { lstat, readdir, rm } from "node:fs/promises";
import { connect } from "node:net";
import { errorText } from "../../../domain/errors";
import type * as fspath from "../../../domain/fspath/fspath";

// 口の無いスクリプトは、ほかのアプリが起動の途中で、これから口を開くのかもしれない。これより新しければ残す(ミリ秒)。
const settleMs = 60_000;
// 口につないで答えを待つ上限(ミリ秒)。
const connectMs = 1000;

// sweepLeftovers は dir に残った、持ち主の居ない口とスクリプトを消す。dir が無ければ何もしない。投げない。
// つながる口は別のアプリが使っているので、対のスクリプトごと残す。断られたと言い切れないときも残す。
// Windows の口は名前付きパイプでファイルが無く、使われているスクリプトを見分けられないので、何もしない。
export async function sweepLeftovers(dir: fspath.Abs, now: Date): Promise<void> {
  if (process.platform === "win32") return;
  try {
    const names = new Set(await readdir(dir.toString()));
    for (const name of names) {
      const file = dir.join(name).toString();
      if (/^[\w-]{16}$/.test(name) && (await lstat(file)).isSocket()) {
        // 口を先に消すと、途中で落ちてもスクリプトは次の起動で消える
        if (await isRefused(file)) await remove(file, `${file}.js`);
      } else if (/^[\w-]{16}\.js$/.test(name) && !names.has(name.slice(0, -3))) {
        if (now.getTime() - (await lstat(file)).mtimeMs > settleMs) await remove(file);
      }
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    console.warn("Codex の守りの残りを片づけられません", { dir: dir.toString(), err: errorText(e) });
  }
}

async function remove(...files: string[]): Promise<void> {
  for (const f of files) await rm(f, { force: true });
}

// isRefused は、口の持ち主が居ないか。
function isRefused(address: string): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = connect(address);
    const done = (refused: boolean) => {
      clearTimeout(timer);
      sock.destroy();
      resolve(refused);
    };
    const timer = setTimeout(() => done(false), connectMs);
    sock.once("connect", () => done(false));
    sock.once("error", (e: NodeJS.ErrnoException) => done(e.code === "ECONNREFUSED"));
  });
}
