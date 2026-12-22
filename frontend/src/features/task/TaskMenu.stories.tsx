import type { Meta, StoryObj } from "@storybook/react-vite";
import { Ellipsis } from "lucide-react";
import { userEvent, within } from "storybook/test";
import { sampleTask, sampleTeamTask } from "../../testing/samples";
import { BarButton } from "../../ui/BarButton";
import { TaskMenu } from "./TaskMenu";

const meta: Meta<typeof TaskMenu> = {
  title: "features/TaskMenu",
  component: TaskMenu,
  args: {
    trigger: <BarButton icon={Ellipsis} label="タスクのメニュー" />,
    onRename: () => {},
    onAddAgent: () => {},
    onClose: () => {},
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

export const ソロのタスク: Story = { args: { task: sampleTask } };

// エージェントを足すのはオーケストレーターの仕事なので、「エージェントを追加」は無い
export const オーケストレーターのいるタスク: Story = { args: { task: sampleTeamTask } };
