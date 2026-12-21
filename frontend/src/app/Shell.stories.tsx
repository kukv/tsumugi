import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { failing } from "../testing/fakeApi";
import { sampleWarnings } from "../testing/samples";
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

// ツリーのエージェントを押すと会話が出る。unify-callback はオーケストレーターのいるタスクで、
// タスクを押すとオーケストレーターとの会話、エージェントを押すとオーケストレーターとそのエージェントの会話
export const 通常: Story = { decorators: [withApi()] };

export const 起動時の警告あり: Story = { decorators: [withApi({ warnings: async () => sampleWarnings })] };

export const 空: Story = { decorators: [withApi({ tree: async () => [] })] };

export const 読み込み失敗: Story = { decorators: [withApi({ tree: failing })] };
