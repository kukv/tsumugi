import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { failing } from "../testing/fakeApi";
import { sampleManyWorkspaces, sampleWarnings } from "../testing/samples";
import { withApi } from "../testing/StoryProviders";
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
};
export default meta;

type Story = StoryObj<typeof Shell>;

// サイドバーのタスクを押すと会話が出る。unify-callback はオーケストレーターのいるタスクで、
// タスクを押すとオーケストレーターとの会話、エージェントを押すとオーケストレーターとそのエージェントの会話。
// ⌘O で切り替えの一覧、⌘1〜⌘5 でアイコンのワークスペース、⌘⇧S でサイドバーの開閉。
// 最近開いたワークスペースの順は localStorage(tsumugi.recentWorkspaces)に残る
export const 通常: Story = { decorators: [withApi()] };

export const 起動時の警告あり: Story = { decorators: [withApi({ warnings: async () => sampleWarnings })] };

// アイコンは 5 個までなので「…」が出る
export const ワークスペースが多い: Story = { decorators: [withApi({ tree: async () => sampleManyWorkspaces })] };

export const 空: Story = { decorators: [withApi({ tree: async () => [] })] };

export const 読み込み失敗: Story = { decorators: [withApi({ tree: failing })] };
