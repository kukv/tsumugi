import type { Meta, StoryObj } from "@storybook/react-vite";
import { Ellipsis } from "lucide-react";
import { userEvent, within } from "storybook/test";
import { sampleTask, sampleTeamTask } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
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
  },
  decorators: [
    withApi(),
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
