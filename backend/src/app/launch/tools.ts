// リードとエージェントに渡す、起動の道具 ws_launch・ws_launches・ws_launch_stop。
import * as agent from "../../domain/agent/agent";
import * as launch from "../../domain/launch/launch";
import { guarded, ok } from "../orchestration/tools";
import type { Ask, ToolSpec } from "../session/cli";

export type LaunchInput = {
  readonly command: launch.Command;
  // undefined は「渡していない」。
  readonly worktree: agent.Name | undefined;
};

// Launched は起動したものと、その今の様子。exitCode は動いていれば undefined。
export type Launched = {
  readonly launch: launch.Launch;
  readonly exitCode: number | undefined;
  readonly output: string;
};

// LaunchHandlers は起動の道具のユースケース。caller は道具を呼んだエージェント。
export interface LaunchHandlers {
  launch(caller: agent.ID, input: LaunchInput, ask: Ask, signal?: AbortSignal): Promise<Launched>;
  list(caller: agent.ID, signal?: AbortSignal): Promise<Launched[]>;
  stop(caller: agent.ID, id: string, signal?: AbortSignal): Promise<Launched>;
}

function line(l: Launched): string {
  const state = l.exitCode === undefined ? "動作中" : `終了（コード ${l.exitCode}）`;
  return `${l.launch.id}: ${state}、${l.launch.name}、${l.launch.command.toString()}`;
}

function detail(l: Launched): string {
  return `${line(l)}\n出力の末尾:\n${l.output === "" ? "（まだありません）" : l.output}`;
}

// ask を渡されなければ、確かめられないので許可しない。
const refuse: Ask = async () => false;

// launchTools は役割 role のセッションに渡す起動の道具を返す。リードは worktree の名前を必ず渡す。
export function launchTools(role: agent.Role, caller: agent.ID, h: LaunchHandlers): ToolSpec[] {
  const lead = role === "lead";
  return [
    {
      name: "ws_launch",
      description:
        "利用者が見た目や動作を確かめるためのアプリ(開発サーバー、デスクトップアプリなど)を、worktree でサンドボックスの外に起動する。Bash ではポートの待ち受けやアプリの起動が断られるので、これを使う。初めてのコマンドは利用者に許可を求め、許可されるとそのリポジトリの同じコマンドは次から確認なしで動く。前面で動き続けるコマンドを渡す(終わると、裏に残したプロセスも止まる)。同じ worktree の同じコマンドが動いていれば、止めて起動し直す。起動して数秒の出力を返すので、準備が終わったかは ws_launches で確かめる。テストやビルドだけの作業には使わない",
      input: {
        command: {
          description:
            "起動するコマンド(例: mise run dev)。worktree の直下で、シェルを通さずに動く。cd や && が要るときは sh -c '…' の形にする。同じ目的なら毎回同じ文字で渡す(違うと利用者にまた確認が出る)",
          optional: false,
        },
        worktree: {
          description: lead
            ? "起動する worktree の名前(タスクのディレクトリの下のフォルダ名)。エージェントの worktree でもよい"
            : "省く(担当の worktree で起動する)",
          optional: !lead,
        },
      },
      handle: guarded(async (args, signal, ask = refuse) => {
        // 空は「渡していない」
        const raw = args["worktree"] ?? "";
        const input: LaunchInput = {
          command: launch.newCommand(args["command"] ?? ""),
          worktree: raw === "" ? undefined : agent.newName(raw),
        };
        const l = await h.launch(caller, input, ask, signal);
        return { text: detail(l), isError: l.exitCode !== undefined && l.exitCode !== 0 };
      }),
    },
    {
      name: "ws_launches",
      description: "ws_launch で起動したものの番号、状態、コマンドを一覧する。番号を渡すと、その出力の末尾も返す",
      input: { id: { description: "出力を見る起動の番号", optional: true } },
      handle: guarded(async (args, signal) => {
        const all = await h.list(caller, signal);
        const id = args["id"] ?? "";
        if (id !== "") {
          const l = all.find((x) => x.launch.id === id);
          return l === undefined ? { text: `起動 ${id} はありません`, isError: true } : ok(detail(l));
        }
        return ok(all.length === 0 ? "起動したものはありません" : all.map(line).join("\n"));
      }),
    },
    {
      name: "ws_launch_stop",
      description: "ws_launch で起動したものを、子のプロセスごと止める。タスクを閉じるかアプリを終えると、自動で止まる",
      input: { id: { description: "止める起動の番号", optional: false } },
      handle: guarded(async (args, signal) => ok(line(await h.stop(caller, args["id"] ?? "", signal)))),
    },
  ];
}
