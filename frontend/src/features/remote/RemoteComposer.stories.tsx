import type { Meta, StoryObj } from "@storybook/react-vite";
import { withApi } from "../../testing/StoryProviders";
import { RemoteComposer } from "./RemoteComposer";
import { createRemoteDrafts, type SendResult } from "./remoteDrafts";

const key = JSON.stringify(["peer-1", "agent-1"]);

// 書いた文と、その送信の状態を持つ下書き
function draftsWith(text: string, result?: SendResult | "sending") {
  const drafts = createRemoteDrafts();
  drafts.write(key, text);
  if (result) drafts.start(key);
  if (result && result !== "sending") drafts.finish(key, result);
  return drafts;
}

const meta: Meta<typeof RemoteComposer> = {
  title: "features/RemoteComposer",
  component: RemoteComposer,
  args: { peerId: "peer-1", peerName: "windows-pc", agentId: "agent-1", agentLabel: "リード", drafts: draftsWith("") },
  decorators: [
    (Story) => (
      <div className="max-w-[780px] bg-surface p-6">
        <Story />
      </div>
    ),
    withApi(),
  ],
};
export default meta;

type Story = StoryObj<typeof RemoteComposer>;

export const 空: Story = {};
export const 入力中: Story = { args: { drafts: draftsWith("テストも足してください") } };
export const 送信中: Story = { args: { drafts: draftsWith("テストも足してください", "sending") } };
export const 送信済み: Story = { args: { drafts: draftsWith("テストも足してください", { kind: "sent" }) } };
export const 届いたか分からない: Story = {
  args: { drafts: draftsWith("テストも足してください", { kind: "unknown" }) },
};
export const 断られた: Story = {
  args: {
    drafts: draftsWith("テストも足してください", {
      kind: "failed",
      message: "いまの状態ではできません: 相手の PC とつながっていません",
    }),
  },
};
export const 上限超え: Story = { args: { drafts: draftsWith("長".repeat(10_001)) } };
export const 長い名前: Story = {
  args: {
    peerName: "とても長い名前の付いた開発用のノートパソコン-windows-desktop-0123456789",
    agentLabel: "shop-api-とても長い表示名を付けたエージェント",
  },
};
