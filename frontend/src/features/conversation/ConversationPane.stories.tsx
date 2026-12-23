import type { Meta, StoryObj } from "@storybook/react-vite";
import { createRef } from "react";
import { failing, pending } from "../../testing/fakeApi";
import { sampleAgent, sampleNoticeTimeline, sampleOrchestrator, sampleRestartedTimeline, sampleTeamAgent } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { ConversationPane } from "./ConversationPane";
import { createDrafts } from "./drafts";

const meta: Meta<typeof ConversationPane> = {
  title: "features/ConversationPane",
  component: ConversationPane,
  args: { agent: sampleAgent, drafts: createDrafts(), composerRef: createRef<HTMLTextAreaElement>() },
  decorators: [
    (Story) => (
      <div className="flex h-svh flex-col bg-surface">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof ConversationPane>;

// 無効になった許可確認とエラーのあと、メッセージ、たたんだ作業、返事待ちの許可確認
export const 通常: Story = { decorators: [withApi()] };

// あなたの指示は右、オーケストレーターの返事は左。エージェントとのやり取りは作業の行にまとまる
export const オーケストレーターの会話: Story = {
  args: { agent: sampleOrchestrator },
  decorators: [withApi()],
};

// オーケストレーターの指示とあなたの発言は右、エージェントの作業と報告は左
export const オーケストレーターのいるタスクのエージェント: Story = {
  args: { agent: sampleTeamAgent },
  decorators: [withApi()],
};

// アプリからの知らせ(オーケストレーターが付いた)は、吹き出しでなく案内で出る
export const アプリからの知らせ: Story = {
  decorators: [withApi({ timeline: async () => sampleNoticeTimeline })],
};

export const 会話を始め直した: Story = {
  decorators: [withApi({ timeline: async () => sampleRestartedTimeline })],
};

export const 空: Story = {
  args: { agent: { ...sampleAgent, status: "idle" } },
  decorators: [withApi({ timeline: async () => [] })],
};

export const 読み込み中: Story = { decorators: [withApi({ timeline: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ timeline: failing })] };

// 入力欄の代わりに、戻し方と「アプリに戻す」が出る
export const ターミナルで操作中: Story = {
  args: { agent: { ...sampleAgent, status: "terminal" } },
  decorators: [withApi()],
};
