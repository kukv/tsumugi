import type { Meta, StoryObj } from "@storybook/react-vite";
import { sampleTree } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { GroupDialog } from "./GroupDialog";

const meta: Meta<typeof GroupDialog> = {
  title: "features/GroupDialog",
  component: GroupDialog,
  args: { workspace: sampleTree[0], onOpenChange: () => {} },
  decorators: [withApi()],
};
export default meta;

type Story = StoryObj<typeof GroupDialog>;

export const 作成: Story = {};

export const 名前の変更: Story = { args: { group: sampleTree[0].groups[0] } };
