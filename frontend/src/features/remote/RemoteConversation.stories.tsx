import type { Meta, StoryObj } from "@storybook/react-vite";
import type { RemoteView } from "../../api/client";
import { failing } from "../../testing/fakeApi";
import { sampleActiveRemote, sampleRemoteTask, sampleRemoteTimeline, sampleViaTimeline } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { RemoteConversation, RemoteConversationHeader } from "./RemoteConversation";
import { createRemoteDrafts } from "./remoteDrafts";

const peer: RemoteView["peers"][number] = { ...sampleActiveRemote.peers[0], canReadTimeline: true, canSend: true };

const meta: Meta<typeof RemoteConversation> = {
  title: "features/RemoteConversation",
  component: RemoteConversation,
  args: {
    peerName: peer.name,
    peer,
    task: sampleRemoteTask,
    agent: sampleRemoteTask.agents[0],
    drafts: createRemoteDrafts(),
    onLeave: () => {},
  },
  // Shell と同じく、見出しの帯の下に会話を置く
  render: (args) => (
    <div className="flex h-svh flex-col bg-surface">
      <div className="flex h-11 shrink-0 items-center border-b border-line px-5">
        <RemoteConversationHeader {...args} />
      </div>
      <RemoteConversation {...args} />
    </div>
  ),
};
export default meta;

type Story = StoryObj<typeof RemoteConversation>;

const timeline = (omitted: number) => async () => ({ omitted, items: sampleRemoteTimeline });

// 全部の種類の項目
export const 通常: Story = { decorators: [withApi({ remoteTimeline: timeline(0) })] };

// 相手の PC に、別の PC から届いた文。名前は渡ってこない
export const 別のPCから届いた文: Story = {
  decorators: [
    withApi({
      remoteTimeline: async () => ({
        omitted: 0,
        items: sampleViaTimeline.map((item) => (item.via === "" ? item : { ...item, via: "別の PC" })),
      }),
    }),
  ],
};

export const 省いた項目あり: Story = { decorators: [withApi({ remoteTimeline: timeline(120) })] };

export const 切れた: Story = { args: { peer: { ...peer, connected: false } }, decorators: [withApi()] };

export const 使えない: Story = { args: { peer: { ...peer, canReadTimeline: false } }, decorators: [withApi()] };

export const 送れない版: Story = { args: { peer: { ...peer, canSend: false } }, decorators: [withApi()] };

export const タスクが無い: Story = { args: { task: undefined, agent: undefined }, decorators: [withApi()] };

export const 空: Story = { decorators: [withApi()] };

export const 読み込み失敗: Story = { decorators: [withApi({ remoteTimeline: failing })] };

export const 長い名前: Story = {
  args: {
    peer: { ...peer, name: "とても長い名前の付いた開発用のノートパソコン-windows-desktop-0123456789" },
    task: { ...sampleRemoteTask, title: "ログインのあとの戻り先を揃えて、あわせて古いコールバックも片付ける" },
    agent: { ...sampleRemoteTask.agents[1], title: "shop-api-とても長い表示名を付けたエージェント" },
  },
  decorators: [withApi({ remoteTimeline: timeline(0) })],
};
