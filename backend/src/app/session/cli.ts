// CLI(claude)を起動するときの境界の型。
// 実装は infra/agent/claude に置く。app は Agent SDK の型を知らない。
import type * as agent from "../../domain/agent/agent";
import type * as command from "../../domain/command/command";
import type * as fspath from "../../domain/fspath/fspath";
import type { Maybe } from "../../domain/maybe";
import type * as timeline from "../../domain/timeline/timeline";
import type * as usage from "../../domain/usage/usage";

// ガードの範囲。エージェント(シニア)とリードで分ける。区分は isLeadGuard で見分ける。
export type GuardScope = AgentGuard | LeadGuard;

// エージェントが触れてよい範囲。guard.decide の Scope に、文字列にして渡す。
export type AgentGuard = {
  readonly kind: "agent";
  // 担当の worktree。
  readonly worktree: fspath.Abs;
  // タスクのディレクトリ。ゼロ値なら、ほかの worktree を指すかは見ない。
  readonly taskDir: fspath.Abs;
};

// リードが触れてよい範囲。リードの worktree とシニアの worktree はシニアを作るたびに変わるので、
// 道具が呼ばれるたびに current で今のタスクから引く(覚えておかない)。
export type LeadGuard = {
  readonly kind: "lead";
  // タスクのディレクトリ。
  readonly taskDir: fspath.Abs;
  // 今のリードの worktree とシニアの worktree を返す。投げたらガードは拒否する。
  readonly current: (signal?: AbortSignal) => Promise<LeadWorktrees>;
};

// リードから見た今の worktree。own はリードの worktree(どのシニアにも渡していないチェックアウト)、seniors はシニアの worktree。
export type LeadWorktrees = {
  readonly own: readonly fspath.Abs[];
  readonly seniors: readonly fspath.Abs[];
};

// isLeadGuard は範囲がリードのものかを返す。
export function isLeadGuard(g: GuardScope): g is LeadGuard {
  return g.kind === "lead";
}

// 道具を呼んだ結果。isError なら、CLI には失敗として返す。
export type ToolResult = {
  readonly text: string;
  readonly isError: boolean;
};

// CLI に渡す道具(ws_msg など)。入力は文字列だけ(今の ws_* の入力は全部文字列)。
export type ToolSpec = {
  // 道具の名前(ws_msg など)。CLI からは mcp__tsumugi__<name> に見える。
  readonly name: string;
  readonly description: string;
  // 入力の名前ごとの説明と、省いてよいか。
  readonly input: Readonly<Record<string, { readonly description: string; readonly optional: boolean }>>;
  // 呼ばれたときの処理。args には input の名前で文字列が入る(optional のものは無いこともある)。
  handle(args: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<ToolResult>;
};

// CLI を起動するときの指定。
export type StartOptions = {
  readonly cwd: fspath.Abs;
  readonly systemPrompt: string;
  // 空なら付けない。
  readonly model: string;
  // isZero なら付けない。
  readonly resume: agent.SessionID;
  // スキルだけを入れたプラグインのディレクトリ。
  readonly pluginDir: fspath.Abs;
  // "K=V"。このプロセスの環境変数に足す分。
  readonly env: readonly string[];
  // CLI の権限の決め方("default" など)。空なら付けない。
  readonly permissionMode: string;
  // 空なら付けない。
  readonly allowedTools: readonly string[];
  // 空なら付けない。
  readonly disallowedTools: readonly string[];
  // ガードの範囲。エージェントにもリードにも有る。
  readonly guard: Maybe<GuardScope>;
  // CLI に渡す道具。呼び出し元(このセッションを起動したエージェント)は、各道具が閉包に持つ(app/orchestration の wsTools)。
  readonly tools: readonly ToolSpec[];
};

// Adapter は CLI ごとの起動方法。実装は infra/agent/claude に置く。
export interface Adapter {
  // prepare は起動の前に呼ぶ。OS ごとの指定を足した指定を返す。起動してはいけないとき(claude が無い・古い等)は投げる。
  prepare(opts: StartOptions, signal?: AbortSignal): Promise<StartOptions>;
  start(opts: StartOptions, signal?: AbortSignal): Promise<Process>;
  // commands はエージェントを起動せずに、使えるコマンド(入力欄の「/」の候補)の一覧を取る。
  // 取れなければ ok が false。
  commands(opts: StartOptions, signal?: AbortSignal): Promise<Maybe<command.Command[]>>;
  // planUsage はエージェントを起動せずに(会話を始めずに)、プランの使用率を取る。
  // 起動できないときも取れないときも投げずに ok が false。呼び出し元の取り消しだけは signal.reason で投げる。
  planUsage(opts: StartOptions, signal?: AbortSignal): Promise<Maybe<usage.Plan>>;
}

// Process は起動済みの CLI のプロセス。
export interface Process {
  // events はプロセスが終わると閉じる。読み手は 1 人だけで、1 回だけ読む(同じ流れを返すので、2 人で読むと記録を取り合う)。
  events(): AsyncIterable<timeline.Event>;
  // commands は使えるコマンドの一覧が取れたら返す。取れないままプロセスが終わったら ok が false。
  commands(): Promise<Maybe<command.Command[]>>;
  // planUsage はプランの使用率(5 時間と週の枠)を問い合わせる。上限が使えない契約(API キーなど)か、
  // 取れなかった(CLI が断った・プロセスが終わった)ときは ok が false。投げない。
  planUsage(): Promise<Maybe<usage.Plan>>;
  // contextUsage はこのセッションのコンテキストの使用率を問い合わせる。取れなかったときは ok が false。投げない。
  contextUsage(): Promise<Maybe<usage.Context>>;
  sendUser(text: string): Promise<void>;
  interrupt(): Promise<void>;
  respondPermission(requestID: string, allow: boolean, input: unknown, denyMessage: string): Promise<void>;
  // stop は中断 → stdin を閉じる → timeoutMs 後に子孫ごと止める、の順で止め、終わるまで待つ。
  stop(timeoutMs: number): Promise<void>;
  // kill は子孫ごとすぐに止める(片づけが上限に当たったときに使う)。同期で、止まるのを待たずに戻る。
  // まだ起動していない・もう終わっているときは何もしない。投げない。
  kill(): void;
}
