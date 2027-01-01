// 利用者の Claude の設定から、Codex の ws_exec が照らす分だけを読む。書かない。
// リポの設定(.claude/settings.json など)はエージェントが書き換えられるので、読まない。管理者の設定も読まない。
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type * as appexec from "../../app/exec/service";
import { ConflictError, errorText } from "../../domain/errors";
import type * as exec from "../../domain/exec/exec";

const empty: exec.Policy = { excluded: [], refused: [] };

export class UserSettings implements appexec.Settings {
  // file は Claude Code と同じく、CLAUDE_CONFIG_DIR があればその下。環境変数はあとから取り込むので、呼ばれるたびに見る。
  get file(): string {
    return path.join(process.env["CLAUDE_CONFIG_DIR"] || path.join(homedir(), ".claude"), "settings.json");
  }

  async read(signal?: AbortSignal): Promise<exec.Policy> {
    try {
      let text: string;
      try {
        text = await readFile(this.file, { encoding: "utf8", signal });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return empty;
        throw e;
      }
      const root = object(JSON.parse(text));
      const permissions = object(root["permissions"]);
      return {
        excluded: strings(object(root["sandbox"])["excludedCommands"]),
        refused: [...strings(permissions["deny"]), ...strings(permissions["ask"])].flatMap(bashRule),
      };
    } catch (cause) {
      if (signal?.aborted) throw signal.reason;
      console.warn("利用者の Claude の設定を読めません", { err: errorText(cause) });
      throw new ConflictError("利用者の Claude の設定を読めないので、実行していません", { cause });
    }
  }
}

// bashRule は許可の規則が Bash のものなら、その中身を返す。中身の無い Bash は、全部に当たる。
function bashRule(rule: string): string[] {
  if (rule === "Bash" || rule === "Bash()") return ["*"];
  const body = /^Bash\(([^]*)\)$/.exec(rule)?.[1];
  return body === undefined ? [] : [body];
}

// 形の違う設定は、拒否の決まりを見落とさないよう、空とみなさずに投げる。
function object(v: unknown): Record<string, unknown> {
  if (v === undefined) return {};
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("設定の形が違います");
  return v as Record<string, unknown>;
}

function strings(v: unknown): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error("設定の形が違います");
  return v.filter((s) => typeof s === "string");
}
