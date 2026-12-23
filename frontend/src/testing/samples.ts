import type {
  AgentView,
  BlockerView,
  ChangesView,
  CommandView,
  ItemView,
  PullRequestView,
  RepoOptionView,
  SettingsView,
  TaskView,
  ToolView,
  WorkspaceView,
} from "../api/client";

// テストと Story で使うサンプルデータ。ID は互いに参照が合うようにそろえる。

export const sampleAgent: AgentView = {
  id: "00000000-0000-4000-8000-000000000201",
  role: "agent",
  name: "zitadel-tf",
  repo: "ghq/github.com/kukv/zitadel-tf",
  repoPath: "/Users/me/ghq/github.com/kukv/zitadel-tf",
  branch: "fix-zitadel-login",
  worktree: "/Users/me/dev/workspaces/home-lab/tasks/fix-zitadel-login/zitadel-tf",
  status: "waiting",
};

export const sampleTask: TaskView = {
  id: "00000000-0000-4000-8000-000000000101",
  name: "fix-zitadel-login",
  title: "fix-zitadel-login",
  workspace: "home-lab",
  solo: true,
  agents: [sampleAgent],
};

// リポを 2 つ選んで作ったタスク。作った直後はオーケストレーターだけで、エージェントはその依頼で増える
export const sampleOrchestratedTask: TaskView = {
  id: "00000000-0000-4000-8000-000000000104",
  name: "unify-login",
  title: "unify-login",
  workspace: "home-lab",
  solo: false,
  agents: [
    {
      id: "00000000-0000-4000-8000-000000000204",
      role: "orchestrator",
      name: "orchestrator",
      repo: "",
      repoPath: "",
      branch: "",
      worktree: "/Users/me/dev/workspaces/home-lab/tasks/unify-login",
      status: "working",
    },
  ],
};

// 状態の違うエージェントを並べる。1 つは作業中、1 つは停止中
const renovateTask: TaskView = {
  id: "00000000-0000-4000-8000-000000000102",
  name: "add-renovate",
  title: "add-renovate",
  workspace: "home-lab",
  solo: true,
  agents: [
    {
      id: "00000000-0000-4000-8000-000000000202",
      role: "agent",
      name: "br-cluster",
      repo: "ghq/github.com/kukv/br-cluster",
      repoPath: "/Users/me/ghq/github.com/kukv/br-cluster",
      branch: "add-renovate",
      worktree: "/Users/me/dev/workspaces/home-lab/tasks/add-renovate/br-cluster",
      status: "working",
    },
  ],
};

const loginTask: TaskView = {
  id: "00000000-0000-4000-8000-000000000103",
  name: "feat/login",
  title: "feat/login",
  workspace: "task-mgmt",
  solo: true,
  agents: [
    {
      id: "00000000-0000-4000-8000-000000000203",
      role: "agent",
      name: "relaydesk",
      repo: "ghq/github.com/kukv/relaydesk",
      repoPath: "/Users/me/ghq/github.com/kukv/relaydesk",
      branch: "feat/login",
      worktree: "/Users/me/dev/workspaces/task-mgmt/tasks/feat-login/relaydesk",
      status: "stopped",
    },
  ],
};

// オーケストレーターのいるタスクで、エージェントが 2 体に増えたあと。Go と同じくオーケストレーターが先頭
export const sampleOrchestrator: AgentView = {
  id: "00000000-0000-4000-8000-000000000205",
  role: "orchestrator",
  name: "orchestrator",
  repo: "",
  repoPath: "",
  branch: "",
  worktree: "/Users/me/dev/workspaces/home-lab/tasks/unify-callback",
  status: "working",
};

export const sampleTeamAgent: AgentView = {
  id: "00000000-0000-4000-8000-000000000206",
  role: "agent",
  name: "br-cluster",
  repo: "ghq/github.com/kukv/br-cluster",
  repoPath: "/Users/me/ghq/github.com/kukv/br-cluster",
  branch: "unify-callback",
  worktree: "/Users/me/dev/workspaces/home-lab/tasks/unify-callback/br-cluster",
  status: "waiting",
};

export const sampleTeamTask: TaskView = {
  id: "00000000-0000-4000-8000-000000000105",
  name: "unify-callback",
  title: "コールバックを揃える",
  workspace: "home-lab",
  solo: false,
  agents: [
    sampleOrchestrator,
    sampleTeamAgent,
    {
      id: "00000000-0000-4000-8000-000000000207",
      role: "agent",
      name: "zitadel-tf",
      repo: "ghq/github.com/kukv/zitadel-tf",
      repoPath: "/Users/me/ghq/github.com/kukv/zitadel-tf",
      branch: "unify-callback",
      worktree: "/Users/me/dev/workspaces/home-lab/tasks/unify-callback/zitadel-tf",
      status: "idle",
    },
  ],
};

// エージェントのブランチの差分。PR にできるコミットがある
export const sampleChanges: ChangesView = { files: 3, added: 120, deleted: 8, uncommitted: 0, canOpenPullRequest: true };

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

// PR が無いとき(Go はほかの項目を空にする)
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
    dir: "/Users/me/dev/workspaces/home-lab",
    repos: ["/Users/me/ghq/github.com/kukv/zitadel-tf", "/Users/me/ghq/github.com/kukv/br-cluster"],
    tasks: [sampleTask, sampleTeamTask, renovateTask],
  },
  {
    name: "task-mgmt",
    dir: "/Users/me/dev/workspaces/task-mgmt",
    repos: ["/Users/me/ghq/github.com/kukv/relaydesk"],
    tasks: [loginTask],
  },
];

// ワークスペースが 7 つ。6 つ以上なので切り替えのメニューに絞り込む欄が出て、⌘ の番号は先頭の 5 つにだけ付く。
// home-lab と task-mgmt 以外はタスクが無い
export const sampleManyWorkspaces: WorkspaceView[] = [
  ...sampleTree,
  ...["dotfiles", "blog", "infra", "sandbox", "notes"].map((name) => ({ name, dir: `/Users/me/dev/workspaces/${name}`, repos: [], tasks: [] })),
];

// リポジトリの置き場所(/Users/me/ghq と /Users/me/src)の下で見つかったもの。Go と同じく置き場所の順のあと、相対パスの順
function repoOption(root: string, rel: string, problem = ""): RepoOptionView {
  const name = rel.split("/").pop() ?? rel;
  return { path: `/Users/me/${root}/${rel}`, name, label: `${root}/${rel}`, problem };
}

export const sampleRepos: RepoOptionView[] = [
  repoOption("ghq", "github.com/kukv/br-cluster"),
  repoOption("ghq", "github.com/kukv/relaydesk"),
  repoOption("ghq", "github.com/kukv/tsumugi"),
  repoOption("ghq", "github.com/kukv/zitadel-tf"),
  // 選べないもの。理由を添えて並べる
  repoOption("src", "scratch", "origin がありません"),
  repoOption("src", "メモ", "フォルダ名に使えない文字があります"),
];

// Go と同じく古い順。プロセスが止まって無効になった許可確認とエラーのあと、再開して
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
        output: "main.tf:12:  redirect_uris = [\"https://auth.example.com/callback\"]",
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
    requestId: "req_01",
    toolName: "Bash",
    input: '{"command":"git push origin fix-zitadel-login"}',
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
    requestId: "",
    toolName: "",
    input: "",
    permission: "",
    questions: [],
    tools: [],
    ...overrides,
  };
}

// オーケストレーターの会話(Go の BuildOrchestrator の形)。あなたの指示(右)とオーケストレーターの返事(左)だけが吹き出しで、
// エージェントを作った指示、送った文、届いた報告は作業の行にまとまる。あなたがエージェントに書いたことの写しは出ない
export const sampleOrchestratorTimeline: ItemView[] = [
  item({
    at: "2026-12-21T10:00:00Z",
    role: "user",
    text: "br-cluster と zitadel-tf のコールバックを /auth/callback に揃えて",
    outgoing: true,
    failure: "",
  }),
  item({ at: "2026-12-21T10:00:20Z", role: "assistant", text: "リポごとにエージェントを作って進めます。" }),
  item({
    kind: "work",
    at: "2026-12-21T10:00:30Z",
    tools: [
      {
        id: "toolu_11",
        name: "mcp__plugin_tsumugi_ws__ws_spawn",
        label: "エージェントを作る",
        input: '{"repo":"br-cluster","instruction":"目的: コールバックを /auth/callback に揃える"}',
        output: "br-cluster",
        isError: false,
        done: true,
        peer: "br-cluster",
        text: "目的: コールバックを /auth/callback に揃える",
      },
      {
        id: "toolu_12",
        name: "mcp__plugin_tsumugi_ws__ws_spawn",
        label: "エージェントを作る",
        input: '{"repo":"zitadel-tf","instruction":"目的: コールバックを /auth/callback に揃える"}',
        output: "zitadel-tf",
        isError: false,
        done: true,
        peer: "zitadel-tf",
        text: "目的: コールバックを /auth/callback に揃える",
      },
      {
        id: "toolu_13",
        name: "mcp__plugin_tsumugi_ws__ws_msg",
        label: "メッセージを送る",
        input: '{"to":"br-cluster","text":"ingress のコールバックを /auth/callback で受けるように直してください。"}',
        output: "br-cluster に送りました",
        isError: false,
        done: true,
        peer: "br-cluster",
        text: "ingress のコールバックを /auth/callback で受けるように直してください。",
      },
      {
        id: "received:7",
        name: "tsumugi:received",
        label: "メッセージが届く",
        input: "",
        output: "",
        isError: false,
        done: true,
        peer: "br-cluster",
        text: "【やったこと】ingress を直しました。\nkustomize build も通っています。",
      },
    ],
  }),
  item({
    at: "2026-12-21T10:07:30Z",
    role: "assistant",
    text: [
      "br-cluster から報告が届きました。zitadel-tf の報告を待っています。",
      "",
      "| リポ | 状態 | 変えたもの |",
      "|---|---|---|",
      "| br-cluster | 済み | `ingress.yaml` のコールバック |",
      "| zitadel-tf | 作業中 | - |",
      "",
      "**決めてほしいこと**: なし。詳しくは [PR #12](https://github.com/bright-room/br-cluster/pull/12) を見てください。",
    ].join("\n"),
  }),
];

// オーケストレーターのいるタスクのエージェント(br-cluster)の会話。オーケストレーターの指示とあなたの発言(右)、
// エージェントの作業と、ws_msg で送った報告(左)
export const sampleTeamAgentTimeline: ItemView[] = [
  item({
    at: "2026-12-21T10:01:00Z",
    role: "user",
    from: "orchestrator",
    text: "ingress のコールバックを /auth/callback で受けるように直してください。",
    outgoing: true,
    failure: "",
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
    to: "orchestrator",
    text: "直しました。kustomize build も通っています。",
  }),
  // エージェント同士では送れないので、アプリが断った ws_msg
  item({
    at: "2026-12-21T10:06:10Z",
    role: "assistant",
    to: "zitadel-tf",
    text: "そちらも /auth/callback に合わせてください。",
    failure: "入力が正しくありません: エージェントが送れる宛先は orchestrator だけです",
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

// ソロのタスクにオーケストレーターが付いたとき、既存のエージェントの会話に出る、アプリからの知らせ(from が "@tsumugi")。
// 本文は Go の noticeText(internal/app/orchestration/handoff.go)と同じにする
export const sampleNoticeTimeline: ItemView[] = [
  item({ at: "2026-12-21T10:00:00Z", role: "user", text: "redirect_uris を直して", outgoing: true }),
  item({
    at: "2026-12-21T10:05:00Z",
    role: "user",
    from: "@tsumugi",
    text:
      "このタスクにオーケストレーターが付きました。これからの指示はオーケストレーターから届きます。" +
      "報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。今の作業は、そのまま続けてください。",
  }),
];

// 前の会話の記録が消えていて、新しい会話で始め直したとき。アプリから利用者への知らせ(from が "@tsumugi:user")。
// 本文は Go の timeline.SessionRestarted と同じにする
export const sampleRestartedTimeline: ItemView[] = [
  item({ at: "2026-12-21T10:00:00Z", role: "user", text: "先月の続きをお願い", outgoing: true }),
  item({
    at: "2026-12-21T10:00:01Z",
    role: "user",
    from: "@tsumugi:user",
    text: "前の会話の記録が Claude Code から消えていたので、これまでのやり取りの要約を渡して、新しい会話で続けます。",
  }),
];

// 昇格したオーケストレーターの会話の最初。アプリが渡した引き継ぎは作業の行になる(peer は空、text は引き継ぎの本文)
export const sampleHandoffTool: ToolView = {
  id: "handoff:1",
  name: "tsumugi:handoff",
  label: "引き継ぎ",
  input: "",
  output: "",
  isError: false,
  done: true,
  peer: "",
  text: "このタスクは zitadel-tf のエージェントが作業していました。\n\n## これまでの会話\n- redirect_uris に末尾スラッシュ付きの URL を足す依頼",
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
    agent: "zitadel-tf",
    worktree: "/Users/me/dev/workspaces/home-lab/tasks/fix-zitadel-login/zitadel-tf",
    uncommitted: ["main.tf", "variables.tf"],
    unpushed: 2,
  },
];

export const sampleSettings: SettingsView = {
  terminalCommand: "open -a Terminal {script}",
  defaultTerminalCommand: "open -a Terminal {script}",
  repoRoots: ["/Users/me/ghq", "/Users/me/src"],
  workspaceRoot: "/Users/me/dev/workspaces",
  ready: true,
};

// 置き場所がまだ決まっていない(初回の設定画面を出す)
export const sampleUnreadySettings: SettingsView = { ...sampleSettings, repoRoots: [], workspaceRoot: "", ready: false };

// main.go が起動時に集める警告と同じ形の文
export const sampleWarnings: string[] = ["動作を確認した Claude Code は 2.1.353 です（いまは 2.1.400）。動きが違うかもしれません。"];

// 終わっていない作業(helm template を実行中)で終わる時系列。右の欄の作業中の枚で使う
export const sampleRunningTimeline: ItemView[] = [
  item({ at: "2026-12-21T11:00:00Z", role: "user", text: "chart を確かめて", outgoing: true }),
  item({
    kind: "work",
    at: "2026-12-21T11:00:05Z",
    tools: [
      {
        id: "toolu_31",
        name: "Read",
        label: "Read",
        input: '{"file_path":"Chart.yaml"}',
        output: "",
        isError: false,
        done: true,
        peer: "",
        text: "",
      },
      {
        id: "toolu_32",
        name: "Bash",
        label: "helm template",
        input: '{"command":"helm template ."}',
        output: "",
        isError: false,
        done: false,
        peer: "",
        text: "",
      },
    ],
  }),
];

// sampleTask(ソロ)にオーケストレーターを付けたあと。Go と同じくオーケストレーターが先頭で、今のエージェントはそのまま配下に入る
export const samplePromotedTask: TaskView = {
  ...sampleTask,
  solo: false,
  agents: [
    {
      id: "00000000-0000-4000-8000-000000000208",
      role: "orchestrator",
      name: "orchestrator",
      repo: "",
      repoPath: "",
      branch: "",
      worktree: "/Users/me/dev/workspaces/home-lab/tasks/fix-zitadel-login",
      status: "working",
    },
    sampleAgent,
  ],
};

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
