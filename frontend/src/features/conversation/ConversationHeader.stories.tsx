import type { Meta, StoryObj } from "@storybook/react-vite";
import { sampleAgent, sampleOrchestrator, sampleTask, sampleTeamAgent, sampleTeamTask } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { ConversationHeader } from "./ConversationHeader";

const meta: Meta<typeof ConversationHeader> = {
  title: "features/ConversationHeader",
  component: ConversationHeader,
  args: {
    task: sampleTask,
    agent: sampleAgent,
    renaming: false,
    onRenameEnd: () => {},
    composerRef: { current: null },
    onRename: () => {},
    onAddAgent: () => {},
    onClose: () => {},
  },
  decorators: [
    // 帯の高さと余白は、本番では Shell が決める
    (Story) => (
      <div className="flex h-11 items-center border-b border-line bg-surface pr-2 pl-5">
        <Story />
      </div>
    ),
    withApi(),
  ],
};
export default meta;

type Story = StoryObj<typeof ConversationHeader>;

export const 通常: Story = {};

export const オーケストレーターの会話: Story = { args: { task: sampleTeamTask, agent: sampleOrchestrator } };

export const オーケストレーターのいるタスクのエージェント: Story = {
  args: { task: sampleTeamTask, agent: sampleTeamAgent },
};

export const 名前を変えている: Story = { args: { renaming: true } };

// 「ターミナルで開く」が無い
export const ターミナルで操作中: Story = { args: { agent: { ...sampleAgent, status: "terminal" } } };

// 名前と相手を、それぞれ途中で切る
export const 長い名前: Story = {
  args: {
    task: { ...sampleTeamTask, title: "ログインのコールバックを新しい URL に揃えて、古い URL を全部のリポジトリから消す" },
    agent: { ...sampleTeamAgent, name: "kukv-br-cluster-with-a-long-name" },
  },
  decorators: [
    (Story) => (
      <div className="flex w-[480px] min-w-0">
        <Story />
      </div>
    ),
  ],
};
