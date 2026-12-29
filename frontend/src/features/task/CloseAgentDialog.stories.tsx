import type { Meta, StoryObj } from "@storybook/react-vite";
import { sampleTeamAgent } from "../../testing/samples";
import { CloseAgentDialog } from "./CloseAgentDialog";

const meta: Meta<typeof CloseAgentDialog> = {
  title: "features/CloseAgentDialog",
  component: CloseAgentDialog,
  args: { agent: sampleTeamAgent, onOpenChange: () => {}, onCloseAgent: () => {} },
};
export default meta;

export const 通常: StoryObj<typeof CloseAgentDialog> = {};
