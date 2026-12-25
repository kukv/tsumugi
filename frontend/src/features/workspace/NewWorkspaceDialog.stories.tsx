import type { Meta, StoryObj } from "@storybook/react-vite";
import { ApiError } from "../../api/client";
import { withApi } from "../../testing/StoryProviders";
import { NewWorkspaceDialog } from "./NewWorkspaceDialog";

const meta: Meta<typeof NewWorkspaceDialog> = {
  title: "features/NewWorkspaceDialog",
  component: NewWorkspaceDialog,
  args: { open: true, onOpenChange: () => {}, onCreated: () => {} },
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
