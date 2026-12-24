// 画面向けの型。Go の internal/desktop/views.go と同じ JSON の名前と形にする。
// 一覧は空でも null にしない。frontend が import type でそのまま読むので、何も import しない。

// AgentView はエージェントかオーケストレーター。Role は "agent" か "orchestrator"。
// Repo はリポジトリの置き場所からの見出し、RepoPath は本体の絶対パス(リポを選ぶ画面と突き合わせる)。
// オーケストレーターの Repo と RepoPath と Branch は空、Worktree はタスクのディレクトリ。
export type AgentView = {
  id: string;
  role: string;
  name: string;
  repo: string;
  repoPath: string;
  branch: string;
  worktree: string;
  status: string;
};

// TaskView はタスク。Name は作ったときのタスク名、Title は画面に出す表示名(付けていなければ Name と同じ)。
// Agents はオーケストレーター(いれば先頭)とエージェント。
export type TaskView = {
  id: string;
  name: string;
  title: string;
  workspace: string;
  solo: boolean;
  agents: AgentView[];
};

// WorkspaceView はワークスペース。Dir は記録にあるディレクトリ(今の置き場所から組み立てない)。
export type WorkspaceView = {
  name: string;
  dir: string;
  repos: string[];
  tasks: TaskView[];
};

// WorkspaceClosedView はワークスペースを閉じた結果。Dir は消さなかったときだけ、そのパス(消したら空)。
export type WorkspaceClosedView = {
  dirKept: boolean;
  dir: string;
};

// ToolView は作業の中の 1 行。Name は CLI の道具の名前、Label は画面に出す名前、Input は JSON の文字列。
// Peer と Text は、オーケストレーターの会話のエージェントとのやり取りの行だけが持つ(相手と本文)。
export type ToolView = {
  id: string;
  name: string;
  label: string;
  input: string;
  output: string;
  isError: boolean;
  done: boolean;
  peer: string;
  text: string;
};

// OptionView は質問の選択肢。
export type OptionView = {
  label: string;
  description: string;
};

// QuestionView は質問の項目の 1 つの質問。Answer は答えたあとの答え(まだなら空)。
export type QuestionView = {
  text: string;
  header: string;
  multiSelect: boolean;
  options: OptionView[];
  answer: string;
};

// ItemView は時系列の 1 項目。Kind ごとに使う項目は timeline.Item と同じ。At は RFC 3339、Input は JSON の文字列。
// From は送り手(空なら利用者)、To は宛先。Outgoing はその会話の持ち主へ送った側の発言(右に出す)か。
// Failure は ws_msg で送ろうとした文が送れなかったときの理由(送れたか、結果がまだなら空)。
export type ItemView = {
  kind: string;
  at: string;
  role: string;
  text: string;
  from: string;
  to: string;
  outgoing: boolean;
  requestId: string;
  toolName: string;
  input: string;
  permission: string;
  tools: ToolView[];
  questions: QuestionView[];
  failure: string;
};

// CommandView は入力欄の「/」の候補になるスラッシュコマンドかスキル。Name は先頭の「/」を含まない。
export type CommandView = {
  name: string;
  description: string;
  argumentHint: string;
};

// AnswerInput は 1 つの質問への答え。Labels は選んだ選択肢、Other は「その他」に書いた文(空なら無し)。
export type AnswerInput = {
  question: string;
  labels: string[];
  other: string;
};

// BlockerView はタスクを閉じるのを妨げる worktree。Agent は worktree の名前(エージェント名か、誰も使っていないチェックアウトの名前)。
export type BlockerView = {
  agent: string;
  worktree: string;
  uncommitted: string[];
  unpushed: number;
};

// ChangesView はエージェントのブランチの変更の量。Files / Added / Deleted はコミット済みの差分、Uncommitted は未コミットのファイルの数。
// CanOpenPullRequest は、PR にできる進んだコミットがあるか(PR がもうあるかは見ない)。
export type ChangesView = {
  files: number;
  added: number;
  deleted: number;
  uncommitted: number;
  canOpenPullRequest: boolean;
};

// PullRequestView はエージェントのブランチの PR。Exists が false なら、ほかの項目は空。
// NotHosted は GitHub のリポジトリではないか(真なら Exists は偽)。
// State は "draft" / "open" / "merged" / "closed"、Review は "none" / "required" / "approved" / "changes_requested"、
// CI は "none" / "pending" / "success" / "failure"。
export type PullRequestView = {
  exists: boolean;
  notHosted: boolean;
  number: number;
  url: string;
  title: string;
  state: string;
  review: string;
  ci: string;
};

// SettingsView は設定。
// RepoRoots と WorkspaceRoot は置き場所(未設定なら空)、Ready は置き場所が決まっていて、ワークスペースとタスクを作れるか。
export type SettingsView = {
  repoRoots: string[];
  workspaceRoot: string;
  ready: boolean;
};

// LocationsInput は置き場所を保存するときの入力。どれも絶対パス。
export type LocationsInput = {
  repoRoots: string[];
  workspaceRoot: string;
};

// LocationView は置き場所の候補のフォルダを調べた結果。Repos はその下のリポジトリの数(選べないものも含む)。
export type LocationView = {
  exists: boolean;
  repos: number;
};

// RepoOptionView はリポジトリを選ぶ画面の 1 行。Path は本体の絶対パス(CreateTaskInput の Repo に渡す)、
// Name はフォルダ名、Label は置き場所からの見出し。Problem は選べない理由の文で、選べるなら空。
export type RepoOptionView = {
  path: string;
  name: string;
  label: string;
  problem: string;
};

// CreateTaskInput はタスクを作るときの入力。Repos が 1 つならソロ、2 つ以上ならオーケストレーターのいるタスク。
// FirstMessage が空なら送らない。
export type CreateTaskInput = {
  workspace: string;
  name: string;
  repos: RepoInput[];
  firstMessage: string;
};

// PromoteTaskInput はソロのタスクを昇格するときの入力。Repos は足すリポで、0 個でもよい(同じリポに 2 体目を頼む形)。
// FirstMessage は昇格したオーケストレーターへの最初の指示で、空なら送らない。
export type PromoteTaskInput = {
  taskId: string;
  repos: RepoInput[];
  firstMessage: string;
};

// PromoteResultView は昇格の結果。Warning は、昇格はできたが引き継ぎを届けられなかったときの文(届いたなら空)。
export type PromoteResultView = {
  task: TaskView;
  warning: string;
};

// RepoInput はタスクを作るときに選んだリポ。Repo は本体の絶対パス、Base が空ならデフォルトブランチ。
export type RepoInput = {
  repo: string;
  base: string;
};
