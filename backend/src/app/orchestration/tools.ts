// エージェントに渡す道具 ws_msg・ws_ls・ws_spawn・ws_branch(Go の internal/mcp/server.go と internal/wsapi/server.go の handle に当たる)。
// Go は別のプロセスの MCP サーバーからソケットでアプリを呼んでいた。TS はアプリの中の関数で、呼び出し元は閉包に持つ。
// 名前・説明・入力の形は Go の server.go のまま、返す文と失敗の扱いは Go の handle のまま。
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import type { ToolResult, ToolSpec } from "../session/cli";
import { isQueued } from "../session/errors";

// Member は ws_ls に載せるエージェント 1 体と、その今の状態(Go の orchestration.Member)。
export type Member = {
  readonly agent: agent.Agent;
  readonly status: agent.Status;
};

// SpawnInput は ws_spawn の入力(Go の orchestration.SpawnInput)。
export type SpawnInput = {
  readonly repo: string;
  // ゼロ値は「渡していない」。
  readonly branch: branch.Name;
  readonly instruction: string;
};

// WsHandlers は ws_* の道具のユースケース(Go の wsapi.Handler)。段階 5 で orchestration のサービスが満たす。
// caller は道具を呼んだエージェント(そのセッションを起動したエージェント)。役割は caller から app が引く。
export interface WsHandlers {
  // message は caller から to にメッセージを届ける。記録して溜めただけなら QueuedError(か、それを cause に持つエラー)を投げる。
  message(caller: agent.ID, to: agent.Name, text: string, signal?: AbortSignal): Promise<void>;
  // list は caller のタスクのエージェント(オーケストレーターは含めない)と、それぞれの今の状態を返す。
  list(caller: agent.ID, signal?: AbortSignal): Promise<Member[]>;
  // spawn はオーケストレーター caller の依頼でエージェントを増やし、作ったエージェントを返す。
  spawn(caller: agent.ID, input: SpawnInput, signal?: AbortSignal): Promise<agent.Agent>;
  // branch は caller の worktree にブランチを切り、切ったブランチの名前を返す。
  branch(caller: agent.ID, name: branch.Name, signal?: AbortSignal): Promise<branch.Name>;
}

// queuedNote は、ws_msg が溜まっただけ(QueuedError)のときに返す文。受け付けたので送り直させない。
const queuedNote = "受け付けました。相手を起動できなかったので溜めてあり、次に起動したときに届きます。送り直さないでください。";

// membersText は ws_ls の結果と昇格の引き継ぎに載せる一覧の文(Go の orchestration.MembersText)。
// 1 体 1 行で、エージェントがいなければそう書く。
export function membersText(ms: readonly Member[]): string {
  if (ms.length === 0) {
    return "エージェントはいません";
  }
  return ms
    .map((m) => {
      const br = m.agent.branch.isZero() ? "ブランチなし" : `ブランチ ${m.agent.branch.toString()}`;
      return `${m.agent.name.toString()}: リポ ${m.agent.repo.toString()}、${br}、状態 ${m.status}`;
    })
    .join("\n");
}

function ok(text: string): ToolResult {
  return { text, isError: false };
}

// failure は理由をオーケストレーターやエージェントに見せる、道具のエラーにする(Go の wsapi の failure)。
function failure(e: unknown): ToolResult {
  return { text: e instanceof Error ? e.message : String(e), isError: true };
}

// guarded は処理が投げたものを道具のエラーにする。
function guarded(
  fn: (args: Readonly<Record<string, string>>, signal?: AbortSignal) => Promise<ToolResult>,
): ToolSpec["handle"] {
  return async (args, signal) => {
    try {
      return await fn(args, signal);
    } catch (e) {
      return failure(e);
    }
  };
}

// wsTools は役割 role のセッションに渡す道具を返す。ws_spawn はオーケストレーター、ws_branch はエージェントだけに出す。
// 道具の処理には、閉包に持った caller(このセッションを起動したエージェント)を渡す。CLI から届く値で呼び出し元を決めない。
export function wsTools(role: agent.Role, caller: agent.ID, h: WsHandlers): ToolSpec[] {
  const tools: ToolSpec[] = [
    {
      name: "ws_msg",
      description:
        "同じタスクの相手にメッセージを送る。宛先は orchestrator かエージェント名。アプリが受け付けた時点で返り、相手が読むのは待たない。返事は相手からのメッセージとして後で届く。",
      input: {
        to: { description: "宛先。orchestrator か、同じタスクのエージェント名", optional: false },
        text: { description: "送る本文", optional: false },
      },
      handle: guarded(async (args, signal) => {
        const raw = args["to"] ?? "";
        const to = agent.newName(raw);
        try {
          await h.message(caller, to, args["text"] ?? "", signal);
        } catch (e) {
          // 業務上の分岐: 宛先の記録と溜め置きには入ったので、受け付けたと答える
          if (isQueued(e)) {
            console.warn("ws_msg の宛先を起動できず、溜めました", {
              caller: caller.toString(),
              to: to.toString(),
              err: e instanceof Error ? e.message : String(e),
            });
            return ok(queuedNote);
          }
          throw e;
        }
        return ok(`${raw} に送りました`);
      }),
    },
    {
      name: "ws_ls",
      description: "同じタスクのエージェント(オーケストレーターは含めない)の名前、リポ、ブランチ、状態を一覧する。",
      input: {},
      handle: guarded(async (_args, signal) => ok(membersText(await h.list(caller, signal)))),
    },
  ];
  if (agent.isOrchestrator(role)) {
    tools.push({
      name: "ws_spawn",
      description:
        "タスクのリポにエージェントを 1 体作り、最初の指示を渡す。worktree とブランチを作ってエージェントを起動し、最初の指示を渡すまで待ってから、新しいエージェントの名前を返す(エージェントの返事は待たない)。呼ぶたびに新しいエージェントを作る(同じリポでも 2 体目になる)ので、作ったエージェントへの続きの指示は ws_msg で送り、ws_spawn で作り直さない。",
      input: {
        repo: { description: "作業するリポ。タスクで選んだリポの名前か、本体の絶対パス", optional: false },
        branch: {
          description:
            "ブランチ名。このタスクで最初に ws_spawn するときは必ず渡す。英小文字と数字とハイフンで、内容が分かる 2〜4 語（例: align-callback-url）。利用者の指示かリポの決まりがあれば従う。タスクの全リポで同じ名前を使うので、2 回目からは省ける",
          optional: true,
        },
        instruction: { description: "エージェントに渡す最初の指示", optional: false },
      },
      handle: guarded(async (args, signal) => {
        // 空は「渡していない」
        const raw = args["branch"] ?? "";
        const br = raw === "" ? branch.zeroName : branch.newName(raw);
        const input: SpawnInput = { repo: args["repo"] ?? "", branch: br, instruction: args["instruction"] ?? "" };
        const a = await h.spawn(caller, input, signal);
        return ok(a.name.toString());
      }),
    });
  }
  if (agent.isAgent(role)) {
    tools.push({
      name: "ws_branch",
      description:
        "担当の worktree にブランチを切り、そこへ移る。コードを変える前に 1 回だけ呼ぶ。調べるだけなら呼ばない。未コミットの変更は残る。ブランチがもうあれば使えない",
      input: {
        name: {
          description:
            "ブランチ名。英小文字と数字とハイフンで、内容が分かる 2〜4 語（例: align-callback-url）。利用者の指示かリポの決まりがあれば従う",
          optional: false,
        },
      },
      handle: guarded(async (args, signal) => {
        const cut = await h.branch(caller, branch.newName(args["name"] ?? ""), signal);
        return ok(`ブランチ ${cut.toString()} を切りました。このブランチで作業してください`);
      }),
    });
  }
  return tools;
}
