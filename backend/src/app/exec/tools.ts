// Codex のリードとエージェントに渡す、サンドボックスの外でコマンドを動かす道具 ws_exec。
import * as agent from "../../domain/agent/agent";
import * as exec from "../../domain/exec/exec";
import type { GuardScope } from "../../domain/guard/guard";
import { guarded } from "../orchestration/tools";
import type { ToolSpec } from "../session/cli";

// 1 つのコマンドを動かす上限(分)。長い docker build や mise install を途中で切らない長さにする。
export const limitMinutes = 30;

export type ExecInput = {
  readonly command: exec.Command;
  // undefined は「渡していない」。
  readonly worktree: agent.Name | undefined;
};

// Result は動かした結果。exitCode は、上限まで終わらずに止めたら undefined。output は末尾だけで、isCut は先頭を省いたか。
export type Result = {
  readonly exitCode: number | undefined;
  readonly output: string;
  readonly isCut: boolean;
};

// ExecHandlers は ws_exec のユースケース。caller は道具を呼んだエージェント、scope はそのガードの範囲。
export interface ExecHandlers {
  exec(caller: agent.ID, input: ExecInput, scope: GuardScope, signal?: AbortSignal): Promise<Result>;
}

function resultText(r: Result): string {
  const state =
    r.exitCode === undefined ? `${limitMinutes} 分たっても終わらないので止めました` : `終了コード: ${r.exitCode}`;
  const output = r.output === "" ? "（出力はありません）" : r.output;
  return `${state}\n${r.isCut ? "（出力が長いので、末尾だけを載せます）\n" : ""}${output}`;
}

// execTool は役割 role のセッションに渡す ws_exec を返す。
// Codex は会話の始まりに渡した道具を変えられないので、サンドボックスを使わない(sandboxed が偽の)ときも渡し、呼ばれたら断る。
export function execTool(
  role: agent.Role,
  caller: agent.ID,
  scope: GuardScope,
  sandboxed: boolean,
  h: ExecHandlers,
): ToolSpec {
  return {
    name: "ws_exec",
    description: `docker や kubectl のようにサンドボックスの中で動かないコマンドを、サンドボックスの外で実行し、終わるまで待って終了コードと出力を返す。実行できるのは、利用者が Claude の設定の sandbox.excludedCommands に入れたコマンドだけ。単純なコマンド 1 つだけを渡す。シェルを通さないので、&& や |、リダイレクト、変数、ワイルドカードは使えない。入力は渡せない。${limitMinutes} 分で止まる。結果を受け取る前に作業を終えると、コマンドも止まるので、終わるまで待つ`,
    input: {
      command: { description: "実行するコマンド(例: docker compose ps)", optional: false },
      ...(role === "lead"
        ? {
            worktree: {
              description:
                "実行する場所にする、リードの worktree の名前。省くとタスクのディレクトリ。エージェントの worktree では実行できない",
              optional: true,
            },
          }
        : {}),
    },
    handle: guarded(async (args, signal) => {
      if (!sandboxed) {
        return {
          text: "このワークスペースではサンドボックスを使っていません。シェルで実行してください",
          isError: true,
        };
      }
      // 空は「渡していない」
      const raw = args["worktree"] ?? "";
      const input: ExecInput = {
        command: exec.newCommand(args["command"] ?? ""),
        worktree: raw === "" ? undefined : agent.newName(raw),
      };
      const r = await h.exec(caller, input, scope, signal);
      return { text: resultText(r), isError: r.exitCode !== 0 };
    }),
  };
}
