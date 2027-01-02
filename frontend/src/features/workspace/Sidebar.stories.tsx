import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import type { AgentStatus } from "../../api/client";
import {
  cleanRemains,
  sampleActiveRemote,
  sampleLead,
  sampleTask,
  sampleTeamAgent,
  sampleTeamTask,
  sampleTree,
} from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { Sidebar } from "./Sidebar";

const nothingSelected = { selectedTaskId: null, selectedAgentId: null };

const meta: Meta<typeof Sidebar> = {
  title: "features/Sidebar",
  component: Sidebar,
  args: {
    workspace: sampleTree[0],
    ready: true,
    // 本物は Shell が渡す(app/Shell と features/WorkspaceMenu の Story で見る)
    switcher: <p className="m-0 flex h-10 items-center px-2 text-sm font-semibold">home-lab</p>,
    selectedTaskId: sampleTeamTask.id,
    selectedAgentId: sampleLead.id,
    doneTaskIds: [],
    onSelect: () => {},
    selectedRemote: null,
    onSelectRemote: () => {},
    onSettings: () => {},
    onRename: () => {},
    onArchive: () => {},
    onMove: () => {},
    onNewGroup: () => {},
    groupsOf: () => [],
    onClose: () => {},
    onRestore: () => {},
    onCloseAgent: () => {},
    onReopenAgent: () => {},
    onDeleteAgents: () => {},
  },
  decorators: [
    (Story) => (
      <div className="flex h-svh">
        <Story />
      </div>
    ),
    // プランの使用率の段(PlanUsage)が読む
    withApi({
      planUsage: async () => [
        {
          ai: "claude",
          windows: [
            { name: "5h", percent: 42, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString() },
            { name: "週", percent: 63, resetsAt: new Date(Date.now() + 72 * 3_600_000).toISOString() },
          ],
          takenAt: new Date().toISOString(),
        },
      ],
    }),
  ],
};
export default meta;

type Story = StoryObj<typeof Sidebar>;

export const 通常: Story = {};

export const エージェントを選んでいる: Story = { args: { selectedAgentId: sampleTeamAgent.id } };

const statuses: (AgentStatus | "done")[] = ["starting", "working", "waiting", "done", "idle", "stopped"];
// 完了は画面が付ける。エージェントの状態としては待機中
const agentStatusOf = (status: AgentStatus | "done") => (status === "done" ? "idle" : status);

// 状態ごとの印と文言。上はソロ、下はリードのいるタスク
export const 状態の一覧: Story = {
  args: {
    ...nothingSelected,
    doneTaskIds: ["solo-done", "team-done"],
    workspace: {
      ...sampleTree[0],
      tasks: [
        ...statuses.map((status) => ({
          ...sampleTask,
          id: `solo-${status}`,
          title: `solo-${status}`,
          agents: [{ ...sampleTask.agents[0], status: agentStatusOf(status) }],
        })),
        ...statuses.map((status) => ({
          ...sampleTeamTask,
          id: `team-${status}`,
          title: `team-${status}-とても長い名前は途中で切る`,
          agents: [{ ...sampleLead, status: agentStatusOf(status) }],
        })),
      ],
    },
  },
};

// 表示名の右に worktree の名前をいつも出す。長い表示名は途中で切る。表示名の無いエージェントは名前だけ
export const エージェントの表示名: Story = {
  args: {
    workspace: {
      ...sampleTree[0],
      tasks: [
        {
          ...sampleTeamTask,
          agents: [
            sampleLead,
            { ...sampleTeamAgent, id: "titled", name: "tsumugi", title: "通知の文言を修正", status: "working" },
            { ...sampleTeamAgent, id: "long", name: "tsumugi-2", title: "サイドバーの幅を保存して次の起動で戻す" },
            { ...sampleTeamAgent, id: "untitled" },
          ],
        },
      ],
    },
  },
};

export const クローズ済みのエージェントあり: Story = {
  args: {
    selectedTaskId: sampleTeamTask.id,
    selectedAgentId: sampleLead.id,
    workspace: {
      ...sampleTree[0],
      tasks: [
        {
          ...sampleTeamTask,
          agents: sampleTeamTask.agents.map((a) =>
            a.name === "warden-tf" ? { ...a, status: "stopped", closed: true } : a,
          ),
        },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "クローズ済み 1" }));
  },
};

// 自動では削除しない、変更の残るもの
export const クローズ済みに変更が残っている: Story = {
  ...クローズ済みのエージェントあり,
  decorators: [
    withApi({
      checkDeleteAgents: async (ids) =>
        ids.map((id) => ({ ...cleanRemains(id), uncommitted: ["main.tf"], disposable: false })),
    }),
  ],
};

export const アーカイブ済みあり: Story = {
  args: { workspace: { ...sampleTree[0], archivedTasks: [{ ...sampleTask, id: "archived", title: "add-metrics" }] } },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "アーカイブ済み 1" }));
  },
};

export const タスク0件: Story = {
  args: {
    ...nothingSelected,
    workspace: {
      name: "home-lab",
      title: "home-lab",
      dir: "/Users/me/dev/workspaces/home-lab",
      repos: [],
      specReview: true,
      sandbox: true,
      groups: [],
      tasks: [],
      archivedTasks: [],
    },
  },
};

// ツリーを読み込み中(または失敗)。「設定」は押せる
export const 読み込み中: Story = { args: { ...nothingSelected, workspace: null, ready: false } };

// 「リモート接続」の行の印。つながっている相手の数で変わる
const connected = (count: number): Story => ({
  args: { onRemote: () => {} },
  decorators: [
    withApi({
      remoteStatus: async () => ({
        ...sampleActiveRemote,
        peers: Array.from({ length: count }, (_, i) => ({
          ...sampleActiveRemote.peers[0]!,
          id: `peer-${i}`,
          canListTasks: false,
        })),
      }),
    }),
  ],
});

export const 相手が1台接続中: Story = connected(1);

export const 相手が2台接続中: Story = connected(2);
