import type { Meta, StoryObj } from "@storybook/react-vite";
import { ApiError } from "../../api/client";
import { failing, pending } from "../../testing/fakeApi";
import { withApi } from "../../testing/StoryProviders";
import { SettingsDialog } from "./SettingsDialog";

const meta: Meta<typeof SettingsDialog> = {
  title: "features/SettingsDialog",
  component: SettingsDialog,
  args: { open: true, onOpenChange: () => {} },
};
export default meta;

type Story = StoryObj<typeof SettingsDialog>;

export const 通常: Story = { decorators: [withApi()] };

// 置き場所の下にリポジトリが無い。全部外すか 0 個にすると保存できない
export const 空: Story = { decorators: [withApi({ checkLocation: async () => ({ exists: true, repos: 0 }) })] };

export const 読み込み中: Story = { decorators: [withApi({ settings: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ settings: failing })] };

// 「保存」を押すと、Go の検証の文が欄の下に出る
export const 保存できない: Story = {
  decorators: [
    withApi({
      saveSettings: () =>
        Promise.reject(new ApiError("validation", "validation: terminal command must contain {script}")),
    }),
  ],
};
