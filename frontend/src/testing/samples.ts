import type {
  AgentRemainsView,
  AgentView,
  AIUseView,
  BlockerView,
  ChangesView,
  ChoiceView,
  CommandView,
  ItemView,
  ModelView,
  OutcomeView,
  PolicyView,
  PullRequestView,
  RemoteTaskView,
  RemoteView,
  RepoOptionView,
  SettingsView,
  TaskView,
  ToolView,
  WorkspaceView,
} from "../api/client";

// テストと Story で使うサンプルデータ。ID は互いに参照が合うようにそろえる。

// 何も選んでいない
export const defaultChoice: ChoiceView = { ai: "claude", model: "", effort: "" };

export const sampleAgent: AgentView = {
  id: "00000000-0000-4000-8000-000000000201",
  role: "agent",
  name: "warden-tf",
  title: "warden-tf",
  repo: "ghq/github.com/kukv/warden-tf",
  repoPath: "/Users/me/ghq/github.com/kukv/warden-tf",
  branch: "fix-warden-login",
  worktree: "/Users/me/dev/workspaces/home-lab/tasks/fix-warden-login/warden-tf",
  status: "waiting",
  closed: false,
  started: true,
  choice: defaultChoice,
};

// 変更の残っていない、クローズ済みのエージェント
export const cleanRemains = (agentId: string): AgentRemainsView => ({
  agentId,
  uncommitted: [],
  unpushed: 0,
  submodules: false,
  disposable: true,
});

// エージェントの行。リードの worktree の行は sampleLeadOutcome
const outcomeOf = (a: AgentView): OutcomeView => ({
  agentId: a.id,
  worktree: a.name,
  branch: a.branch,
  lead: false,
  closed: a.closed,
});

export const sampleOutcome = outcomeOf(sampleAgent);

const authGroup = { id: "auth-group", title: "認証まわり" };

export const sampleTask: TaskView = {
  id: "00000000-0000-4000-8000-000000000101",
  name: "fix-warden-login",
  title: "fix-warden-login",
  workspace: "home-lab",
  groupId: "",
  spawnChoice: defaultChoice,
  agents: [sampleAgent],
  outcomes: [sampleOutcome],
};

// リポを 2 つ選んで作ったタスク。作った直後はリードだけで、エージェントはその依頼で増える
export const sampleLeadTask: TaskView = {
  id: "00000000-0000-4000-8000-000000000104",
  name: "unify-login",
  title: "unify-login",
  workspace: "home-lab",
  groupId: "",
  spawnChoice: defaultChoice,
  agents: [
    {
      id: "00000000-0000-4000-8000-000000000204",
      role: "lead",
      name: "lead",
      title: "lead",
      repo: "",
      repoPath: "",
      branch: "",
      worktree: "/Users/me/dev/workspaces/home-lab/tasks/unify-login",
      status: "working",
      closed: false,
      started: true,
      choice: defaultChoice,
    },
  ],
  outcomes: [],
};

// 状態の違うエージェントを並べる。1 つは作業中、1 つは停止中
const renovateTask: TaskView = {
  id: "00000000-0000-4000-8000-000000000102",
  name: "add-renovate",
  title: "add-renovate",
  workspace: "home-lab",
  groupId: "",
  spawnChoice: defaultChoice,
  agents: [
    {
      id: "00000000-0000-4000-8000-000000000202",
      role: "agent",
      name: "aurora",
      title: "aurora",
      repo: "ghq/github.com/kukv/aurora",
      repoPath: "/Users/me/ghq/github.com/kukv/aurora",
      branch: "add-renovate",
      worktree: "/Users/me/dev/workspaces/home-lab/tasks/add-renovate/aurora",
      status: "working",
      closed: false,
      started: true,
      choice: defaultChoice,
    },
  ],
  outcomes: [
    {
      agentId: "00000000-0000-4000-8000-000000000202",
      worktree: "aurora",
      branch: "add-renovate",
      lead: false,
      closed: false,
    },
  ],
};

const loginTask: TaskView = {
  id: "00000000-0000-4000-8000-000000000103",
  name: "feat/login",
  title: "feat/login",
  workspace: "task-mgmt",
  groupId: "",
  spawnChoice: defaultChoice,
  agents: [
    {
      id: "00000000-0000-4000-8000-000000000203",
      role: "agent",
      name: "harbor",
      title: "harbor",
      repo: "ghq/github.com/kukv/harbor",
      repoPath: "/Users/me/ghq/github.com/kukv/harbor",
      branch: "feat/login",
      worktree: "/Users/me/dev/workspaces/task-mgmt/tasks/feat-login/harbor",
      status: "stopped",
      closed: false,
      started: true,
      choice: defaultChoice,
    },
  ],
  outcomes: [
    {
      agentId: "00000000-0000-4000-8000-000000000203",
      worktree: "harbor",
      branch: "feat/login",
      lead: false,
      closed: false,
    },
  ],
};

// リードのいるタスクで、エージェントが 2 体に増えたあと。バックエンドと同じくリードが先頭
export const sampleLead: AgentView = {
  id: "00000000-0000-4000-8000-000000000205",
  role: "lead",
  name: "lead",
  title: "lead",
  repo: "",
  repoPath: "",
  branch: "",
  worktree: "/Users/me/dev/workspaces/home-lab/tasks/unify-callback",
  status: "working",
  closed: false,
  started: true,
  choice: defaultChoice,
};

export const sampleTeamAgent: AgentView = {
  id: "00000000-0000-4000-8000-000000000206",
  role: "agent",
  name: "aurora",
  title: "aurora",
  repo: "ghq/github.com/kukv/aurora",
  repoPath: "/Users/me/ghq/github.com/kukv/aurora",
  branch: "unify-callback",
  worktree: "/Users/me/dev/workspaces/home-lab/tasks/unify-callback/aurora",
  status: "waiting",
  closed: false,
  started: true,
  choice: defaultChoice,
};

export const sampleTeamOutcome = outcomeOf(sampleTeamAgent);

// リードが自分でブランチを切った worktree の行
export const sampleLeadOutcome: OutcomeView = {
  agentId: sampleLead.id,
  worktree: "tsumugi",
  branch: "unify-callback",
  lead: true,
  closed: false,
};

export const sampleTeamTask: TaskView = {
  id: "00000000-0000-4000-8000-000000000105",
  name: "unify-callback",
  title: "コールバックを揃える",
  workspace: "home-lab",
  groupId: authGroup.id,
  spawnChoice: defaultChoice,
  agents: [
    sampleLead,
    sampleTeamAgent,
    {
      id: "00000000-0000-4000-8000-000000000207",
      role: "agent",
      name: "warden-tf",
      title: "warden-tf",
      repo: "ghq/github.com/kukv/warden-tf",
      repoPath: "/Users/me/ghq/github.com/kukv/warden-tf",
      branch: "unify-callback",
      worktree: "/Users/me/dev/workspaces/home-lab/tasks/unify-callback/warden-tf",
      status: "idle",
      closed: false,
      started: true,
      choice: defaultChoice,
    },
  ],
  outcomes: [
    sampleLeadOutcome,
    sampleTeamOutcome,
    {
      agentId: "00000000-0000-4000-8000-000000000207",
      worktree: "warden-tf",
      branch: "unify-callback",
      lead: false,
      closed: false,
    },
  ],
};

// エージェントのブランチの差分。PR にできるコミットがある
export const sampleChanges: ChangesView = {
  files: 3,
  added: 120,
  deleted: 8,
  uncommitted: 0,
  canOpenPullRequest: true,
};

// レビューと CI を待っている PR
export const samplePullRequest: PullRequestView = {
  exists: true,
  notHosted: false,
  number: 42,
  url: "https://github.com/example/app/pull/42",
  title: "コールバックを /auth/callback に揃える",
  state: "open",
  review: "required",
  ci: "pending",
};

// PR が無いとき(バックエンドはほかの項目を空にする)
export const sampleNoPullRequest: PullRequestView = {
  exists: false,
  notHosted: false,
  number: 0,
  url: "",
  title: "",
  state: "",
  review: "",
  ci: "",
};

// GitHub のリポジトリではないとき(PR は調べない)
export const sampleNotHostedPullRequest: PullRequestView = { ...sampleNoPullRequest, notHosted: true };

export const sampleTree: WorkspaceView[] = [
  {
    name: "home-lab",
    title: "home-lab",
    dir: "/Users/me/dev/workspaces/home-lab",
    repos: ["/Users/me/ghq/github.com/kukv/warden-tf", "/Users/me/ghq/github.com/kukv/aurora"],
    specReview: true,
    sandbox: true,
    groups: [authGroup],
    tasks: [sampleTask, sampleTeamTask, renovateTask],
    archivedTasks: [],
  },
  {
    name: "task-mgmt",
    title: "task-mgmt",
    dir: "/Users/me/dev/workspaces/task-mgmt",
    repos: ["/Users/me/ghq/github.com/kukv/harbor"],
    specReview: true,
    sandbox: true,
    groups: [],
    tasks: [loginTask],
    archivedTasks: [],
  },
];

// ワークスペースが 7 つ。6 つ以上なので切り替えのメニューに絞り込む欄が出て、⌘ の番号は先頭の 5 つにだけ付く。
// home-lab と task-mgmt 以外はタスクが無い
export const sampleManyWorkspaces: WorkspaceView[] = [
  ...sampleTree,
  ...["dotfiles", "blog", "infra", "sandbox", "notes"].map((name) => ({
    name,
    title: name,
    dir: `/Users/me/dev/workspaces/${name}`,
    repos: [],
    specReview: true,
    sandbox: true,
    groups: [],
    tasks: [],
    archivedTasks: [],
  })),
];

// リポジトリの置き場所(/Users/me/ghq と /Users/me/src)の下で見つかったもの。バックエンドと同じく置き場所の順のあと、相対パスの順
function repoOption(root: string, rel: string, problem = ""): RepoOptionView {
  const name = rel.split("/").pop() ?? rel;
  return { path: `/Users/me/${root}/${rel}`, name, label: `${root}/${rel}`, problem };
}

export const sampleRepos: RepoOptionView[] = [
  repoOption("ghq", "github.com/kukv/aurora"),
  repoOption("ghq", "github.com/kukv/harbor"),
  repoOption("ghq", "github.com/kukv/tsumugi"),
  repoOption("ghq", "github.com/kukv/warden-tf"),
  // 選べないもの。理由を添えて並べる
  repoOption("src", "scratch", "origin がありません"),
  repoOption("src", "メモ", "フォルダ名に使えない文字があります"),
];

// バックエンドと同じく古い順。プロセスが止まって無効になった許可確認とエラーのあと、再開して
// メッセージ、たたむ作業、返事待ちの許可確認が続く
export const sampleTimeline: ItemView[] = [
  {
    kind: "permission",
    at: "2026-12-20T09:20:00Z",
    role: "",
    text: "",
    from: "",
    to: "",
    outgoing: false,
    failure: "",
    messageId: "",
    rewritable: false,
    via: "",
    attachments: [],
    requestId: "req_00",
    toolName: "Bash",
    input: '{"command":"terraform plan"}',
    permission: "expired",
    questions: [],
    tools: [],
  },
  {
    kind: "error",
    at: "2026-12-20T09:30:00Z",
    role: "",
    text: "claude のプロセスが終了しました",
    from: "",
    to: "",
    outgoing: false,
    failure: "",
    messageId: "",
    rewritable: false,
    via: "",
    attachments: [],
    requestId: "",
    toolName: "",
    input: "",
    permission: "",
    questions: [],
    tools: [],
  },
  {
    kind: "message",
    at: "2026-12-20T10:00:00Z",
    role: "user",
    text: "redirect_uris に末尾スラッシュ付きの URL を足して",
    from: "",
    to: "",
    outgoing: true,
    failure: "",
    messageId: "",
    rewritable: false,
    via: "",
    attachments: [],
    requestId: "",
    toolName: "",
    input: "",
    permission: "",
    questions: [],
    tools: [],
  },
  {
    kind: "work",
    at: "2026-12-20T10:00:05Z",
    role: "",
    text: "",
    from: "",
    to: "",
    outgoing: false,
    failure: "",
    messageId: "",
    rewritable: false,
    via: "",
    attachments: [],
    requestId: "",
    toolName: "",
    input: "",
    permission: "",
    questions: [],
    tools: [
      {
        id: "toolu_01",
        name: "Bash",
        label: "Bash",
        input: '{"command":"rg redirect_uris"}',
        output: 'main.tf:12:  redirect_uris = ["https://auth.example.com/callback"]',
        isError: false,
        done: true,
        peer: "",
        text: "",
      },
      {
        id: "toolu_02",
        name: "Edit",
        label: "Edit",
        input: '{"file_path":"main.tf"}',
        output: "",
        isError: false,
        done: true,
        peer: "",
        text: "",
      },
    ],
  },
  {
    kind: "message",
    at: "2026-12-20T10:01:00Z",
    role: "assistant",
    text: [
      "`main.tf` の `redirect_uris` に足しました。",
      "",
      "```hcl",
      'redirect_uris = ["https://auth.example.com/callback/"]',
      "```",
      "",
      "push してよいですか?",
    ].join("\n"),
    from: "",
    to: "",
    outgoing: false,
    failure: "",
    messageId: "",
    rewritable: false,
    via: "",
    attachments: [],
    requestId: "",
    toolName: "",
    input: "",
    permission: "",
    questions: [],
    tools: [],
  },
  {
    kind: "permission",
    at: "2026-12-20T10:01:10Z",
    role: "",
    text: "",
    from: "",
    to: "",
    outgoing: false,
    failure: "",
    messageId: "",
    rewritable: false,
    via: "",
    attachments: [],
    requestId: "req_01",
    toolName: "Bash",
    input: '{"command":"git push origin fix-warden-login"}',
    permission: "pending",
    questions: [],
    tools: [],
  },
];

// 項目の既定(空の値)。sample の時系列で変えるところだけを書く
function item(overrides: Partial<ItemView>): ItemView {
  return {
    kind: "message",
    at: "",
    role: "",
    text: "",
    from: "",
    to: "",
    outgoing: false,
    failure: "",
    messageId: "",
    rewritable: false,
    via: "",
    attachments: [],
    requestId: "",
    toolName: "",
    input: "",
    permission: "",
    questions: [],
    tools: [],
    ...overrides,
  };
}

// 別の PC から届いた文と、その返事。2 通目は、長い名前の PC から
export const sampleViaTimeline: ItemView[] = [
  item({
    at: "2026-12-21T10:00:00Z",
    role: "user",
    text: "テストを流して **結果** を教えて",
    via: "windows-pc",
    outgoing: true,
  }),
  item({ at: "2026-12-21T10:00:10Z", role: "assistant", text: "全部通りました。" }),
  item({
    at: "2026-12-21T10:00:20Z",
    role: "user",
    text: "ありがとう",
    via: "long-pc-name-".repeat(5).slice(0, 64),
    outgoing: true,
  }),
];

// リードの会話(バックエンドの timeline.buildLead の形)。あなたの指示(右)とリードの返事(左)だけが吹き出しで、
// エージェントを作った指示、送った文、届いた報告は作業の行にまとまる。あなたがエージェントに書いたことの写しは出ない
export const sampleLeadTimeline: ItemView[] = [
  item({
    at: "2026-12-21T10:00:00Z",
    role: "user",
    text: "aurora と warden-tf のコールバックを /auth/callback に揃えて",
    outgoing: true,
    failure: "",
    attachments: [],
  }),
  item({ at: "2026-12-21T10:00:20Z", role: "assistant", text: "リポごとにエージェントを作って進めます。" }),
  item({
    kind: "work",
    at: "2026-12-21T10:00:30Z",
    tools: [
      {
        id: "toolu_11",
        name: "mcp__plugin_tsumugi_ws__ws_spawn",
        label: "エージェントを作成",
        input: '{"repo":"aurora","instruction":"目的: コールバックを /auth/callback に揃える"}',
        output: "aurora",
        isError: false,
        done: true,
        peer: "aurora",
        text: "目的: コールバックを /auth/callback に揃える",
      },
      {
        id: "toolu_12",
        name: "mcp__plugin_tsumugi_ws__ws_spawn",
        label: "エージェントを作成",
        input: '{"repo":"warden-tf","instruction":"目的: コールバックを /auth/callback に揃える"}',
        output: "warden-tf",
        isError: false,
        done: true,
        peer: "warden-tf",
        text: "目的: コールバックを /auth/callback に揃える",
      },
      {
        id: "toolu_13",
        name: "mcp__plugin_tsumugi_ws__ws_msg",
        label: "メッセージを送信",
        input: '{"to":"aurora","text":"ingress のコールバックを /auth/callback で受けるように直してください。"}',
        output: "aurora に送りました",
        isError: false,
        done: true,
        peer: "aurora",
        text: "ingress のコールバックを /auth/callback で受けるように直してください。",
      },
      {
        id: "received:7",
        name: "tsumugi:received",
        label: "メッセージを受信",
        input: "",
        output: "",
        isError: false,
        done: true,
        peer: "aurora",
        text: "【やったこと】ingress を直しました。\nkustomize build も通っています。",
      },
    ],
  }),
  item({
    at: "2026-12-21T10:07:30Z",
    role: "assistant",
    text: [
      "aurora から報告が届きました。warden-tf の報告を待っています。",
      "",
      "| リポ | 状態 | 変えたもの |",
      "|---|---|---|",
      "| aurora | 済み | `ingress.yaml` のコールバック |",
      "| warden-tf | 作業中 | - |",
      "",
      "**決めてほしいこと**: なし。詳しくは [PR #12](https://github.com/acme/aurora/pull/12) を見てください。",
    ].join("\n"),
  }),
];

// リードのいるタスクのエージェント(aurora)の会話。リードの指示とあなたの発言(右)、
// エージェントの作業と、ws_msg で送った報告(左)
export const sampleTeamAgentTimeline: ItemView[] = [
  item({
    at: "2026-12-21T10:01:00Z",
    role: "user",
    from: "lead",
    text: "ingress のコールバックを /auth/callback で受けるように直してください。",
    outgoing: true,
    failure: "",
    attachments: [],
  }),
  item({
    kind: "work",
    at: "2026-12-21T10:01:10Z",
    tools: [
      {
        id: "toolu_21",
        name: "Edit",
        label: "Edit",
        input: '{"file_path":"apps/auth/ingress.yaml"}',
        output: "",
        isError: false,
        done: true,
        peer: "",
        text: "",
      },
      {
        id: "toolu_22",
        name: "Bash",
        label: "Bash",
        input: '{"command":"kustomize build apps/auth"}',
        output: "",
        isError: false,
        done: true,
        peer: "",
        text: "",
      },
    ],
  }),
  item({
    at: "2026-12-21T10:06:00Z",
    role: "assistant",
    to: "lead",
    text: "直しました。kustomize build も通っています。",
  }),
  // エージェント同士では送れないので、アプリが断った ws_msg
  item({
    at: "2026-12-21T10:06:10Z",
    role: "assistant",
    to: "warden-tf",
    text: "そちらも /auth/callback に合わせてください。",
    failure: "入力が正しくありません: エージェントが送れる宛先は lead だけです",
    messageId: "",
    rewritable: false,
    attachments: [],
  }),
  item({ at: "2026-12-21T10:07:00Z", role: "user", text: "PR は下書きで作って", outgoing: true }),
  item({
    kind: "permission",
    at: "2026-12-21T10:07:20Z",
    requestId: "req_21",
    toolName: "Bash",
    input: '{"command":"gh pr create --draft"}',
    permission: "pending",
  }),
];

// ソロのタスクにリードが付いたとき、既存のエージェントの会話に出る、アプリからの知らせ(from が "@tsumugi")。
// 本文はバックエンドの noticeText(backend/src/app/orchestration/handoff.ts)と同じにする
export const sampleNoticeTimeline: ItemView[] = [
  item({ at: "2026-12-21T10:00:00Z", role: "user", text: "redirect_uris を直して", outgoing: true }),
  item({
    at: "2026-12-21T10:05:00Z",
    role: "user",
    from: "@tsumugi",
    text:
      "このタスクにリードが付きました。これからの指示はリードから届きます。" +
      "報告と質問は `ws_msg`（宛先 `lead`）で送ってください。今の作業は、そのまま続けてください。",
  }),
];

// 前の会話の記録が消えていて、新しい会話で始め直したとき。アプリから利用者への知らせ(from が "@tsumugi:user")。
// 本文はバックエンドの timeline.sessionRestarted("claude") と同じにする
export const sampleRestartedTimeline: ItemView[] = [
  item({ at: "2026-12-21T10:00:00Z", role: "user", text: "先月の続きをお願い", outgoing: true }),
  item({
    at: "2026-12-21T10:00:01Z",
    role: "user",
    from: "@tsumugi:user",
    text: "前の会話の記録が Claude Code から消えていたので、これまでのやり取りの要約を渡して、新しい会話で続けます。",
  }),
];

// リードが「自動」でエージェントを作ったとき。リードの会話に残る、利用者への知らせ。
// 本文はバックエンドの usage.spawnNote に、エージェントの表示名を付けたもの
export const sampleAutoPickedTimeline: ItemView[] = [
  item({ at: "2027-01-02T10:00:00Z", role: "user", text: "通知の文言を直して", outgoing: true }),
  item({
    at: "2027-01-02T10:00:20Z",
    role: "user",
    from: "@tsumugi:user",
    text: "「通知の文言を修正」は自動で OpenAI を選びました（Claude の使用率が 80% を超えたため）。作業の種類は「実装」です",
    messageId: "n1",
  }),
  item({ at: "2027-01-02T10:00:30Z", role: "assistant", text: "エージェントに任せました。", messageId: "a1" }),
];

// 書き直せる発言が 2 つと、書き直せない発言(ID を残す前のもの)が 1 つの会話
export const sampleRewritableTimeline: ItemView[] = [
  item({
    at: "2026-12-27T10:00:00Z",
    role: "user",
    text: "redirect_uris に末尾スラッシュ付きの URL を足して",
    outgoing: true,
    messageId: "m1",
    rewritable: true,
  }),
  item({ at: "2026-12-27T10:01:00Z", role: "assistant", text: "足しました。", messageId: "a1" }),
  item({
    at: "2026-12-27T10:02:00Z",
    role: "user",
    text: "main.tf のコメントも直して",
    outgoing: true,
    messageId: "m2",
    rewritable: true,
  }),
  item({ at: "2026-12-27T10:03:00Z", role: "user", text: "テストも流して", outgoing: true }),
];

const grepTool = (id: string, input: string, done: boolean): ToolView => ({
  id,
  name: "Grep",
  label: "Grep",
  input,
  output: done ? "3 files" : "",
  isError: false,
  done,
  peer: "",
  text: "",
});

// 作業の途中で自動の圧縮が起きた会話。目印が作業を前後に分ける
export const sampleCompactedTimeline: ItemView[] = [
  item({
    at: "2026-12-28T10:00:00Z",
    role: "user",
    text: "コールバックの URL を全部調べて",
    outgoing: true,
    messageId: "m1",
  }),
  item({
    kind: "work",
    at: "2026-12-28T10:00:10Z",
    tools: [grepTool("t1", '{"pattern":"callback"}', true), grepTool("t2", '{"pattern":"redirect_uris"}', true)],
  }),
  item({ kind: "compacted", at: "2026-12-28T10:05:00Z" }),
  item({
    kind: "work",
    at: "2026-12-28T10:05:20Z",
    tools: [grepTool("t3", '{"pattern":"/auth/callback"}', false)],
  }),
  item({
    at: "2026-12-28T10:06:00Z",
    role: "user",
    text: "見つけた分から直して",
    outgoing: true,
    messageId: "m2",
    rewritable: true,
  }),
];

// /clear を送った会話。前のやり取りは残り、目印のあとから新しい会話になる
export const sampleClearedTimeline: ItemView[] = [
  item({ at: "2026-12-28T10:00:00Z", role: "user", text: "コールバックの URL を直して", outgoing: true }),
  item({ at: "2026-12-28T10:01:00Z", role: "assistant", text: "直しました。" }),
  item({ at: "2026-12-28T10:02:00Z", role: "user", text: "/clear", outgoing: true }),
  item({ kind: "cleared", at: "2026-12-28T10:02:01Z" }),
  item({ at: "2026-12-28T10:03:00Z", role: "user", text: "次は README を直して", outgoing: true }),
];

// 昇格したリードの会話の最初。アプリが渡した引き継ぎは作業の行になる(peer は空、text は引き継ぎの本文)
export const sampleHandoffTool: ToolView = {
  id: "handoff:1",
  name: "tsumugi:handoff",
  label: "アプリからの知らせ",
  input: "",
  output: "",
  isError: false,
  done: true,
  peer: "",
  text: "このタスクは warden-tf のエージェントが作業していました。\n\n## これまでの会話\n- redirect_uris に末尾スラッシュ付きの URL を足す依頼",
};

// エージェントからの質問(AskUserQuestion)。返事待ち
export const sampleQuestion: ItemView = {
  kind: "question",
  at: "2026-12-20T10:01:20Z",
  role: "",
  text: "",
  from: "",
  to: "",
  outgoing: false,
  failure: "",
  messageId: "",
  rewritable: false,
  via: "",
  attachments: [],
  requestId: "req_02",
  toolName: "AskUserQuestion",
  input: "",
  permission: "pending",
  tools: [],
  questions: [
    {
      text: "push したあと PR を作りますか？",
      header: "push と PR",
      multiSelect: false,
      options: [
        { label: "PR を作る", description: "main 向けに下書きで作る" },
        { label: "push だけ", description: "PR は自分で作る" },
      ],
      answer: "",
    },
  ],
};

export const sampleBlockers: BlockerView[] = [
  {
    agent: "warden-tf",
    worktree: "/Users/me/dev/workspaces/home-lab/tasks/fix-warden-login/warden-tf",
    uncommitted: ["main.tf", "variables.tf"],
    unpushed: 2,
    submodules: false,
  },
];

// リモート接続の、コードも相手も無い状態
export const sampleRemote: RemoteView = {
  code: "",
  addresses: [],
  peers: [],
  request: null,
  waitingNumber: null,
  blocked: null,
  listenError: null,
  canRenewKey: false,
};

// 接続コードを作成し、相手が 1 台つながっている状態。コードとアドレスは形だけをそろえた架空のもの
export const sampleActiveRemote: RemoteView = {
  code: `tsumugi-1-${"Ab3_".repeat(16)}`,
  addresses: [
    { name: "en0", address: "192.168.1.10" },
    { name: "en1", address: "10.0.0.5" },
  ],
  peers: [
    {
      id: "peer-1",
      name: "windows-pc",
      number: "a1b2 c3d4 e5f6 a7b8 c9d0",
      address: null,
      connected: true,
      problem: null,
      canListTasks: true,
      canReadTimeline: false,
      canSend: false,
      acceptsSend: false,
    },
  ],
  request: null,
  waitingNumber: null,
  blocked: null,
  listenError: null,
  canRenewKey: true,
};

// 作業の種類ごとの値が、どれも「既定」の表
export const sampleKinds: AIUseView["kinds"] = {
  research: { model: "", effort: "" },
  design: { model: "", effort: "" },
  implementation: { model: "", effort: "" },
  review: { model: "", effort: "" },
};

export const sampleSettings: SettingsView = {
  repoRoots: ["/Users/me/ghq", "/Users/me/src"],
  workspaceRoot: "/Users/me/dev/workspaces",
  ready: true,
  ai: {
    claude: { enabled: true, model: "", effort: "", kinds: sampleKinds },
    openai: { enabled: false, model: "", effort: "", kinds: sampleKinds },
    lead: defaultChoice,
    agent: defaultChoice,
    preferred: "claude",
    threshold: 80,
  },
  keepClosed: 5,
  remote: false,
  codexUnavailable: "",
};

// Claude も Codex もオンの設定
export const sampleBothAISettings: SettingsView = {
  ...sampleSettings,
  ai: { ...sampleSettings.ai, openai: { enabled: true, model: "", effort: "", kinds: sampleKinds } },
};

// 置き場所がまだ決まっていない(初回の設定画面を出す)
export const sampleUnreadySettings: SettingsView = {
  ...sampleSettings,
  repoRoots: [],
  workspaceRoot: "",
  ready: false,
};

// backend/src/main/compose.ts の compose が起動時に warnings に集める警告と同じ形の文
export const sampleWarnings: string[] = [
  "動作を確認した Claude Code は 2.1.353 です（いまは 2.1.400）。動きが違うかもしれません。",
];

export const sampleCommands: CommandView[] = [
  { name: "compact", description: "会話を要約して、文脈を空ける", argumentHint: "[要約の指示]" },
  { name: "superpowers:brainstorming", description: "作り始める前に、意図と設計を対話で詰める", argumentHint: "" },
  { name: "superpowers:writing-plans", description: "仕様から実装計画を書く", argumentHint: "" },
  {
    name: "review",
    description: "変更をレビューする\n設計を詰めるところから始めるなら brainstorm を使う",
    argumentHint: "[PR 番号]",
  },
  { name: "natural-japanese", description: "仕事の日本語文書を、自然で読みやすく直す", argumentHint: "" },
];

// 選べるモデル。先頭はバックエンドが置く「既定」。Haiku はエフォートを選べない
export const sampleModels: ModelView[] = [
  { id: "", name: "既定", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "opus", name: "Opus", efforts: ["low", "medium", "high", "max"] },
  { id: "haiku", name: "Haiku", efforts: [] },
];

// OpenAI のモデル
export const sampleOpenAIModels: ModelView[] = [
  { id: "", name: "既定", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", efforts: ["low", "medium", "high", "xhigh"] },
  { id: "gpt-5.5", name: "GPT-5.5", efforts: ["low", "medium", "high"] },
];

// 1×1 の PNG(base64)
export const samplePixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaPhfDwADgwGAX8eYowAAAABJRU5ErkJggg==";

// 画像とファイルを付けた発言
export const sampleAttachmentItem: ItemView = {
  ...sampleTimeline[0],
  kind: "message",
  role: "user",
  text: "この画面を直して",
  from: "",
  to: "",
  outgoing: true,
  requestId: "",
  toolName: "",
  input: "",
  permission: "",
  tools: [],
  questions: [],
  attachments: [
    { id: "file-1", name: "画面.png", size: 120, image: true },
    { id: "file-2", name: "server.log", size: 2048, image: false },
  ],
};

export const samplePolicy: PolicyView = {
  text: `# ワークスペースの方針

## リード

- 要件に関わる点は、利用者に上げてください。

## エージェント

- 範囲が広がりそうなときは、実装の前にリードに上げてください。
`,
  exists: true,
};

// つないだ相手のタスク。相手が決める ID なので、手元と同じ値もありうる
export const sampleRemoteTask: RemoteTaskView = {
  id: "remote-task-1",
  title: "在庫の集計",
  agents: [
    { id: "remote-lead", role: "lead", status: "waiting", closed: false, name: "lead", title: "lead" },
    { id: "remote-agent", role: "agent", status: "idle", closed: false, name: "shop-api", title: "API" },
  ],
};

// つないだ相手の会話(リード)の全部の種類の項目。ID の類は届かないので "" で、許可確認の input は要約の文
export const sampleRemoteTimeline: ItemView[] = [
  item({ at: "2026-12-21T10:00:00Z", role: "user", text: "在庫の集計を直して **太字にしない**", outgoing: true }),
  item({
    at: "2026-12-21T10:00:10Z",
    role: "assistant",
    text: "**API** のエージェントに頼みます。",
    to: "shop-api",
  }),
  item({ at: "2026-12-21T10:00:20Z", role: "user", from: "shop-api", text: "終わりました。", outgoing: true }),
  item({ at: "2026-12-21T10:00:30Z", role: "user", from: "@tsumugi", text: "`ws_msg` でリードに報告できます。" }),
  item({ at: "2026-12-21T10:00:40Z", role: "user", from: "@tsumugi:user", text: "ブランチを引き継ぎました。" }),
  item({
    at: "2026-12-21T10:00:50Z",
    role: "user",
    text: "この画面です",
    outgoing: true,
    attachments: [
      { id: "", name: "画面.png", size: 0, image: false },
      { id: "", name: "server.log", size: 0, image: false },
    ],
  }),
  item({
    kind: "work",
    at: "2026-12-21T10:01:00Z",
    tools: [
      {
        id: "0",
        name: "Bash",
        label: "Bash",
        input: "go test ./...",
        output: "ok",
        isError: false,
        done: true,
        peer: "",
        text: "",
      },
      {
        id: "1",
        name: "mcp__tsumugi__ws_msg",
        label: "エージェントに送る",
        input: "",
        output: "",
        isError: false,
        done: true,
        peer: "shop-api",
        text: "テストも足してください。",
      },
    ],
  }),
  item({
    kind: "permission",
    at: "2026-12-21T10:01:10Z",
    toolName: "Bash",
    input: "git push origin main",
    permission: "allow",
  }),
  item({
    kind: "permission",
    at: "2026-12-21T10:01:20Z",
    toolName: "SandboxNetworkAccess",
    input: "example.com",
    permission: "pending",
  }),
  item({
    kind: "question",
    at: "2026-12-21T10:01:30Z",
    permission: "allow",
    questions: [{ text: "どちらで作りますか？", header: "形", multiSelect: false, options: [], answer: "CSV" }],
  }),
  item({ ...sampleQuestion, at: "2026-12-21T10:01:40Z" }),
  item({ kind: "error", at: "2026-12-21T10:01:50Z", text: "接続が中断しました" }),
  item({ kind: "compacted", at: "2026-12-21T10:02:00Z" }),
  item({ kind: "cleared", at: "2026-12-21T10:02:10Z" }),
  item({ kind: "unsupported", at: "2026-12-21T10:02:20Z" }),
];
