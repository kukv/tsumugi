import type { Meta, StoryObj } from "@storybook/react-vite";
import type { TaskView } from "../../api/client";
import { failing } from "../../testing/fakeApi";
import {
  sampleOrchestratedTask,
  sampleOrchestrator,
  sampleQuestion,
  sampleRunningTimeline,
  sampleTeamAgent,
  sampleTeamTask,
} from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { AgentsPanel } from "./AgentsPanel";

const meta: Meta<typeof AgentsPanel> = {
  title: "features/AgentsPanel",
  component: AgentsPanel,
  args: { task: sampleTeamTask, currentAgentId: sampleOrchestrator.id, onOpen: () => {} },
  decorators: [
    (Story) => (
      <div className="flex h-svh bg-ground p-1.5">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof AgentsPanel>;

// 返事待ちの枚が先頭。許可確認を待っていて「拒否」「許可」が出る
export const 通常: Story = { decorators: [withApi()] };

// オーケストレーターだけで、エージェントがまだいない
export const 空: Story = { args: { task: sampleOrchestratedTask }, decorators: [withApi()] };

// 開いている会話の枚は強め、許可と質問は出さない
export const 開いている会話: Story = { args: { currentAgentId: sampleTeamAgent.id }, decorators: [withApi()] };

// エージェントの会話を見ていて、指揮が返事を待っている
export const 指揮が返事待ち: Story = {
  args: {
    currentAgentId: sampleTeamAgent.id,
    task: {
      ...sampleTeamTask,
      agents: sampleTeamTask.agents.map((a) => (a.role === "orchestrator" ? { ...a, status: "waiting" } : a)),
    } satisfies TaskView,
  },
  decorators: [withApi()],
};

// 質問を待っている枚。質問の頭を出し、枚を押すと会話へ移る
export const 質問待ち: Story = {
  decorators: [withApi({ timeline: async () => [sampleQuestion] })],
};

// いま動いている作業の名前を 1 行出す
export const 作業中: Story = {
  args: {
    task: {
      ...sampleTeamTask,
      agents: sampleTeamTask.agents.map((a) => (a.id === sampleTeamAgent.id ? { ...a, status: "working" } : a)),
    } satisfies TaskView,
  },
  decorators: [withApi({ timeline: async () => sampleRunningTimeline })],
};

// 時系列が読めなくても、枚の名前と状態は出す
export const 読み込み失敗: Story = { decorators: [withApi({ timeline: failing })] };
