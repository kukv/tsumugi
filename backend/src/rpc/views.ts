// 画面向けの型。JSON の名前と形は前の版から引き継いだもの。
// 一覧は空でも null にしない。frontend が import type でそのまま読むので、何も import しない。

// 区分の型。値は domain の同じ区分と揃える。
// domain に増えた値がここに無ければ、main/views.ts の詰め替えで型検査が見つける。ここにだけ残った値は見つからないので、domain から消したらここも消す
export type AI = "claude" | "openai";
export type WorkKind = "research" | "design" | "implementation" | "review";
export type AgentRole = "agent" | "lead";
export type AgentStatus = "stopped" | "starting" | "idle" | "working" | "waiting";
export type ItemKind =
  | "message"
  | "work"
  | "permission"
  | "question"
  | "error"
  | "compacted"
  | "cleared"
  | "unsupported";
export type Speaker = "user" | "assistant";
export type PermissionStatus = "pending" | "allow" | "deny" | "expired";
export type PullRequestState = "draft" | "open" | "merged" | "closed";
export type PullRequestReview = "none" | "required" | "approved" | "changes_requested";
export type PullRequestCI = "none" | "pending" | "success" | "failure";

// AgentView はエージェントかリード。
// name は宛先と worktree のディレクトリの名前。
// title は画面に出す表示名(付けていなければ name と同じ。domain の Agent.displayName が決める)。
// repo はリポジトリの置き場所からの見出し、repoPath は本体の絶対パス(リポを選ぶ画面と突き合わせる)。
// branch はエージェントのブランチ名で、まだ切っていなければ空。
// started は会話が始まっているか。始まった会話の AI は変えられない。
// closed は作業が終わって閉じたか。閉じたエージェントには、開き直すまで送れない(リードはいつも false)。
// リードの repo と repoPath と branch は空、worktree はタスクのディレクトリ。
// choice はこの会話だけに効く選択。
export type AgentView = {
  id: string;
  role: AgentRole;
  name: string;
  title: string;
  repo: string;
  repoPath: string;
  branch: string;
  worktree: string;
  status: AgentStatus;
  closed: boolean;
  started: boolean;
  choice: ChoiceView;
};

// TaskView はタスク。name は作ったときのタスク名(ブランチ名ではない。ブランチ名は AgentView.branch)。
// title は画面に出す表示名(付けていなければ name と同じ。domain の Task.displayName が決める)。
// groupId は未分類か、所属していたグループが無ければ空。
// spawnChoice はこれから作るエージェントが使う選択。今いるメンバーの選択は AgentView.choice。
// agents はリード(いれば先頭)とエージェント。
// outcomes は成果の欄に出す行を、出す順に並べたもの(ブランチを切った worktree だけ)。
export type TaskView = {
  id: string;
  name: string;
  title: string;
  workspace: string;
  groupId: string;
  spawnChoice: SpawnChoiceView;
  agents: AgentView[];
  outcomes: OutcomeView[];
};

// OutcomeView は成果の欄の 1 行。agentId と worktree(名前)の組で、差分と PR を引く。
// worktree はエージェントの行ではエージェント名。lead はリードの worktree か(1 体のリードが何行も持てる)。
// closed は持ち主のエージェントを閉じたか(リードはいつも false)。
export type OutcomeView = {
  agentId: string;
  worktree: string;
  branch: string;
  lead: boolean;
  closed: boolean;
};

export type GroupView = { id: string; title: string };

// 起動中・作業中・対応待ちのエージェントの要約。detail が空なら補足は無い。
export type CurrentWorkView = { agentId: string; text: string; detail: string };

// WorkspaceView はワークスペース。dir は記録にあるディレクトリ(今の置き場所から組み立てない)。
// specReview は、エージェントに実装の前の spec の承認を求めるか。
// sandbox は、エージェントをサンドボックスの中で動かすか。
// name は作ったときの名前で、ワークスペースを指すのに使う。title は画面に見せる名前(表示名を付けていなければ name と同じ)。
// tasks はアーカイブしていないタスク、archivedTasks はアーカイブしたタスク。
export type WorkspaceView = {
  name: string;
  title: string;
  dir: string;
  repos: string[];
  specReview: boolean;
  sandbox: boolean;
  groups: GroupView[];
  tasks: TaskView[];
  archivedTasks: TaskView[];
};

// WorkspaceClosedView はワークスペースを閉じた結果。dir は消さなかったときだけ、そのパス(消したら空)。
export type WorkspaceClosedView = {
  dirKept: boolean;
  dir: string;
};

// PolicyView は編集するワークスペースの方針。text はファイル全体で、改行は \n にそろえる。
// ファイルが無ければ、exists は false、text は今効いている雛形。
export type PolicyView = {
  text: string;
  exists: boolean;
};

// PolicySavedView は方針を保存した結果。編集のあいだにほかで変更されていれば、書かずに saved を false にする。
// current は今の方針(保存したときは、保存した内容)。
export type PolicySavedView = {
  saved: boolean;
  current: PolicyView;
};

// ToolView は作業の中の 1 行。name は CLI の道具の名前、label は画面に出す名前、input は JSON の文字列。
// peer と text は、リードの会話のエージェントとのやり取りの行だけが持つ(相手と本文)。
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

// QuestionView は質問の項目の 1 つの質問。answer は答えたあとの答え(まだなら空)。
export type QuestionView = {
  text: string;
  header: string;
  multiSelect: boolean;
  options: OptionView[];
  answer: string;
};

// ItemView は時系列の 1 項目。kind ごとに使う項目は timeline.Item と同じ。at は RFC 3339、input は JSON の文字列。
// from は送り手(空なら利用者)、to は宛先。outgoing はその会話の持ち主へ送った側の発言(右に出す)か。
// attachments は利用者がこの文に付けたファイル。
// failure は ws_msg で送ろうとした文が送れなかったときの理由(送れたか、結果がまだなら空)。
// kind が "unsupported" の項目は、つないだ相手の会話にだけあり、この版の知らない種類(at だけを使う)。
// kind が "compacted" の項目は、会話が圧縮された所の目印(at だけを使う)。"cleared" は、会話がクリアされた所の目印(同じ)。
// messageId は発言の ID(無ければ空)。rewritable は利用者が書き直せる発言か(rewrite に messageId を渡す)。
// via は別の PC から届いた発言の、送った PC の名前(そうでなければ空)。相手の会話では名前が無いので「別の PC」。
export type ItemView = {
  kind: ItemKind;
  at: string;
  role: Speaker | "";
  text: string;
  from: string;
  to: string;
  outgoing: boolean;
  requestId: string;
  toolName: string;
  input: string;
  permission: PermissionStatus | "";
  tools: ToolView[];
  questions: QuestionView[];
  failure: string;
  messageId: string;
  rewritable: boolean;
  via: string;
  attachments: AttachmentView[];
};

// RemoteTimelineView はつないだ相手の会話。omitted は古いほうから省いた項目の数。
// items の ID の類(requestId、messageId、道具と添付の id)は相手が渡さないので "" で、道具の id だけは作業の中の並びの番号。
// 添付は名前だけが分かる(size は 0、image は false)。許可確認と道具の input は、JSON でなく要約の文。
export type RemoteTimelineView = {
  omitted: number;
  items: ItemView[];
};

// ModelView は選べるモデル。id が空の行は「既定」(利用者の普段の設定で動く)。
// efforts は選べるエフォート("low" / "medium" / "high" / "xhigh" / "max")で、空なら選べない。
export type ModelView = {
  id: string;
  name: string;
  efforts: string[];
};

// AppliedModelView は、いまの選択で実際に使われるモデルの表示名とエフォート(「既定」の中身を見せるため)。
// 分からなければ model が空。effort は、モデルが対応しないときも空。
export type AppliedModelView = {
  model: string;
  effort: string;
};

// ChoiceView は選んだ AI、モデルの ID、エフォート。model と effort の空は既定。
export type ChoiceView = {
  ai: AI;
  model: string;
  effort: string;
};

// SpawnChoiceView はこれから作るエージェントの選択。ai の auto は、作るときに使用率を見て AI を選ぶ(model と effort は空)。
export type SpawnChoiceView = {
  ai: AI | "auto";
  model: string;
  effort: string;
};

// AttachmentView は添付したファイル。size はバイト。image は画像か(縮小表示を出せるか)。
export type AttachmentView = {
  id: string;
  name: string;
  size: number;
  image: boolean;
};

// AttachmentDataView は添付の中身。media は画像の種類(画像でなければ空)、data は base64。
export type AttachmentDataView = {
  media: string;
  data: string;
};

// CommandView は入力欄の「/」の候補になるスラッシュコマンドかスキル。name は先頭の「/」を含まない。
export type CommandView = {
  name: string;
  description: string;
  argumentHint: string;
};

// AnswerInput は 1 つの質問への答え。labels は選んだ選択肢、other は「その他」に書いた文(空なら無し)。
export type AnswerInput = {
  question: string;
  labels: string[];
  other: string;
};

// BlockerView はタスクを閉じるのを妨げる worktree。agent は worktree の名前(エージェント名か、誰も使っていないチェックアウトの名前)。
export type BlockerView = {
  agent: string;
  worktree: string;
  uncommitted: string[];
  unpushed: number;
  submodules: boolean; // 中を確かめていないサブモジュールがある
};

// AgentRemainsView は、閉じたエージェントを消す前に調べた、worktree に残る変更。
// unpushed は未 push のコミットの数で、ローカルのブランチに残る。
// disposable は、何も失わずに消せるか。偽なら、変更ごと破棄しないと消せない。
export type AgentRemainsView = {
  agentId: string;
  uncommitted: string[];
  unpushed: number;
  submodules: boolean; // 中を確かめていないサブモジュールがある
  disposable: boolean;
};

// ChangesView はエージェントかリードのブランチの変更の量。files / added / deleted はコミット済みの差分、uncommitted は未コミットのファイルの数。
// canOpenPullRequest は、PR にできる進んだコミットがあるか(PR がもうあるかは見ない)。
export type ChangesView = {
  files: number;
  added: number;
  deleted: number;
  uncommitted: number;
  canOpenPullRequest: boolean;
};

// PullRequestView はエージェントかリードのブランチの PR。exists が false なら、ほかの項目は空。
// notHosted は GitHub のリポジトリではないか(真なら exists は偽)。
export type PullRequestView = {
  exists: boolean;
  notHosted: boolean;
  number: number;
  url: string;
  title: string;
  state: PullRequestState | "";
  review: PullRequestReview | "";
  ci: PullRequestCI | "";
};

// SettingsView は設定。
// repoRoots と workspaceRoot は置き場所(未設定なら空)、ready は置き場所が決まっていて、ワークスペースとタスクを作れるか。
// ready が false の間、画面は初回の設定画面だけを出す。
// ai は使う AI と、選ぶ初期値。
// keepClosed は、閉じたエージェントをタスクごとに残す数(0〜100)。はみ出した古いものは自動で消す。
// remote は別の PC の tsumugi とつなぐ機能(開発中)がオンか。
// codexUnavailable は、この OS で Codex を使えない理由(画面にそのまま出す)。使えるなら空。
export type SettingsView = {
  repoRoots: string[];
  workspaceRoot: string;
  ready: boolean;
  ai: AISettingsView;
  keepClosed: number;
  remote: boolean;
  codexUnavailable: string;
};

// AISettingsView は AI の設定。保存するときの入力にも使う。
// claude と openai は、その AI を使うかと、AI だけが決まっているときのエージェント用のモデルとエフォート。
// lead と agent は、新しいタスクの、リードと、これから作るエージェントの初期値(いつもオンの AI を指す。オフの AI で保存すると、もう一方の既定になる)。
// preferred と threshold(%。1〜100 の整数)は、AI を自動で選ぶときの、優先する AI と、もう一方に切り替える使用率。
export type AISettingsView = {
  claude: AIUseView;
  openai: AIUseView;
  lead: ChoiceView;
  agent: SpawnChoiceView;
  preferred: AI;
  threshold: number;
};

// kinds は、画面の選択が「自動」のときに使う、作業の種類ごとのモデルとエフォート。どちらも空なら、上の model と effort を使う。
export type AIUseView = {
  enabled: boolean;
  model: string;
  effort: string;
  kinds: Record<WorkKind, ModelUseView>;
};

export type ModelUseView = {
  model: string;
  effort: string;
};

// LocationsInput は置き場所を保存するときの入力。どれも絶対パス。
export type LocationsInput = {
  repoRoots: string[];
  workspaceRoot: string;
};

// LocationView は置き場所の候補のフォルダを調べた結果。repos はその下のリポジトリの数(選べないものも含む)。
export type LocationView = {
  exists: boolean;
  repos: number;
};

// RepoOptionView はリポジトリを選ぶ画面の 1 行。path は本体の絶対パス(CreateTaskInput の repos[].repo に渡す)、
// name はフォルダ名、label は置き場所からの見出し。problem は選べない理由の文で、選べるなら空。
export type RepoOptionView = {
  path: string;
  name: string;
  label: string;
  problem: string;
};

// CreateTaskInput はタスクを作るときの入力。repos の数(0 個を含む)に関わらず、リードのいるタスクになる。
// groupId が空なら未分類。firstMessage が空なら送らない。
export type CreateTaskInput = {
  workspace: string;
  groupId: string;
  name: string;
  repos: RepoInput[];
  firstMessage: string;
};

// RepoInput はタスクを作るときに選んだリポ。repo は本体の絶対パス、base が空ならデフォルトブランチ。
export type RepoInput = {
  repo: string;
  base: string;
};

// WindowView はプランの使用率の 1 つの枠。name は枠の長さから作った名前(「5h」「週」など。同じ名前が並ぶことがある)。
// percent は使った割合(%)。resetsAt は枠が戻る時刻(RFC 3339)で、分からなければ ""。
export type WindowView = {
  name: string;
  percent: number;
  resetsAt: string;
};

// PlanUsageView は AI 1 つのプランの使用率。windows は 1 つ以上。
// takenAt は取った時刻(RFC 3339)。取り直せないときは前の値がそのまま返る。
export type PlanUsageView = {
  ai: AI;
  windows: WindowView[];
  takenAt: string;
};

// ActivityView はエージェントがいま動かしているサブエージェントかプロセス。id は同じエージェントの中で重ならない。
// detail はサブエージェントの種類か、シェルのコマンド(分からなければ "")。background は終わるのを待たずに動かしているか。
export type ActivityView = {
  id: string;
  kind: "subagent" | "job";
  description: string;
  detail: string;
  background: boolean;
};

// ContextUsageView はエージェントのコンテキストの使用率。known が false なら一度も取れていない(ほかはゼロ値)。
// percent は上限を超えると 100 を超える。maxTokens は自動圧縮の枠。high は色を変える閾値を超えたか。
export type ContextUsageView = {
  known: boolean;
  percent: number;
  tokens: number;
  maxTokens: number;
  high: boolean;
};

// RemoteWorkspaceView はつないだ相手の PC のワークスペースと、その中のアーカイブしていないタスク。
// id はどれも相手の PC での ID で、手元のタスクやエージェントの ID と混ぜない。
// status の unknown は、この版の知らない状態。name と title は、渡さない版の相手なら ""。
export type RemoteWorkspaceView = {
  title: string;
  tasks: RemoteTaskView[];
};

export type RemoteTaskView = {
  id: string;
  title: string;
  agents: RemoteAgentView[];
};

export type RemoteAgentView = {
  id: string;
  role: AgentRole;
  status: AgentStatus | "unknown";
  closed: boolean;
  name: string;
  title: string;
};

// 別の PC の tsumugi とつなぐ機能の状態。code はいま有効な接続コードで、無ければ "" と addresses は 0 件。
// addresses はこの PC の IPv4 のアドレス。peers は覚えた相手で、覚えた順(id は相手を見分ける値)。
// connected は接続中か、problem はその相手とつながらない理由(無ければ null)。
// blocked はオンなのに使えない理由、listenError は覚えた相手を待ち受けられない理由(どちらも無ければ null)。
// request はこの PC の許可を待つ相手で、無ければ null。waitingNumber は相手の PC の許可を待つ間のこの PC の確認番号で、
// 待っていなければ null。number は確認番号で、許可する前に両方の画面で見比べる。
// canListTasks は相手のタスクの一覧を、canReadTimeline は相手の会話を頼めるか。
// address はつなぎに行くアドレスで、この PC がコードを入れた相手だけにある(ほかは null)。
// canRenewKey はこの PC の鍵を作り直せるか。
export type RemoteView = {
  code: string;
  addresses: { name: string; address: string }[];
  peers: {
    id: string;
    name: string;
    number: string;
    address: string | null;
    connected: boolean;
    problem: string | null;
    canListTasks: boolean;
    canReadTimeline: boolean;
    canSend: boolean; // 相手の版が送信に対応し、つながっている
    acceptsSend: boolean; // この PC がこの相手からの送信を許している
  }[];
  request: { id: string; name: string; number: string } | null;
  waitingNumber: string | null;
  blocked: string | null;
  listenError: string | null;
  canRenewKey: boolean;
};
