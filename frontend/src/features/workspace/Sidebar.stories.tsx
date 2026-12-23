import type { Meta, StoryObj } from "@storybook/react-vite";
import { sampleOrchestrator, sampleTask, sampleTeamAgent, sampleTeamTask, sampleTree } from "../../testing/samples";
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
    selectedAgentId: sampleOrchestrator.id,
    onSelect: () => {},
    onSettings: () => {},
    onRename: () => {},
    onAddAgent: () => {},
    onClose: () => {},
  },
  decorators: [
    (Story) => (
      <div className="flex h-svh">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof Sidebar>;

export const 通常: Story = {};

export const エージェントを選んでいる: Story = { args: { selectedAgentId: sampleTeamAgent.id } };

const statuses = ["starting", "working", "waiting", "idle", "stopped", "terminal"];

// 状態ごとの印と文言。上はソロ、下はオーケストレーターのいるタスク
export const 状態の一覧: Story = {
  args: {
    ...nothingSelected,
    workspace: {
      ...sampleTree[0],
      tasks: [
        ...statuses.map((status) => ({
          ...sampleTask,
          id: `solo-${status}`,
          title: `solo-${status}`,
          agents: [{ ...sampleTask.agents[0], status }],
        })),
        ...statuses.map((status) => ({
          ...sampleTeamTask,
          id: `team-${status}`,
          title: `team-${status}-とても長い名前は途中で切る`,
          agents: [{ ...sampleOrchestrator, status }],
        })),
      ],
    },
  },
};

export const タスク0件: Story = { args: { ...nothingSelected, workspace: { name: "home-lab", dir: "/Users/me/dev/workspaces/home-lab", repos: [], tasks: [] } } };

// ツリーを読み込み中(または失敗)。「設定」は押せる
export const 読み込み中: Story = { args: { ...nothingSelected, workspace: null, ready: false } };
