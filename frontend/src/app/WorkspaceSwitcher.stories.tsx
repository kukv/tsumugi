import type { Meta, StoryObj } from "@storybook/react-vite";
import { createRef, useState } from "react";
import { sampleManyWorkspaces, sampleTree } from "../testing/samples";
import { withApi } from "../testing/StoryProviders";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

const meta: Meta<typeof WorkspaceSwitcher> = {
  title: "app/WorkspaceSwitcher",
  component: WorkspaceSwitcher,
  decorators: [withApi()],
  args: { onPick: () => {}, buttonRef: createRef<HTMLButtonElement>() },
  // 開いた状態から始める
  render: function Opened(args) {
    const [open, setOpen] = useState(true);
    return (
      <div className="flex p-6">
        <WorkspaceSwitcher {...args} open={open} onOpenChange={setOpen} />
      </div>
    );
  },
};
export default meta;

type Story = StoryObj<typeof WorkspaceSwitcher>;

export const 通常: Story = { args: { workspaces: sampleTree, current: sampleTree[0] } };

// 6 個以上なので絞り込む欄が出る
export const ワークスペースが7つ: Story = {
  args: { workspaces: sampleManyWorkspaces, current: sampleManyWorkspaces[2] },
};
