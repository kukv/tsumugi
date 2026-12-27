import type { Meta, StoryObj } from "@storybook/react-vite";
import { ApiError } from "../../api/client";
import { sampleTree } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { RenameWorkspaceDialog } from "./RenameWorkspaceDialog";

const meta: Meta<typeof RenameWorkspaceDialog> = {
  title: "features/RenameWorkspaceDialog",
  component: RenameWorkspaceDialog,
  args: { workspace: sampleTree[0], onOpenChange: () => {} },
};
export default meta;

type Story = StoryObj<typeof RenameWorkspaceDialog>;

export const 通常: Story = { decorators: [withApi()] };

// 名前を変えて「変更」を押すと、バックエンドの検証の文が欄の下に出る
export const 変更できない: Story = {
  decorators: [
    withApi({
      renameWorkspace: () => Promise.reject(new ApiError("conflict", "同じ名前のワークスペースがあります: task-mgmt")),
    }),
  ],
};
