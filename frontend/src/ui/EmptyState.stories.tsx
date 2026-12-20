import type { Meta, StoryObj } from "@storybook/react-vite";
import { FolderPlus } from "lucide-react";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";

const meta: Meta<typeof EmptyState> = { title: "ui/EmptyState", component: EmptyState };
export default meta;

export const WithAction: StoryObj<typeof EmptyState> = {
  render: () => (
    <div className="w-96 p-6">
      <EmptyState
        icon={<FolderPlus aria-hidden="true" className="size-7" strokeWidth={1.6} />}
        title="ワークスペースがありません"
        description="ワークスペースを作ると、その中にタスクを作れます。"
        action={
          <Button variant="primary" size="sm">
            ＋ ワークスペース
          </Button>
        }
      />
    </div>
  ),
};

export const TitleOnly: StoryObj<typeof EmptyState> = {
  render: () => (
    <div className="w-96 p-6">
      <EmptyState title="まだやり取りはありません" />
    </div>
  ),
};
