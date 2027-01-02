import type { Meta, StoryObj } from "@storybook/react-vite";
import { Ellipsis } from "lucide-react";
import { userEvent, within } from "storybook/test";
import { sampleTask, sampleTeamTask, sampleTree } from "../../testing/samples";
import { BarButton } from "../../ui/BarButton";
import { TaskMenu } from "./TaskMenu";

const meta: Meta<typeof TaskMenu> = {
  title: "features/TaskMenu",
  component: TaskMenu,
  args: {
    trigger: <BarButton icon={Ellipsis} label="タスクのメニュー" />,
    onRename: () => {},
    onArchive: () => {},
    onClose: () => {},
    onMove: () => {},
    onNewGroup: () => {},
    groupsOf: () => sampleTree[0].groups,
  },
  decorators: [
    (Story) => (
      <div className="flex p-6">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "タスクのメニュー" }));
  },
};
export default meta;

type Story = StoryObj<typeof TaskMenu>;

export const 通常: Story = { args: { task: sampleTask } };

// エージェントを足すのはリードの仕事なので、「エージェントを追加」は無い
export const リードのいるタスク: Story = { args: { task: sampleTeamTask } };
