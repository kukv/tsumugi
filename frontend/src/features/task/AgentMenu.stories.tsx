import type { Meta, StoryObj } from "@storybook/react-vite";
import { Ellipsis } from "lucide-react";
import { userEvent, within } from "storybook/test";
import { sampleTeamAgent } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { BarButton } from "../../ui/BarButton";
import { AgentMenu } from "./AgentMenu";

const meta: Meta<typeof AgentMenu> = {
  title: "features/AgentMenu",
  component: AgentMenu,
  args: {
    trigger: <BarButton icon={Ellipsis} label="エージェントのメニュー" />,
    onCloseAgent: () => {},
    onReopenAgent: () => {},
    onDeleteAgents: () => {},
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
    await userEvent.click(within(canvasElement).getByRole("button", { name: "エージェントのメニュー" }));
  },
};
export default meta;

type Story = StoryObj<typeof AgentMenu>;

export const 通常: Story = { args: { agent: sampleTeamAgent } };
export const クローズ済み: Story = { args: { agent: { ...sampleTeamAgent, status: "stopped", closed: true } } };
