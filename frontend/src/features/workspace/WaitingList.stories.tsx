import type { Meta, StoryObj } from "@storybook/react-vite";
import { sampleTree } from "../../testing/samples";
import { WaitingList } from "./WaitingList";

const meta: Meta<typeof WaitingList> = {
  title: "features/WaitingList",
  component: WaitingList,
  args: { workspaces: sampleTree, onPick: () => {} },
  decorators: [
    (Story) => (
      <div className="w-[300px] p-2">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof WaitingList>;

export const 通常: Story = {};

export const 対応待ちなし: Story = { args: { workspaces: [] } };
