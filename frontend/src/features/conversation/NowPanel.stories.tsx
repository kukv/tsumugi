import type { Meta, StoryObj } from "@storybook/react-vite";
import type { TaskView } from "../../api/client";
import { failing } from "../../testing/fakeApi";
import { sampleOrchestrator, sampleQuestion, sampleRunningTimeline, sampleTeamAgent, sampleTeamTask } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { NowPanel } from "./NowPanel";

const meta: Meta<typeof NowPanel> = {
  title: "features/NowPanel",
  component: NowPanel,
  args: { task: sampleTeamTask, currentAgentId: sampleOrchestrator.id, onOpen: () => {} },
  decorators: [
    (Story) => (
      <div className="flex h-svh bg-ground p-2">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof NowPanel>;

// 返事待ちの枚が先頭。許可確認を待っていて「許可」「拒否」「会話へ」が出る
export const 通常: Story = { decorators: [withApi()] };

// 質問を待っている枚。質問の頭と「会話へ」だけを出す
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
export const 時系列の読み込み失敗: Story = { decorators: [withApi({ timeline: failing })] };
