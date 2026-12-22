import type { Meta, StoryObj } from "@storybook/react-vite";
import { Inbox } from "lucide-react";
import { userEvent, within } from "storybook/test";
import { sampleTree } from "../../testing/samples";
import { BarButton } from "../../ui/BarButton";
import { WaitingMenu } from "./WaitingMenu";

const meta: Meta<typeof WaitingMenu> = {
  title: "features/WaitingMenu",
  component: WaitingMenu,
  args: { trigger: <BarButton icon={Inbox} label="返事待ち" />, onPick: () => {} },
  decorators: [
    (Story) => (
      <div className="flex p-6">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "返事待ち" }));
  },
};
export default meta;

type Story = StoryObj<typeof WaitingMenu>;

export const 通常: Story = { args: { workspaces: sampleTree } };

export const 空: Story = { args: { workspaces: [] } };
