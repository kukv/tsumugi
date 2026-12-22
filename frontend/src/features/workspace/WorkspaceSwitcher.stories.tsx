import type { Meta, StoryObj } from "@storybook/react-vite";
import { sampleManyWorkspaces } from "../../testing/samples";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

const meta: Meta<typeof WorkspaceSwitcher> = {
  title: "features/WorkspaceSwitcher",
  component: WorkspaceSwitcher,
  args: {
    open: true,
    onOpenChange: () => {},
    workspaces: sampleManyWorkspaces,
    recent: ["task-mgmt"],
    onPick: () => {},
    onNewWorkspace: () => {},
    onCloseWorkspace: () => {},
  },
};
export default meta;

type Story = StoryObj<typeof WorkspaceSwitcher>;

export const 通常: Story = {};

export const ワークスペース0件: Story = { args: { workspaces: [], recent: [] } };
