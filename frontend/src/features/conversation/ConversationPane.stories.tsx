import type { Meta, StoryObj } from "@storybook/react-vite";
import { failing, pending } from "../../testing/fakeApi";
import { sampleAgent, sampleTask } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { ConversationPane } from "./ConversationPane";

const meta: Meta<typeof ConversationPane> = {
  title: "features/ConversationPane",
  component: ConversationPane,
  args: { task: sampleTask, agent: sampleAgent, onCloseTask: () => {} },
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

export const 空: Story = {
  args: { agent: { ...sampleAgent, status: "idle" } },
  decorators: [withApi({ timeline: async () => [] })],
};

export const 読み込み中: Story = { decorators: [withApi({ timeline: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ timeline: failing })] };

// 入力欄は無効で、「アプリに戻す」を出す
export const ターミナルで操作中: Story = {
  args: { agent: { ...sampleAgent, status: "terminal" } },
  decorators: [withApi()],
};
