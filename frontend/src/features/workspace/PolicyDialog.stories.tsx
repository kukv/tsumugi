import type { Meta, StoryObj } from "@storybook/react-vite";
import { ApiError } from "../../api/client";
import { failing, pending } from "../../testing/fakeApi";
import { samplePolicy, sampleTree } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { PolicyDialog } from "./PolicyDialog";

const meta: Meta<typeof PolicyDialog> = {
  title: "features/PolicyDialog",
  component: PolicyDialog,
  args: { workspace: sampleTree[0], onClose: () => {} },
};
export default meta;

type Story = StoryObj<typeof PolicyDialog>;

// 書き換えてから閉じると、破棄の確かめが出る
export const 通常: Story = { decorators: [withApi()] };

export const ファイルが無い: Story = {
  decorators: [withApi({ policy: async () => ({ ...samplePolicy, exists: false }) })],
};

export const 読み込み中: Story = { decorators: [withApi({ policy: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ policy: failing })] };

// 書き換えて「保存」を押すと、選ぶボタンが出る
export const ほかで変更されている: Story = {
  decorators: [
    withApi({
      savePolicy: async () => ({ saved: false, current: { text: "## リード\n\nほかの変更\n", exists: true } }),
    }),
  ],
};

// 書き換えて「保存」を押すと、欄の下に理由が出る
export const 保存できない: Story = {
  decorators: [
    withApi({
      savePolicy: () =>
        Promise.reject(new ApiError("conflict", "方針ファイルを書けません: 書き込みの権限がありません")),
    }),
  ],
};
