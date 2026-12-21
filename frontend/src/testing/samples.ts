import type {
  AgentView,
  BlockerView,
  ItemView,
  SettingsView,
  TaskView,
  WorkspaceView,
} from "../api/client";

// テストと Story で使うサンプルデータ。ID は互いに参照が合うようにそろえる。

export const sampleAgent: AgentView = {
  id: "00000000-0000-4000-8000-000000000201",
  role: "agent",
  name: "zitadel-tf",
  repo: "github.com/kukv/zitadel-tf",
  branch: "fix-zitadel-login",
  worktree: "/Users/me/dev/workspaces/home-lab/tasks/fix-zitadel-login/zitadel-tf",
  status: "waiting",
};

export const sampleTask: TaskView = {
  id: "00000000-0000-4000-8000-000000000101",
  name: "fix-zitadel-login",
  workspace: "home-lab",
  solo: true,
  agents: [sampleAgent],
};

// リポを 2 つ選んで作ったタスク。作った直後はオーケストレーターだけで、エージェントはその依頼で増える
export const sampleOrchestratedTask: TaskView = {
  id: "00000000-0000-4000-8000-000000000104",
  name: "unify-login",
  workspace: "home-lab",
  solo: false,
  agents: [
    {
      id: "00000000-0000-4000-8000-000000000204",
      role: "orchestrator",
      name: "orchestrator",
      repo: "",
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
  workspace: "home-lab",
  solo: true,
  agents: [
    {
      id: "00000000-0000-4000-8000-000000000202",
      role: "agent",
      name: "br-cluster",
      repo: "github.com/kukv/br-cluster",
      branch: "add-renovate",
      worktree: "/Users/me/dev/workspaces/home-lab/tasks/add-renovate/br-cluster",
      status: "working",
    },
  ],
};

const loginTask: TaskView = {
  id: "00000000-0000-4000-8000-000000000103",
  name: "feat/login",
  workspace: "task-mgmt",
  solo: true,
  agents: [
    {
      id: "00000000-0000-4000-8000-000000000203",
      role: "agent",
      name: "relaydesk",
      repo: "github.com/kukv/relaydesk",
      branch: "feat/login",
      worktree: "/Users/me/dev/workspaces/task-mgmt/tasks/feat-login/relaydesk",
      status: "stopped",
    },
  ],
};

export const sampleTree: WorkspaceView[] = [
  {
    name: "home-lab",
    repos: ["github.com/kukv/zitadel-tf", "github.com/kukv/br-cluster"],
    tasks: [sampleTask, renovateTask],
  },
  {
    name: "task-mgmt",
    repos: ["github.com/kukv/relaydesk"],
    tasks: [loginTask],
  },
];

export const sampleGhqRepos: string[] = [
  "github.com/kukv/br-cluster",
  "github.com/kukv/relaydesk",
  "github.com/kukv/tsumugi",
  "github.com/kukv/zitadel-tf",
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
    requestId: "",
    toolName: "",
    input: "",
    permission: "",
    questions: [],
    tools: [
      {
        id: "toolu_01",
        name: "Bash",
        input: '{"command":"rg redirect_uris"}',
        output: "main.tf:12:  redirect_uris = [\"https://auth.example.com/callback\"]",
        isError: false,
        done: true,
      },
      {
        id: "toolu_02",
        name: "Edit",
        input: '{"file_path":"main.tf"}',
        output: "",
        isError: false,
        done: true,
      },
    ],
  },
  {
    kind: "message",
    at: "2026-12-20T10:01:00Z",
    role: "assistant",
    text: "main.tf の redirect_uris に足しました。push してよいですか?",
    from: "",
    to: "",
    outgoing: false,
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
    requestId: "req_01",
    toolName: "Bash",
    input: '{"command":"git push origin fix-zitadel-login"}',
    permission: "pending",
    questions: [],
    tools: [],
  },
];

// エージェントからの質問(AskUserQuestion)。返事待ち
export const sampleQuestion: ItemView = {
  kind: "question",
  at: "2026-12-20T10:01:20Z",
  role: "",
  text: "",
  from: "",
  to: "",
  outgoing: false,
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
};

// main.go が起動時に集める警告と同じ形の文
export const sampleWarnings: string[] = ["動作を確認した Claude Code は 2.1.353 です（いまは 2.1.400）。動きが違うかもしれません。"];
