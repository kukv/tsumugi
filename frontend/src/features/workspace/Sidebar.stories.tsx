import type { Meta, StoryObj } from "@storybook/react-vite";
import { sampleManyWorkspaces, sampleOrchestrator, sampleTeamTask, sampleTree } from "../../testing/samples";
import { Sidebar } from "./Sidebar";

const meta: Meta<typeof Sidebar> = {
  title: "features/Sidebar",
  component: Sidebar,
  args: {
    workspaces: sampleTree,
    recent: ["home-lab", "task-mgmt"],
    selectedWorkspace: "home-lab",
    selectedTaskId: sampleTeamTask.id,
    selectedAgentId: sampleOrchestrator.id,
    onSelectWorkspace: () => {},
    onSelect: () => {},
    onNewTask: () => {},
    onNewWorkspace: () => {},
    onOpenSwitcher: () => {},
    onCloseWorkspace: () => {},
    onSettings: () => {},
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

export const ワークスペースが7つ: Story = { args: { workspaces: sampleManyWorkspaces, recent: [] } };

export const タスク0件: Story = {
  args: { workspaces: [{ name: "home-lab", repos: [], tasks: [] }], selectedTaskId: null, selectedAgentId: null },
};

// ツリーを読み込み中(または失敗)。空の表示は出さず、下の帯の「設定」は押せる
export const 読み込み中: Story = {
  args: { workspaces: [], ready: false, selectedWorkspace: null, selectedTaskId: null, selectedAgentId: null },
};

export const ワークスペース0件: Story = {
  args: { workspaces: [], selectedWorkspace: null, selectedTaskId: null, selectedAgentId: null },
};
