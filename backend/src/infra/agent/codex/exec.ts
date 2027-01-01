// サンドボックスの外で動かすコマンド(ws_exec)を、ふだんのシェルと同じガードと、利用者の Codex の rules に照らす。
import type * as appexec from "../../../app/exec/service";
import type * as fspath from "../../../domain/fspath/fspath";
import type { GuardScope } from "../../../domain/guard/guard";
import { mergeEnv, withTimeout } from "../../proc/proc";
import { checkTool } from "../guard";
import { rulesDenial, rulesDirs } from "./rules";

const rulesTimeout = 20_000;

// この OS で ws_exec を渡すか。Windows ではサンドボックスを使わないので要らない。
export const hasExec = process.platform !== "win32";

export class ExecChecks implements appexec.Checks {
  readonly #cwd: string;
  readonly #bin: string;

  // cwd は codex を起こす場所(作業フォルダの設定を読ませない)。bin は codex の名前かパス。
  constructor(cwd: fspath.Abs, bin = "codex") {
    this.#cwd = cwd.toString();
    this.#bin = bin;
  }

  async guard(scope: GuardScope, command: string, cwd: fspath.Abs, signal?: AbortSignal): Promise<string | undefined> {
    const v = await checkTool(scope, "Bash", { command }, cwd.toString(), signal);
    return v.deny ? v.reason : undefined;
  }

  rules(command: string, signal?: AbortSignal): Promise<string | undefined> {
    const env = mergeEnv({});
    const o = { bin: this.#bin, dirs: rulesDirs(env), cwd: this.#cwd, env };
    return rulesDenial(o, command, withTimeout(signal, rulesTimeout));
  }
}
