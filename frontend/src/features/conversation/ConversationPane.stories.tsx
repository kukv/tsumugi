import type { Meta, StoryObj } from "@storybook/react-vite";
import { failing, pending } from "../../testing/fakeApi";
import { sampleAgent, sampleOrchestrator, sampleTeamAgent } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { ConversationPane } from "./ConversationPane";

const meta: Meta<typeof ConversationPane> = {
  title: "features/ConversationPane",
  component: ConversationPane,
  args: { agent: sampleAgent },
  decorators: [
    (Story) => (
      <div className="flex h-svh flex-col">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof ConversationPane>;

// 無効になった許可確認とエラーのあと、メッセージ、たたんだ作業、返事待ちの許可確認
export const 通常: Story = { decorators: [withApi()] };

// あなたの指示とエージェントに書いたことの知らせは右、オーケストレーターの返事と指示、エージェントの報告は左
export const オーケストレーターの会話: Story = {
  args: { agent: sampleOrchestrator },
  decorators: [withApi()],
};

// オーケストレーターの指示とあなたの発言は右、エージェントの作業と報告は左
export const オーケストレーターのいるタスクのエージェント: Story = {
  args: { agent: sampleTeamAgent },
  decorators: [withApi()],
};

export const 空: Story = {
  args: { agent: { ...sampleAgent, status: "idle" } },
  decorators: [withApi({ timeline: async () => [] })],
};

export const 読み込み中: Story = { decorators: [withApi({ timeline: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ timeline: failing })] };

// 入力欄は無効(「アプリに戻す」は見出しに出る。app/TitleBar で見る)
export const ターミナルで操作中: Story = {
  args: { agent: { ...sampleAgent, status: "terminal" } },
  decorators: [withApi()],
};
