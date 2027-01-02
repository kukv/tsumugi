import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { screen, userEvent } from "storybook/test";
import { failing, fakeApi, pending } from "../testing/fakeApi";
import {
  sampleActiveRemote,
  sampleManyWorkspaces,
  sampleRemoteTask,
  sampleRemoteTimeline,
  sampleSettings,
  sampleWarnings,
} from "../testing/samples";
import { StoryProviders, withApi } from "../testing/StoryProviders";
import type { AgentEvent } from "./agentEvents";
import { NoticeHost } from "./NoticeHost";
import { Shell } from "./Shell";

// Storybook の枠は #root でないので、窓の高さを与える
const fullHeight: Decorator = (Story) => (
  <div className="h-svh">
    <Story />
    <NoticeHost />
  </div>
);

const meta: Meta<typeof Shell> = {
  title: "app/Shell",
  component: Shell,
  decorators: [fullHeight],
  // 最後に見ていたもの(localStorage)を、ほかの Story から持ち越さない
  beforeEach: () => localStorage.clear(),
};
export default meta;

type Story = StoryObj<typeof Shell>;

const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole("button", { name }));

// 先頭のタスクの会話が開く。「コールバックを揃える」はリードのいるタスクで、右の欄も開く。
// ⌘O でワークスペースのメニュー、⌘1〜⌘5 でワークスペース、⌘⇧S でサイドバーの開閉
export const 通常: Story = { decorators: [withApi()] };

export const リードのいるタスク: Story = {
  decorators: [withApi()],
  play: () => press(/^コールバックを揃える リード/),
};

export const サイドバーを閉じている: Story = { decorators: [withApi()], play: () => press("サイドバー") };

export const 対応待ちの一覧: Story = { decorators: [withApi()], play: () => press("対応待ち 2 件") };

export const ワークスペースが7つ: Story = {
  decorators: [withApi({ tree: async () => sampleManyWorkspaces })],
  play: () => press("ワークスペース home-lab"),
};

export const 起動時の警告あり: Story = { decorators: [withApi({ warnings: async () => sampleWarnings })] };

export const 空: Story = { decorators: [withApi({ tree: async () => [] })] };

export const タスク0件: Story = {
  decorators: [
    withApi({
      tree: async () => [
        {
          name: "blog",
          title: "blog",
          dir: "/Users/me/dev/workspaces/blog",
          repos: [],
          specReview: true,
          sandbox: true,
          groups: [],
          tasks: [],
          archivedTasks: [],
        },
      ],
    }),
  ],
};

export const 読み込み中: Story = { decorators: [withApi({ tree: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ tree: failing })] };

// つないだ相手がいる Shell。cut なら、会話を開いたすぐあとに接続が切れる
function RemoteShell({ cut }: { cut: boolean }) {
  const [{ api, events }] = useState(() => {
    const listeners = new Set<(e: AgentEvent) => void>();
    let connected = true;
    const api = fakeApi({
      settings: async () => ({ ...sampleSettings, remote: true }),
      remoteStatus: async () => ({
        ...sampleActiveRemote,
        peers: [{ ...sampleActiveRemote.peers[0], connected, canReadTimeline: true }],
      }),
      remoteTasks: async () => [{ title: "仕事用", tasks: [sampleRemoteTask] }],
      remoteTimeline: async () => {
        if (cut) {
          connected = false;
          setTimeout(() => listeners.forEach((l) => l({ type: "remote" })), 300);
        }
        return { omitted: 0, items: sampleRemoteTimeline };
      },
    });
    return {
      api,
      events: (onEvent: (e: AgentEvent) => void) => {
        listeners.add(onEvent);
        return () => void listeners.delete(onEvent);
      },
    };
  });
  return (
    <StoryProviders api={api} events={events}>
      <Shell />
    </StoryProviders>
  );
}

const openRemoteTask = async () => {
  await userEvent.click(await screen.findByRole("button", { name: new RegExp(`^${sampleRemoteTask.title}`) }));
};

export const 相手の会話: Story = { render: () => <RemoteShell cut={false} />, play: openRemoteTask };

export const 相手との接続が切れた: Story = { render: () => <RemoteShell cut />, play: openRemoteTask };
