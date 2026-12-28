// 最初のテストの前に、偽のコマンドを 1 度ずつ動かして、答えることを確かめる(Playwright の globalSetup)。
// まっさらな環境では最初の 1 度だけ遅く、アプリが claude --version を待つ 10 秒に間に合わないことがある
import { execFileSync } from "node:child_process";
import path from "node:path";

const bin = path.join(import.meta.dirname, "../dist/bin");
const extension = process.platform === "win32" ? ".exe" : "";

export default function warmUp(): void {
  for (const name of ["claude", "ghq"]) {
    const started = Date.now();
    const options = { encoding: "utf8", timeout: 60_000, windowsHide: true } as const;
    const answer = execFileSync(path.join(bin, name + extension), ["--version"], options).trim();
    if (answer === "") throw new Error(`偽の ${name} が何も答えません`);
    console.log(`偽の ${name} が答えるまで ${((Date.now() - started) / 1000).toFixed(1)} 秒`);
  }
}
