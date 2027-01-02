import type { Meta, StoryObj } from "@storybook/react-vite";
import { sampleSettings } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { RemotePage } from "./RemotePage";

const meta: Meta<typeof RemotePage> = {
  title: "features/RemotePage",
  component: RemotePage,
  parameters: { layout: "padded" },
  args: { onDirtyChange: () => {}, onOpenDialog: () => {} },
};
export default meta;

type Story = StoryObj<typeof RemotePage>;
export const オフ: Story = { decorators: [withApi()] };
export const オン: Story = { decorators: [withApi({ settings: async () => ({ ...sampleSettings, remote: true }) })] };
