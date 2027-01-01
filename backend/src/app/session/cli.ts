// CLI(claude と codex)を起動するときの境界の型。
// 実装は infra/agent に置く。app は Agent SDK と app-server の型を知らない。
import type * as activity from "../../domain/activity/activity";
import type * as agent from "../../domain/agent/agent";
import type * as attachment from "../../domain/attachment/attachment";
import type * as command from "../../domain/command/command";
import type * as fspath from "../../domain/fspath/fspath";
import type { GuardScope } from "../../domain/guard/guard";
import type * as model from "../../domain/model/model";
import type * as sandbox from "../../domain/sandbox/sandbox";
import type * as timeline from "../../domain/timeline/timeline";
import type * as usage from "../../domain/usage/usage";

// 道具を呼んだ結果。isError なら、CLI には失敗として返す。
export type ToolResult = {
  readonly text: string;
  readonly isError: boolean;
};

// Ask は、道具が動く前に利用者に許可を求める。input は確認に見せる中身。
// 許可のときだけ true。拒否、取り消し、プロセスの終わりはどれも false。
export type Ask = (input: Readonly<Record<string, string>>, signal?: AbortSignal) => Promise<boolean>;

// CLI に渡す道具(ws_msg など)。入力は文字列だけ(今の ws_* の入力は全部文字列)。
export type ToolSpec = {
  // 道具の名前(ws_msg など)。CLI からは mcp__tsumugi__<name> に見える。
  readonly name: string;
  readonly description: string;
  // 入力の名前ごとの説明と、省いてよいか。
  readonly input: Readonly<Record<string, { readonly description: string; readonly optional: boolean }>>;
  // 呼ばれたときの処理。args には input の名前で文字列が入る(optional のものは無いこともある)。
  // ask は、Claude の許可の設定によらず、必ず利用者に確かめる道具だけが使う。
  handle(args: Readonly<Record<string, string>>, signal?: AbortSignal, ask?: Ask): Promise<ToolResult>;
};

// CLI を起動するときの指定。
export type StartOptions = {
  readonly cwd: fspath.Abs;
  readonly systemPrompt: string;
  // モデルとエフォート。既定のものは付けない。
  readonly choice: model.Choice;
  // undefined なら付けない。
  readonly resume: agent.SessionID | undefined;
  // 再開するとき、この ID の記録までを覚えた状態で始める(時系列の messageID)。空なら最後まで。resume が無ければ使わない。
  readonly resumeAt: string;
  // 設定(フック、スキル、.mcp.json など)を cwd の代わりに読ませる場所。undefined なら cwd。
  readonly configRoot: fspath.Abs | undefined;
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
  // 中のファイルを、確認なしで読ませるディレクトリ(まだ無くてもよい)。
  readonly readable: readonly fspath.Abs[];
  // 読ませず、書かせないフォルダ(まだ無くてもよい)。
  readonly hidden: readonly fspath.Abs[];
  // ガードの範囲。エージェントにもリードにも有る。
  readonly guard: GuardScope | undefined;
  // サンドボックスでの Bash の書き込みと読み取りの範囲。undefined なら縛らない。
  readonly sandbox: sandbox.Scope | undefined;
  // CLI に渡す道具。呼び出し元(このセッションを起動したエージェント)は、各道具が閉包に持つ(app/orchestration の wsTools)。
  readonly tools: readonly ToolSpec[];
};

// Catalog は CLI が知らせる、使えるコマンドとモデルの一覧。
export type Catalog = {
  readonly commands: readonly command.Command[];
  readonly models: readonly model.Model[];
};

// Adapter は CLI ごとの起動方法。実装は infra/agent/claude と infra/agent/codex に置く。
export interface Adapter {
  // prepare は起動の前に呼ぶ。OS ごとの指定を足した指定を返す。起動してはいけないとき(CLI が無い・古い等)は投げる。
  prepare(opts: StartOptions, signal?: AbortSignal): Promise<StartOptions>;
  start(opts: StartOptions, signal?: AbortSignal): Promise<Process>;
  // catalog はエージェントを起動せずに、使えるコマンド(入力欄の「/」の候補)とモデルの一覧を取る。
  // 取れなければ undefined。利用者が直せる理由(CLI が無い、ログインしていない)は ConflictError で投げる。
  catalog(opts: StartOptions, signal?: AbortSignal): Promise<Catalog | undefined>;
  // planUsage はエージェントを起動せずに(会話を始めずに)、プランの使用率を取る。
  // 起動できないときも取れないときも投げずに undefined。呼び出し元の取り消しだけは signal.reason で投げる。
  planUsage(opts: StartOptions, signal?: AbortSignal): Promise<usage.Plan | undefined>;
}

// Process は起動済みの CLI のプロセス。
export interface Process {
  // このプロセスを動かす AI。
  readonly ai: model.AI;
  // events はプロセスが終わると閉じる。読み手は 1 人だけで、1 回だけ読む(同じ流れを返すので、2 人で読むと記録を取り合う)。
  events(): AsyncIterable<timeline.Event>;
  // activities はいま動いているサブエージェントとプロセスを返す。終わったプロセスの値は当てにならない。
  activities(): readonly activity.Activity[];
  // onActivities は activities が変わりうるたびに呼ぶ関数を決める。覚えるのは 1 つだけ。
  onActivities(listener: () => void): void;
  // commands は使えるコマンドの一覧が取れたら返す。取れないままプロセスが終わったら undefined。
  commands(): Promise<command.Command[] | undefined>;
  // models は使えるモデルの一覧が取れたら返す。取れないままプロセスが終わったら undefined。
  models(): Promise<model.Model[] | undefined>;
  // applied は実際に使われるモデルとエフォートを問い合わせる。取れなかったときは undefined。投げない。
  applied(): Promise<model.Applied | undefined>;
  // planUsage はプランの使用率を問い合わせる。上限が使えない契約(API キーなど)か、
  // 取れなかった(CLI が断った・プロセスが終わった)ときは undefined。投げない。
  planUsage(): Promise<usage.Plan | undefined>;
  // contextUsage はこのセッションのコンテキストの使用率を問い合わせる。取れなかったときは undefined。投げない。
  contextUsage(): Promise<usage.Context | undefined>;
  // applySandbox は動いているプロセスのサンドボックスの範囲を scope に替える。次の Bash から効く。
  // サンドボックスを掛けずに起動したプロセスでは何もしない。届かないか、上限の時間のうちに答えが無ければ投げる。
  applySandbox(scope: sandbox.Scope): Promise<void>;
  // applyChoice は動いているプロセスのモデルとエフォートを替える。次の返事から効く。既定のものは変えない(戻す手段が無い)。
  // 断られたか、上限の時間のうちに答えが無ければ ConflictError。
  applyChoice(choice: model.Choice): Promise<void>;
  // sendUser は文と、そのまま見せる画像を送る。読めない画像はログに残して除く。
  // messageID は発言に付ける ID(UUID)。claude は同じ ID の発言を読み飛ばすことがあるので、送り直すときは空にする(毎回新しい ID が付く)。
  // recordID は記録での発言の ID(無ければ空)。届く記録の replyTo には、claude に渡した ID でなくこちらが入る。
  sendUser(text: string, images: readonly attachment.Attachment[], messageID: string, recordID?: string): Promise<void>;
  interrupt(): Promise<void>;
  respondPermission(requestID: string, allow: boolean, input: unknown, denyMessage: string): Promise<void>;
  // stop は中断 → stdin を閉じる → timeoutMs 後に子孫ごと止める、の順で止め、終わるまで待つ。
  stop(timeoutMs: number): Promise<void>;
  // kill は子孫ごとすぐに止める(片づけが上限に当たったときに使う)。同期で、止まるのを待たずに戻る。
  // まだ起動していない・もう終わっているときは何もしない。投げない。
  kill(): void;
}
