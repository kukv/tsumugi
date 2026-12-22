import type { Meta, StoryObj } from "@storybook/react-vite";
import { ListPlus } from "lucide-react";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";

const meta: Meta<typeof EmptyState> = { title: "ui/EmptyState", component: EmptyState };
export default meta;

export const WithAction: StoryObj<typeof EmptyState> = {
  render: () => (
    <div className="w-96 p-6">
      <EmptyState
        icon={<ListPlus aria-hidden="true" className="size-6" strokeWidth={1.6} />}
        title="ワークスペースを作りましょう"
        description="ワークスペースの中に、リポジトリをまたぐタスクを並べます。"
        action={
          <Button variant="primary">ワークスペースを作る</Button>
        }
      />
    </div>
  ),
};

export const TitleOnly: StoryObj<typeof EmptyState> = {
  render: () => (
    <div className="w-96 p-6">
      <EmptyState title="このタスクにはエージェントがいません" />
    </div>
  ),
};
