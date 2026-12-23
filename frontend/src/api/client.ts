import { Browser } from "@wailsio/runtime";
import { Service } from "../../bindings/github.com/kukv/tsumugi/internal/desktop";
import type * as Gen from "../../bindings/github.com/kukv/tsumugi/internal/desktop";

// 画面が使う型。生成された型の一覧(T[] | null)を T[] にしたもの。null は Api が [] にそろえる
export type AgentView = Gen.AgentView;
export type ToolView = Gen.ToolView;
export type CommandView = Gen.CommandView;
export type OptionView = Gen.OptionView;
export type CreateTaskInput = Gen.CreateTaskInput;
export type PromoteTaskInput = Gen.PromoteTaskInput;
export type SettingsView = Omit<Gen.SettingsView, "repoRoots"> & { repoRoots: string[] };
export type WorkspaceClosedView = Gen.WorkspaceClosedView;
export type ChangesView = Gen.ChangesView;
export type PullRequestView = Gen.PullRequestView;
export type RepoOptionView = Gen.RepoOptionView;
export type LocationView = Gen.LocationView;
export type LocationsInput = Omit<Gen.LocationsInput, "repoRoots"> & { repoRoots: string[] };
export type TaskView = Omit<Gen.TaskView, "agents"> & { agents: AgentView[] };
export type WorkspaceView = Omit<Gen.WorkspaceView, "repos" | "tasks"> & { repos: string[]; tasks: TaskView[] };
export type QuestionView = Omit<Gen.QuestionView, "options"> & { options: OptionView[] };
export type ItemView = Omit<Gen.ItemView, "tools" | "questions"> & { tools: ToolView[]; questions: QuestionView[] };
export type AnswerInput = Omit<Gen.AnswerInput, "labels"> & { labels: string[] };
export type BlockerView = Omit<Gen.BlockerView, "uncommitted"> & { uncommitted: string[] };
// 昇格の結果。warning は、昇格はできたが引き継ぎを届けられなかったときの文(届いたなら空)
export type PromoteResult = Omit<Gen.PromoteResultView, "task"> & { task: TaskView };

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

// Go の MarshalError が返した { code, message, repo?, repoPath?, candidates?, repos?, reasons? } を持つエラー。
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

  constructor(code: string, message: string, { repo = "", repoPath = "", candidates = [], repos = [], reasons = [], cause }: ApiErrorDetails = {}) {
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

// 画面に出すエラーの文。ApiError なら Go の MarshalError が返した文、それ以外は決まった文にする
export function errorMessage(e: unknown): string {
  return e instanceof ApiError ? e.message : internalMessage;
}

export interface Api {
  tree(): Promise<WorkspaceView[]>;
  warnings(): Promise<string[]>;
  // リポジトリの置き場所の下で見つかったリポジトリ。選べないものも problem に理由を入れて返す
  repos(): Promise<RepoOptionView[]>;
  createWorkspace(name: string): Promise<void>;
  createTask(input: CreateTaskInput): Promise<TaskView>;
  // ソロのタスクにオーケストレーターを付ける。エラーは createTask と同じ(need_base・fetch_failed など)
  promoteTask(input: PromoteTaskInput): Promise<PromoteResult>;
  timeline(agentId: string): Promise<ItemView[]>;
  // エージェントで使えるスラッシュコマンドとスキル
  commands(agentId: string): Promise<CommandView[]>;
  send(agentId: string, text: string): Promise<void>;
  interrupt(agentId: string): Promise<void>;
  respondPermission(agentId: string, requestId: string, allow: boolean): Promise<void>;
  answerQuestion(agentId: string, requestId: string, answers: AnswerInput[]): Promise<void>;
  openInTerminal(agentId: string): Promise<void>;
  returnFromTerminal(agentId: string): Promise<void>;
  // エージェントのブランチの、コミット済みの差分の量と未コミットのファイルの数
  changes(agentId: string): Promise<ChangesView>;
  // エージェントのブランチの PR。無ければ exists が false
  pullRequest(agentId: string): Promise<PullRequestView>;
  // push して PR を作る。イベントは来ないので、終わったら changes と pullRequest を取り直す
  createPullRequest(agentId: string): Promise<void>;
  // タスクの表示名を変える。空にすると作ったときのタスク名の表示に戻る
  renameTask(taskId: string, title: string): Promise<void>;
  checkClose(taskId: string): Promise<BlockerView[]>;
  closeTask(taskId: string): Promise<void>;
  // 画面に出している会話を伝える(無ければ "")。見ている会話の返事待ちは通知されない
  setViewing(agentId: string): Promise<void>;
  // removeDir のとき、中がリンクだけのディレクトリを消す。ほかのファイルがあれば残し、dirKept と dir で知らせる
  closeWorkspace(name: string, removeDir: boolean): Promise<WorkspaceClosedView>;
  settings(): Promise<SettingsView>;
  // ターミナルのコマンドだけを保存する。置き場所は saveLocations で保存する
  saveSettings(input: SettingsView): Promise<void>;
  // 置き場所を保存し、まだなら既存のワークスペースを取り込む(取り込みに失敗しても、もう一度呼べる)
  saveLocations(input: LocationsInput): Promise<void>;
  // 置き場所の候補のフォルダがあるかと、その下のリポジトリの数
  checkLocation(path: string): Promise<LocationView>;
  // リポジトリの置き場所の候補(ghq root)。分からなければ ""
  suggestedRepoRoot(): Promise<string>;
  // OS のダイアログでフォルダを選ばせ、絶対パスを返す。取り消したら ""
  pickFolder(): Promise<string>;
  // URL を利用者の既定のブラウザで開く(アプリの画面の中では開かない)
  openUrl(url: string): Promise<void>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

// 拒否の値の cause(MarshalError の JSON を読み込んだもの)だけから作る。
// 拒否の値そのものの message は Go のエラー文(内部のパスを含みうる)なので使わない
function toApiError(e: unknown): ApiError {
  const cause = isRecord(e) ? e.cause : undefined;
  if (!isRecord(cause) || typeof cause.code !== "string" || typeof cause.message !== "string") {
    return new ApiError("internal", internalMessage, { cause: e });
  }
  return new ApiError(cause.code, cause.message, {
    repo: typeof cause.repo === "string" ? cause.repo : "",
    repoPath: typeof cause.repoPath === "string" ? cause.repoPath : "",
    candidates: strings(cause.candidates),
    repos: strings(cause.repos),
    reasons: strings(cause.reasons),
  });
}

// 文字列の列だけを取り出す。列でなければ []
function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
}

async function call<T>(run: () => PromiseLike<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    throw toApiError(e);
  }
}

// 生成された型は一覧を T[] | null にするので、null を [] にそろえる(Go は空でも [] を返す)
async function list<T, U>(run: () => PromiseLike<T[] | null>, each: (v: T) => U): Promise<U[]> {
  return ((await call(run)) ?? []).map(each);
}

const same = <T>(v: T): T => v;

function task(t: Gen.TaskView): TaskView {
  return { ...t, agents: t.agents ?? [] };
}

function workspace(w: Gen.WorkspaceView): WorkspaceView {
  return { ...w, repos: w.repos ?? [], tasks: (w.tasks ?? []).map(task) };
}

function question(q: Gen.QuestionView): QuestionView {
  return { ...q, options: q.options ?? [] };
}

function item(it: Gen.ItemView): ItemView {
  return { ...it, tools: it.tools ?? [], questions: (it.questions ?? []).map(question) };
}

function blocker(b: Gen.BlockerView): BlockerView {
  return { ...b, uncommitted: b.uncommitted ?? [] };
}

export function createApi(): Api {
  return {
    tree: () => list(() => Service.Tree(), workspace),
    warnings: () => list(() => Service.Warnings(), same),
    repos: () => list(() => Service.Repos(), same),
    createWorkspace: (name) => call(() => Service.CreateWorkspace(name)),
    createTask: async (input) => task(await call(() => Service.CreateTask(input))),
    promoteTask: async (input) => {
      const result = await call(() => Service.PromoteTask(input));
      return { ...result, task: task(result.task) };
    },
    timeline: (agentId) => list(() => Service.Timeline(agentId), item),
    commands: (agentId) => list(() => Service.Commands(agentId), same),
    send: (agentId, text) => call(() => Service.Send(agentId, text)),
    interrupt: (agentId) => call(() => Service.Interrupt(agentId)),
    respondPermission: (agentId, requestId, allow) =>
      call(() => Service.RespondPermission(agentId, requestId, allow)),
    answerQuestion: (agentId, requestId, answers) => call(() => Service.AnswerQuestion(agentId, requestId, answers)),
    openInTerminal: (agentId) => call(() => Service.OpenInTerminal(agentId)),
    returnFromTerminal: (agentId) => call(() => Service.ReturnFromTerminal(agentId)),
    changes: (agentId) => call(() => Service.Changes(agentId)),
    pullRequest: (agentId) => call(() => Service.PullRequest(agentId)),
    createPullRequest: (agentId) => call(() => Service.CreatePullRequest(agentId)),
    renameTask: (taskId, title) => call(() => Service.RenameTask(taskId, title)),
    checkClose: (taskId) => list(() => Service.CheckClose(taskId), blocker),
    closeTask: (taskId) => call(() => Service.CloseTask(taskId)),
    setViewing: (agentId) => call(() => Service.SetViewing(agentId)),
    closeWorkspace: (name, removeDir) => call(() => Service.CloseWorkspace(name, removeDir)),
    settings: async () => {
      const s = await call(() => Service.Settings());
      return { ...s, repoRoots: s.repoRoots ?? [] };
    },
    saveSettings: (input) => call(() => Service.SaveSettings(input)),
    saveLocations: (input) => call(() => Service.SaveLocations(input)),
    checkLocation: (path) => call(() => Service.CheckLocation(path)),
    suggestedRepoRoot: () => call(() => Service.SuggestedRepoRoot()),
    pickFolder: () => call(() => Service.PickFolder()),
    openUrl: (url) => call(() => Browser.OpenURL(url)),
  };
}
