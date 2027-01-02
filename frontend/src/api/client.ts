import type * as rpc from "../../../backend/src/rpc/views";

// 画面が使う型。bun との契約(backend/src/rpc/views.ts)の型を同じ名前で出す
export type AgentStatus = rpc.AgentStatus;
export type AgentView = rpc.AgentView;
export type AttachmentView = rpc.AttachmentView;
export type AttachmentDataView = rpc.AttachmentDataView;
export type AgentRemainsView = rpc.AgentRemainsView;
export type AISettingsView = rpc.AISettingsView;
export type AIUseView = rpc.AIUseView;
export type WorkKind = rpc.WorkKind;
export type ModelView = rpc.ModelView;
export type AI = rpc.AI;
export type ChoiceView = rpc.ChoiceView;
export type SpawnChoiceView = rpc.SpawnChoiceView;
export type ToolView = rpc.ToolView;
export type CommandView = rpc.CommandView;
export type CreateTaskInput = rpc.CreateTaskInput;
export type CurrentWorkView = rpc.CurrentWorkView;
export type GroupView = rpc.GroupView;
export type SettingsView = rpc.SettingsView;
export type RemoteTimelineView = rpc.RemoteTimelineView;
export type RemoteView = rpc.RemoteView;
export type RemoteWorkspaceView = rpc.RemoteWorkspaceView;
export type RemoteTaskView = rpc.RemoteTaskView;
export type RemoteAgentView = rpc.RemoteAgentView;
export type WorkspaceClosedView = rpc.WorkspaceClosedView;
export type PolicyView = rpc.PolicyView;
export type PolicySavedView = rpc.PolicySavedView;
export type ChangesView = rpc.ChangesView;
export type OutcomeView = rpc.OutcomeView;
export type PullRequestView = rpc.PullRequestView;
export type RepoOptionView = rpc.RepoOptionView;
export type LocationView = rpc.LocationView;
export type LocationsInput = rpc.LocationsInput;
export type TaskView = rpc.TaskView;
export type WorkspaceView = rpc.WorkspaceView;
export type QuestionView = rpc.QuestionView;
export type ItemView = rpc.ItemView;
export type AnswerInput = rpc.AnswerInput;
export type BlockerView = rpc.BlockerView;
export type PlanUsageView = rpc.PlanUsageView;
export type AppliedModelView = rpc.AppliedModelView;
export type ActivityView = rpc.ActivityView;
export type ContextUsageView = rpc.ContextUsageView;

const internalMessage = "予期しないエラーが起きました";

// code ごとに添えられる値。need_base は repo・repoPath と candidates、fetch_failed は repos と reasons
type ApiErrorDetails = {
  // need_base: ブランチを選ぶリポの見出し(画面に出す)
  repo?: string;
  // need_base: ブランチを選ぶリポの本体の絶対パス(選んだリポと突き合わせる)
  repoPath?: string;
  // need_base: 元にするブランチの候補
  candidates?: string[];
  // fetch_failed: 取得できなかったリポの本体の絶対パス
  repos?: string[];
  // fetch_failed: repos と同じ順の、取得できなかった理由
  reasons?: string[];
  cause?: unknown;
};

// bun が失敗の中身として返した { code, message, repo?, repoPath?, candidates?, repos?, reasons? } を持つエラー。
// 無い値は "" と [] にそろえる。cause は調べるときのために元の拒否の値を持つ(画面には出さない)
export class ApiError extends Error {
  readonly code: string;
  readonly repo: string;
  readonly repoPath: string;
  readonly candidates: string[];
  readonly repos: string[];
  readonly reasons: string[];
  // lib が ES2020 なので Error の cause が型に無い。自分で持つ
  readonly cause?: unknown;

  constructor(
    code: string,
    message: string,
    { repo = "", repoPath = "", candidates = [], repos = [], reasons = [], cause }: ApiErrorDetails = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.repo = repo;
    this.repoPath = repoPath;
    this.candidates = candidates;
    this.repos = repos;
    this.reasons = reasons;
    this.cause = cause;
  }
}

// 画面に出すエラーの文。ApiError なら bun が返した文、それ以外は決まった文にする
export function errorMessage(e: unknown): string {
  return e instanceof ApiError ? e.message : internalMessage;
}

export interface Api {
  tree(): Promise<WorkspaceView[]>;
  currentWorks(): Promise<CurrentWorkView[]>;
  warnings(): Promise<string[]>;
  // リポジトリの置き場所の下で見つかったリポジトリ。選べないものも problem に理由を入れて返す
  repos(): Promise<RepoOptionView[]>;
  createWorkspace(name: string): Promise<void>;
  createTask(input: CreateTaskInput): Promise<TaskView>;
  timeline(agentId: string): Promise<ItemView[]>;
  // エージェントで使えるスラッシュコマンドとスキル
  commands(agentId: string): Promise<CommandView[]>;
  rewrite(agentId: string, messageId: string, text: string): Promise<void>;
  // ai で選べるモデル。先頭は「既定」(id が "")
  models(ai: AI): Promise<ModelView[]>;
  // choice で動くときに実際に使うモデルとエフォート。エージェントの会話で使った値を優先する。分からなければ ""
  appliedModel(agentId: string, choice: ChoiceView): Promise<AppliedModelView>;
  // エージェント(かリード)だけの AI とモデルとエフォートを変える("" は既定)。次にメッセージを受け取ったときから効く。
  // 始まった会話の AI は変えられない
  setModel(agentId: string, choice: ChoiceView): Promise<void>;
  // これから作るエージェント用の AI とモデルとエフォートを変える。今いるエージェントには効かない
  setSpawnModel(taskId: string, choice: SpawnChoiceView): Promise<void>;
  // 送る前の添付のコピーを置く。data は base64
  addAttachment(agentId: string, name: string, data: string): Promise<AttachmentView>;
  // 送る前に外した添付のコピーを消す
  removeAttachment(agentId: string, attachmentId: string): Promise<void>;
  // 添付の中身。コピーが無くなっていれば not_found
  attachmentData(agentId: string, attachmentId: string): Promise<AttachmentDataView>;
  // attachments は addAttachment が返した ID
  send(agentId: string, text: string, attachments: string[]): Promise<void>;
  interrupt(agentId: string): Promise<void>;
  respondPermission(agentId: string, requestId: string, allow: boolean): Promise<void>;
  answerQuestion(agentId: string, requestId: string, answers: AnswerInput[]): Promise<void>;
  // 次の 3 つは、TaskView の outcomes の 1 行(agentId と worktree の組)を渡す
  // ブランチの、コミット済みの差分の量と未コミットのファイルの数
  changes(agentId: string, worktree: string): Promise<ChangesView>;
  // ブランチの PR。無ければ exists が false
  pullRequest(agentId: string, worktree: string): Promise<PullRequestView>;
  // エージェントかリードに PR を作るよう頼む(PR は頼まれた側が作る)。イベントは来ないので、終わったら changes と pullRequest を取り直す
  requestPullRequest(agentId: string, worktree: string): Promise<void>;
  // タスクの表示名を変える。空にすると作ったときのタスク名の表示に戻る
  renameTask(taskId: string, title: string): Promise<void>;
  moveTask(taskId: string, groupId: string): Promise<void>;
  checkClose(taskId: string): Promise<BlockerView[]>;
  closeTask(taskId: string): Promise<void>;
  // 未コミット・未 push の変更とローカルブランチごとタスクを消す
  discardTask(taskId: string): Promise<void>;
  // エージェントを止め、何も消さずに archivedTasks へ移す
  archiveTask(taskId: string): Promise<void>;
  restoreTask(taskId: string): Promise<void>;
  // エージェントを作業中でも止めて閉じる。worktree も会話も残り、reopenAgent のあとに送ると続きから動く
  closeAgent(agentId: string): Promise<void>;
  reopenAgent(agentId: string): Promise<void>;
  // クローズ済みのエージェントを消す前に、worktree に残る変更を調べる
  checkDeleteAgents(agentIds: string[]): Promise<AgentRemainsView[]>;
  // クローズ済みのエージェントを、worktree も会話も消す。失うものがあって消さなかったものを返す。
  // discard なら、変更とローカルブランチごと全部消す
  deleteAgents(agentIds: string[], discard: boolean): Promise<AgentRemainsView[]>;
  // 画面に出している会話を伝える(無ければ "")。見ている会話の返事待ちは通知されない
  setViewing(agentId: string): Promise<void>;
  // removeDir のとき、中がリンクだけのディレクトリを消す。ほかのファイルがあれば残し、dirKept と dir で知らせる
  closeWorkspace(name: string, removeDir: boolean): Promise<WorkspaceClosedView>;
  // ワークスペースの方針のファイルを、利用者の既定のアプリで開く(無ければ雛形を書いてから開く)
  openPolicy(name: string): Promise<void>;
  // 編集するワークスペースの方針(無ければ雛形。ファイルは作らない)
  policy(name: string): Promise<PolicyView>;
  // base は編集を始めたときの方針。ほかで変更されていれば書かずに、saved: false と今の方針を返す
  savePolicy(name: string, text: string, base: string): Promise<PolicySavedView>;
  // ワークスペースのエージェントに、実装の前の spec の承認を求めるかを切り替える
  setSpecReview(name: string, on: boolean): Promise<void>;
  setSandbox(name: string, on: boolean): Promise<void>;
  // 画面に見せる名前だけを変える。name は作ったときの名前(WorkspaceView の name)で、変わらない
  renameWorkspace(name: string, title: string): Promise<void>;
  createGroup(name: string, title: string): Promise<GroupView>;
  renameGroup(name: string, groupId: string, title: string): Promise<void>;
  removeGroup(name: string, groupId: string): Promise<void>;
  settings(): Promise<SettingsView>;
  // 置き場所を保存し、まだなら既存のワークスペースを取り込む(取り込みに失敗しても、もう一度呼べる)
  saveLocations(input: LocationsInput): Promise<void>;
  // AI の設定を保存する。オフにした AI の動いている会話は止まる
  saveAISettings(input: AISettingsView): Promise<void>;
  // クローズ済みのエージェントをタスクごとに残す数を保存する。はみ出した古いものは裏で消える
  saveKeepClosed(count: number): Promise<void>;
  // 別の PC の tsumugi とつなぐ機能のオンオフを保存する
  setRemote(on: boolean): Promise<void>;
  // いま有効な接続コード、この PC のアドレス、覚えた相手、許可を待つ相手と確認番号
  remoteStatus(): Promise<RemoteView>;
  // 新しい接続コードで待ち受ける。コードは remoteStatus で読む
  issueRemoteCode(): Promise<void>;
  // 相手の PC に接続コードでつなぎ、相手の PC で許可されるまで待つ
  connectRemote(address: string, code: string): Promise<void>;
  // 許可を待つ相手を通して、つなぐ
  approveRemote(id: string): Promise<void>;
  // 許可を待つ相手を断る
  rejectRemote(id: string): Promise<void>;
  // 覚えた相手を取り消す。id は一覧の相手の id
  revokeRemote(id: string): Promise<void>;
  // この PC がコードを入れた相手のアドレスだけを直す。id は RemoteView.peers の id
  changeRemoteAddress(id: string, address: string): Promise<void>;
  // この PC の鍵と覚えた相手を消す。新しい鍵は、次に接続コードを作るか入れるときにできる
  renewRemoteKey(): Promise<void>;
  // つながっている相手のタスクの一覧。peerId は RemoteView.peers の id で、返る id は相手の PC のもの
  remoteTasks(peerId: string): Promise<RemoteWorkspaceView[]>;
  // つながっている相手の会話。agentId は remoteTasks が返した相手の PC のエージェントの ID
  remoteTimeline(peerId: string, agentId: string): Promise<RemoteTimelineView>;
  // つながっている相手のエージェントに 1 通送る。unknown は届いたか分からない。sendId は 1 通ごとの ID
  sendRemote(peerId: string, agentId: string, text: string, sendId: string): Promise<"sent" | "unknown">;
  // 相手からの送信の許可を変える。id は RemoteView.peers の id
  setRemoteSend(id: string, allow: boolean): Promise<void>;
  // 置き場所の候補のフォルダがあるかと、その下のリポジトリの数
  checkLocation(path: string): Promise<LocationView>;
  // リポジトリの置き場所の候補(ghq root)。分からなければ ""
  suggestedRepoRoot(): Promise<string>;
  // OS のダイアログでフォルダを選ばせ、絶対パスを返す。取り消したら ""
  pickFolder(): Promise<string>;
  // URL を利用者の既定のブラウザで開く(アプリの画面の中では開かない)
  openUrl(url: string): Promise<void>;
  // 文字を OS のクリップボードに置く
  copyText(text: string): Promise<void>;
  // OS のダイアログで選ばせたフォルダに SVG を保存し、付けた名前を返す。取り消したら ""
  saveSvg(text: string): Promise<string>;
  // プランの使用率。一度も取れていなければ known が false
  planUsage(): Promise<PlanUsageView[]>;
  // エージェントがいま動かしているサブエージェントとプロセス。止まっていれば空
  activities(agentId: string): Promise<ActivityView[]>;
  // エージェントのコンテキストの使用率。一度も取れていなければ known が false
  contextUsage(agentId: string): Promise<ContextUsageView>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

// 失敗の中身({ code, message, repo?, repoPath?, candidates?, repos?, reasons? })から作る。electrobun.ts が使う。
// 形が違えば予期しないエラーにし、original(元の拒否の値)を cause に持たせる
export function apiErrorFrom(body: unknown, original: unknown): ApiError {
  if (!isRecord(body) || typeof body.code !== "string" || typeof body.message !== "string") {
    return new ApiError("internal", internalMessage, { cause: original });
  }
  return new ApiError(body.code, body.message, {
    repo: typeof body.repo === "string" ? body.repo : "",
    repoPath: typeof body.repoPath === "string" ? body.repoPath : "",
    candidates: strings(body.candidates),
    repos: strings(body.repos),
    reasons: strings(body.reasons),
  });
}

// 文字列の列だけを取り出す。列でなければ []
function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
}
