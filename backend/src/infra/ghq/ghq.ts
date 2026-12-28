// ghq コマンドでリポジトリの置き場所(ghq root)を調べる infra。
import { errorText } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import { trimSpace } from "../../domain/strings";
import * as proc from "../proc/proc";
import { exitStatus } from "../proc/proc";

// run は ghq を実行して標準出力を返す。失敗は「ghq <引数>: <理由>: <標準エラー>」で投げる。
// 取り消されたときは包まずに signal.reason で投げる。
async function run(args: readonly string[], signal?: AbortSignal): Promise<string> {
  let r: proc.RunResult;
  try {
    r = await proc.run("ghq", args, { signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error(`ghq ${args.join(" ")}: ${errorText(e)}: `, { cause: e });
  }
  if (r.code !== 0) throw new Error(`ghq ${args.join(" ")}: ${exitStatus(r.code)}: ${trimSpace(r.stderr)}`);
  return r.stdout;
}

export class Ghq {
  async root(signal?: AbortSignal): Promise<fspath.Abs> {
    const out = await run(["root"], signal);
    return fspath.newAbs(trimSpace(out));
  }
}
