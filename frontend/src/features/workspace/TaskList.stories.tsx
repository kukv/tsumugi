import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ComponentProps } from "react";
import { userEvent, within } from "storybook/test";
import type { AgentStatus } from "../../api/client";
import {
  cleanRemains,
  sampleActiveRemote,
  sampleLead,
  sampleManyWorkspaces,
  sampleRemoteTask,
  sampleTask,
  sampleTeamAgent,
  sampleTeamTask,
  sampleTree,
} from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { TaskList } from "./TaskList";

const works = async () => [
  { agentId: sampleLead.id, text: "許可待ち: Bash terraform plan", detail: "terraform plan" },
  { agentId: sampleTeamAgent.id, text: "Bash: bun test auth", detail: "bun test auth" },
  { agentId: sampleTask.agents[0].id, text: "回答待ち", detail: "" },
];
const planUsage = async () => [
  {
    ai: "claude" as const,
    windows: [
      { name: "5h", percent: 42, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString() },
      { name: "週", percent: 63, resetsAt: new Date(Date.now() + 72 * 3_600_000).toISOString() },
    ],
    takenAt: new Date().toISOString(),
  },
];

const meta: Meta<typeof TaskList> = {
  title: "features/TaskList",
  component: TaskList,
  args: {
    workspaces: sampleTree,
    ready: true,
    currentWorkspace: "home-lab",
    selectedTaskId: sampleTeamTask.id,
    selectedAgentId: sampleLead.id,
    doneTaskIds: [],
    selectedRemote: null,
    remote: false,
    revealSeq: 0,
    visible: true,
    headerStart: 30,
    onPickWorkspace: () => {},
    onNewTask: () => {},
    onNewWorkspace: () => {},
    onSelect: () => {},
    onSelectRemote: () => {},
    onRestore: () => {},
    onOpenDialog: () => {},
    onOpenSettings: () => {},
    onRename: () => {},
    onArchive: () => {},
    onClose: () => {},
    onMove: () => {},
    onNewGroup: () => {},
    groupsOf: () => sampleTree[0].groups,
    onCloseAgent: () => {},
    onReopenAgent: () => {},
    onDeleteAgents: () => {},
  },
  decorators: [
    // 本物は Shell が nav に入れ、開閉と新しいタスクのボタンを上端に重ねる
    (Story) => (
      <div className="flex h-svh">
        <nav className="flex w-[300px] flex-col">
          <Story />
        </nav>
      </div>
    ),
    withApi({ currentWorks: works, planUsage }),
  ],
};
export default meta;

type Story = StoryObj<typeof TaskList>;

export const 通常: Story = {};

// グループあり・なし、動いているエージェント、長い名前、3 つ以上のワークスペースが 1 枚に収まる
export const 階層: Story = {
  args: {
    workspaces: [
      {
        ...sampleTree[0],
        tasks: [sampleTask, { ...sampleTeamTask, title: "とても長い名前のタスクは途中で切って、触れると全体が分かる" }],
      },
      sampleTree[1],
      { ...sampleManyWorkspaces[2], title: "とても長い名前のワークスペースは途中で切る" },
    ],
  },
};

export const ワークスペースが多い: Story = { args: { workspaces: sampleManyWorkspaces } };

export const たたんでいる: Story = {
  args: { doneTaskIds: [sampleTask.id] },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "home-lab の開閉" }));
  },
};

const statuses: (AgentStatus | "done")[] = ["starting", "working", "waiting", "done", "idle", "stopped"];
// 完了は画面が付ける。エージェントの状態としては待機中
const agentStatusOf = (status: AgentStatus | "done") => (status === "done" ? "idle" : status);

export const 状態の一覧: Story = {
  args: {
    selectedTaskId: null,
    selectedAgentId: null,
    doneTaskIds: ["solo-done", "team-done"],
    workspaces: [
      {
        ...sampleTree[0],
        groups: [],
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
    ],
  },
};

const closedTask = {
  ...sampleTeamTask,
  agents: sampleTeamTask.agents.map((a) =>
    a.name === "warden-tf" ? { ...a, status: "stopped" as const, closed: true } : a,
  ),
};

export const クローズ済みに変更が残っている: Story = {
  args: { workspaces: [{ ...sampleTree[0], tasks: [closedTask] }] },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "クローズ済み 1" }));
  },
  decorators: [
    withApi({
      checkDeleteAgents: async (ids) =>
        ids.map((id) => ({ ...cleanRemains(id), uncommitted: ["main.tf"], disposable: false })),
    }),
  ],
};

export const アーカイブ済みあり: Story = {
  args: {
    workspaces: [{ ...sampleTree[0], archivedTasks: [{ ...sampleTask, id: "archived", title: "add-metrics" }] }],
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "アーカイブ済み 1" }));
  },
};

export const 相手のPCのタスクあり: Story = {
  args: { remote: true },
  decorators: [
    withApi({
      remoteStatus: async () => sampleActiveRemote,
      remoteTasks: async () => [{ title: "仕事用", tasks: [sampleRemoteTask] }],
    }),
  ],
};

export const タスク0件: Story = {
  args: { workspaces: [{ ...sampleTree[0], groups: [], tasks: [] }], selectedTaskId: null, selectedAgentId: null },
};

// ツリーを読み込み中(または失敗)
export const 読み込み中: Story = {
  args: {
    workspaces: [],
    ready: false,
    currentWorkspace: null,
    selectedTaskId: null,
    selectedAgentId: null,
  } satisfies Partial<ComponentProps<typeof TaskList>>,
};

export const 対応待ちを出している: Story = { args: { waiting: <p className="m-0 px-2">対応待ちの一覧</p> } };
