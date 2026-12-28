import type { Meta, StoryObj } from "@storybook/react-vite";
import { ApiError } from "../../api/client";
import { onlyLocal } from "../../app/machines";
import { fakeApi } from "../../testing/fakeApi";
import { fakeRemote, sampleLocal, sampleWindows } from "../../testing/fakeRemote";
import { sampleUnreadySettings } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { NewWorkspaceDialog } from "./NewWorkspaceDialog";

const meta: Meta<typeof NewWorkspaceDialog> = {
  title: "features/NewWorkspaceDialog",
  component: NewWorkspaceDialog,
  args: { open: true, onOpenChange: () => {}, onCreated: () => {}, machines: [onlyLocal] },
};
export default meta;

type Story = StoryObj<typeof NewWorkspaceDialog>;

export const 通常: Story = { decorators: [withApi()] };

// 名前を入れて「作る」を押すと、バックエンドの検証の文が欄の下に出る
export const 作れない: Story = {
  decorators: [
    withApi({
      createWorkspace: () => Promise.reject(new ApiError("conflict", "同じ名前のワークスペースがあります")),
    }),
  ],
};

const machines = [sampleLocal, sampleWindows];

// つながっている PC が 2 台以上なら、作る先を選ぶ
export const 作成先の選択: Story = {
  args: { machines },
  decorators: [withApi({}, { remote: fakeRemote({ machines }) })],
};

// 選んだ PC の置き場所がまだ決まっていなければ、先に決める
export const 置き場所が未設定のPC: Story = {
  args: { machines },
  decorators: [
    withApi(
      {},
      {
        machine: sampleWindows,
        remote: fakeRemote({
          machines,
          apis: { [sampleWindows.id]: fakeApi({ settings: async () => sampleUnreadySettings }) },
        }),
      },
    ),
  ],
};
