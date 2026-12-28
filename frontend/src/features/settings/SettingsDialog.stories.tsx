import type { Meta, StoryObj } from "@storybook/react-vite";
import { ApiError } from "../../api/client";
import { failing, pending } from "../../testing/fakeApi";
import { fakeRemote, sampleLocal, sampleWindows } from "../../testing/fakeRemote";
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

// 受け付けを使える版では、置き場所の下に「リモート接続」の欄が出る
export const リモート接続: Story = {
  decorators: [withApi({}, { remote: fakeRemote({ machines: [sampleLocal, sampleWindows] }) })],
};

// 置き場所の下にリポジトリが無い。全部外すか 0 個にすると保存できない
export const 空: Story = { decorators: [withApi({ checkLocation: async () => ({ exists: true, repos: 0 }) })] };

export const 読み込み中: Story = { decorators: [withApi({ settings: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ settings: failing })] };

// 置き場所を外して「保存」を押すと、バックエンドの検証の文が欄の下に出る
export const 保存できない: Story = {
  decorators: [
    withApi({
      saveLocations: () =>
        Promise.reject(new ApiError("validation", "入力が正しくありません: 置き場所を指定してください")),
    }),
  ],
};
