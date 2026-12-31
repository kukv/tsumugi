import type { Meta, StoryObj } from "@storybook/react-vite";
import { failing, pending } from "../../testing/fakeApi";
import { sampleBlockers, sampleTask } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { CloseTaskDialog } from "./CloseTaskDialog";

const meta: Meta<typeof CloseTaskDialog> = {
  title: "features/CloseTaskDialog",
  component: CloseTaskDialog,
  args: { task: sampleTask, onOpenChange: () => {} },
};
export default meta;

type Story = StoryObj<typeof CloseTaskDialog>;

// 妨げが無いので、確かめてから閉じられる
export const 通常: Story = { decorators: [withApi()] };

// 未コミットのファイルと未 push の件数を並べ、破棄を選ばせる
export const 変更が残っている: Story = { decorators: [withApi({ checkClose: async () => sampleBlockers })] };

// 変更は無いが、中を確かめていないサブモジュールがある
export const サブモジュールの注意: Story = {
  decorators: [
    withApi({
      checkClose: async () => sampleBlockers.map((b) => ({ ...b, uncommitted: [], unpushed: 0, submodules: true })),
    }),
  ],
};

export const 読み込み中: Story = { decorators: [withApi({ checkClose: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ checkClose: failing })] };
