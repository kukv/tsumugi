import type { Meta, StoryObj } from "@storybook/react-vite";
import { failing, pending } from "../../testing/fakeApi";
import { sampleAgent, sampleOrchestrator, sampleTeamAgent } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { WorkspaceTree } from "./WorkspaceTree";

const meta: Meta<typeof WorkspaceTree> = {
  title: "features/WorkspaceTree",
  component: WorkspaceTree,
  args: {
    selectedAgentId: sampleAgent.id,
    onSelect: () => {},
    onAddAgent: () => {},
    onNewTask: () => {},
    onNewWorkspace: () => {},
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

type Story = StoryObj<typeof WorkspaceTree>;

// ソロのタスクと、オーケストレーターのいるタスク(先頭にオーケストレーターの行)が並ぶ。
// ソロのタスクの行にマウスを乗せると、右端に「エージェントを追加」の「＋」が出る
export const 通常: Story = { decorators: [withApi()] };

// タスクを押したときに選ばれる行
export const オーケストレーターを選んだ: Story = {
  args: { selectedAgentId: sampleOrchestrator.id },
  decorators: [withApi()],
};

export const オーケストレーターのいるタスクのエージェントを選んだ: Story = {
  args: { selectedAgentId: sampleTeamAgent.id },
  decorators: [withApi()],
};

export const 空: Story = { decorators: [withApi({ tree: async () => [] })] };

export const 読み込み中: Story = { decorators: [withApi({ tree: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ tree: failing })] };
