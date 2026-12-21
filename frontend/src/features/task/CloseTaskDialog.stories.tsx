import type { Meta, StoryObj } from "@storybook/react-vite";
import { failing, pending } from "../../testing/fakeApi";
import { sampleBlockers, sampleTask } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { CloseTaskDialog } from "./CloseTaskDialog";

const meta: Meta<typeof CloseTaskDialog> = {
  title: "features/CloseTaskDialog",
  component: CloseTaskDialog,
  args: { task: sampleTask, onOpenChange: () => {}, onClosed: () => {} },
};
export default meta;

type Story = StoryObj<typeof CloseTaskDialog>;

// 妨げが無いので、確かめてから閉じられる
export const 通常: Story = { decorators: [withApi()] };

// 未コミットのファイルと未 push の件数を並べて止める
export const 閉じられない: Story = { decorators: [withApi({ checkClose: async () => sampleBlockers })] };

export const 読み込み中: Story = { decorators: [withApi({ checkClose: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ checkClose: failing })] };
