import type { Meta, StoryObj } from "@storybook/react-vite";
import { sampleTree } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { WorkspacePage } from "./WorkspacePage";

const meta: Meta<typeof WorkspacePage> = {
  title: "features/WorkspacePage",
  component: WorkspacePage,
  parameters: { layout: "padded" },
  args: { workspace: sampleTree[0], onDirtyChange: () => {}, onOpenDialog: () => {}, onOpenPolicy: () => {} },
  decorators: [withApi()],
};
export default meta;

type Story = StoryObj<typeof WorkspacePage>;
export const 通常: Story = {};
export const specの承認とサンドボックスがオフ: Story = {
  args: { workspace: { ...sampleTree[0], specReview: false, sandbox: false } },
};
