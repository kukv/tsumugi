import type { Meta, StoryObj } from "@storybook/react-vite";
import { ApiError } from "../../api/client";
import { failing, pending } from "../../testing/fakeApi";
import { sampleSettings, sampleUnreadySettings } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { SetupScreen } from "./SetupScreen";

const meta: Meta<typeof SetupScreen> = {
  title: "features/SetupScreen",
  component: SetupScreen,
  args: { initial: sampleUnreadySettings },
  decorators: [
    // 窓いっぱいに出す
    (Story) => (
      <div className="h-[640px]">
        <Story />
      </div>
    ),
  ],
  parameters: { layout: "fullscreen" },
};
export default meta;

type Story = StoryObj<typeof SetupScreen>;

// ghq root が分かれば、候補として 1 押しで足せる
export const 通常: Story = { decorators: [withApi({ suggestedRepoRoot: async () => "/Users/me/ghq" })] };

// 何も決まっていない。候補も無い
export const 空: Story = { decorators: [withApi()] };

// 置き場所を選んだあと。リポジトリが 0 個の置き場所と、まだ無いワークスペースの置き場所
export const 選んだあと: Story = {
  args: {
    initial: {
      ...sampleUnreadySettings,
      repoRoots: ["/Users/me/ghq", "/Users/me/Documents"],
      workspaceRoot: "/Users/me/work",
    },
  },
  decorators: [
    withApi({
      checkLocation: async (path) =>
        path === "/Users/me/work"
          ? { exists: false, repos: 0 }
          : { exists: true, repos: path === "/Users/me/ghq" ? 30 : 0 },
    }),
  ],
};

// 数を調べている間
export const 読み込み中: Story = {
  args: { initial: { ...sampleUnreadySettings, repoRoots: ["/Users/me/ghq"] } },
  decorators: [withApi({ checkLocation: pending })],
};

export const 読み込み失敗: Story = {
  args: { initial: { ...sampleUnreadySettings, repoRoots: ["/Users/me/ghq"], workspaceRoot: "/Users/me/work" } },
  decorators: [withApi({ checkLocation: failing })],
};

// 「始める」を押すと、取り込みに失敗した理由が出る。もう一度押せる
export const 始められない: Story = {
  args: { initial: { ...sampleSettings, ready: false } },
  decorators: [
    withApi({ saveLocations: () => Promise.reject(new ApiError("conflict", "ワークスペースを取り込めませんでした")) }),
  ],
};
