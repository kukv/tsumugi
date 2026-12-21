import type { Meta, StoryObj } from "@storybook/react-vite";
import { ApiError } from "../../api/client";
import { failing } from "../../testing/fakeApi";
import { withApi } from "../../testing/StoryProviders";
import { NewTaskDialog } from "./NewTaskDialog";

const meta: Meta<typeof NewTaskDialog> = {
  title: "features/NewTaskDialog",
  component: NewTaskDialog,
  args: { open: true, onOpenChange: () => {}, onCreated: () => {} },
};
export default meta;

type Story = StoryObj<typeof NewTaskDialog>;

// 「ほかのリポを探す」に文字を入れると ghq のリポから探せる
export const 通常: Story = { decorators: [withApi()] };

export const 空: Story = { decorators: [withApi({ tree: async () => [] })] };

export const 読み込み失敗: Story = { decorators: [withApi({ tree: failing })] };

// 入れて「作る」を押すと、元にするブランチを候補から選ぶ欄が出る
export const デフォルトブランチが分からない: Story = {
  decorators: [
    withApi({
      createTask: () =>
        Promise.reject(new ApiError("need_base", "デフォルトブランチが分かりません", ["main", "develop"])),
    }),
  ],
};

// 入れて「作る」を押すと、Go の検証の文がダイアログの中に出る
export const 作れない: Story = {
  decorators: [
    withApi({
      createTask: () => Promise.reject(new ApiError("conflict", "同じ名前のブランチがすでにあります")),
    }),
  ],
};
