// CLI(claude)を起動するときの境界の型(Go の internal/app/session/cli.go に当たる)。
// 実装は infra/agent/claude に置く。app は Agent SDK の型を知らない。
import type * as agent from "../../domain/agent/agent";
import type * as command from "../../domain/command/command";
import type * as fspath from "../../domain/fspath/fspath";
import type { Maybe } from "../../domain/maybe";
import type * as timeline from "../../domain/timeline/timeline";

// オーケストレーターの許可リストに入れる、tsumugi の道具の全部(アプリの中で動く MCP サーバー tsumugi のもの)。
export const wsToolsPattern = "mcp__tsumugi__*";

// エージェントが触れてよい範囲(Go の hook が環境変数 WS_WORKTREE・WS_TASK_DIR から読んでいたもの)。
// guard.decide の Scope に、文字列にして渡す。役割(Go の WS_ROLE)は持たない。
// StartOptions.guard が有るとき(エージェント)だけガードを掛けるため。
export type GuardScope = {
  // 担当の worktree。
  readonly worktree: fspath.Abs;
  // タスクのディレクトリ。ゼロ値なら、ほかの worktree を指すかは見ない(Go の hook で WS_TASK_DIR が無いとき)。
  readonly taskDir: fspath.Abs;
};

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
  // ガードの範囲。エージェントのときだけ有る(オーケストレーターには掛けない)。
  readonly guard: Maybe<GuardScope>;
  // CLI に渡す道具。呼び出し元(このセッションを起動したエージェント)は、各道具が閉包に持つ(app/orchestration の wsTools)。
  readonly tools: readonly ToolSpec[];
};

// Adapter は CLI ごとの起動方法。実装は infra/agent/claude に置く。
export interface Adapter {
  // prepare は起動の前に呼ぶ。OS ごとの指定を足した指定を返す。起動してはいけないとき(claude が無い・古い等)は投げる。
  prepare(opts: StartOptions, signal?: AbortSignal): Promise<StartOptions>;
  start(opts: StartOptions, signal?: AbortSignal): Promise<Process>;
  // commands はエージェントを起動せずに、使えるコマンド(入力欄の「/」の候補)の一覧を取る(Go の probe)。
  // 取れなければ ok が false。
  commands(opts: StartOptions, signal?: AbortSignal): Promise<Maybe<command.Command[]>>;
}

// Process は起動済みの CLI のプロセス。
export interface Process {
  // events はプロセスが終わると閉じる。読み手は 1 人だけで、1 回だけ読む(同じ流れを返すので、2 人で読むと記録を取り合う)。
  events(): AsyncIterable<timeline.Event>;
  // commands は使えるコマンドの一覧が取れたら返す。取れないままプロセスが終わったら ok が false。
  commands(): Promise<Maybe<command.Command[]>>;
  sendUser(text: string): Promise<void>;
  interrupt(): Promise<void>;
  respondPermission(requestID: string, allow: boolean, input: unknown, denyMessage: string): Promise<void>;
  // stop は中断 → stdin を閉じる → timeoutMs 後に子孫ごと止める、の順で止め、終わるまで待つ。
  stop(timeoutMs: number): Promise<void>;
}
