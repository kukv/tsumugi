import type { Meta, StoryObj } from "@storybook/react-vite";
import { createRef } from "react";
import { userEvent, within } from "storybook/test";
import { failing, pending } from "../../testing/fakeApi";
import {
  sampleAgent,
  sampleNoticeTimeline,
  sampleLead,
  sampleAttachmentItem,
  sampleClearedTimeline,
  sampleCompactedTimeline,
  sampleAutoPickedTimeline,
  sampleRestartedTimeline,
  sampleRewritableTimeline,
  sampleTask,
  sampleTeamAgent,
  sampleViaTimeline,
} from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { ConversationPane } from "./ConversationPane";
import { createDrafts } from "./drafts";

const meta: Meta<typeof ConversationPane> = {
  title: "features/ConversationPane",
  component: ConversationPane,
  args: { agent: sampleAgent, task: sampleTask, drafts: createDrafts(), composerRef: createRef<HTMLTextAreaElement>() },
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

// あなたの指示は右、リードの返事は左。エージェントとのやり取りは作業の行にまとまる
export const リードの会話: Story = {
  args: { agent: sampleLead },
  decorators: [withApi()],
};

// リードの指示とあなたの発言は右、エージェントの作業と報告は左
export const リードのいるタスクのエージェント: Story = {
  args: { agent: sampleTeamAgent },
  decorators: [withApi()],
};

// アプリからの知らせ(リードが付いた)は、吹き出しでなく案内で出る
export const アプリからの知らせ: Story = {
  decorators: [withApi({ timeline: async () => sampleNoticeTimeline })],
};

export const 別のPCから届いた文: Story = {
  decorators: [withApi({ timeline: async () => sampleViaTimeline })],
};

export const 会話を始め直した: Story = {
  decorators: [withApi({ timeline: async () => sampleRestartedTimeline })],
};

// エージェントの AI を自動で選んだことの知らせ
export const 自動で選んだAIの知らせ: Story = {
  args: { agent: sampleLead },
  decorators: [withApi({ timeline: async () => sampleAutoPickedTimeline })],
};

// 作業の途中で圧縮されると、作業が目印の前後に分かれる
export const 会話の圧縮: Story = {
  decorators: [withApi({ timeline: async () => sampleCompactedTimeline })],
};

// /clear のあとも、前のやり取りは残る
export const 会話のクリア: Story = {
  decorators: [withApi({ timeline: async () => sampleClearedTimeline })],
};

// 書き直せる発言には、触れるかフォーカスを置くと、吹き出しの左に「編集」が出る
export const 発言の編集ボタン: Story = {
  decorators: [withApi({ timeline: async () => sampleRewritableTimeline })],
  play: async ({ canvasElement }) => {
    (await within(canvasElement).findAllByRole("button", { name: "編集" }))[0].focus();
  },
};

export const 発言の編集中: Story = {
  decorators: [withApi({ timeline: async () => sampleRewritableTimeline })],
  play: async ({ canvasElement }) => {
    await userEvent.click((await within(canvasElement).findAllByRole("button", { name: "編集" }))[1]);
  },
};

// 画像は縮小表示、ほかは名前
export const 添付のある発言: Story = {
  decorators: [withApi({ timeline: async () => [sampleAttachmentItem] })],
};

export const 空: Story = {
  args: { agent: { ...sampleAgent, status: "idle" } },
  decorators: [withApi({ timeline: async () => [] })],
};

export const 読み込み中: Story = { decorators: [withApi({ timeline: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ timeline: failing })] };
