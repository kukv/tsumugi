import type { Meta, StoryObj } from "@storybook/react-vite";
import { sampleSettings } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { GeneralPage } from "./GeneralPage";

const meta: Meta<typeof GeneralPage> = {
  title: "features/GeneralPage",
  component: GeneralPage,
  parameters: { layout: "padded" },
  args: { onDirtyChange: () => {} },
};
export default meta;

type Story = StoryObj<typeof GeneralPage>;
export const 通常: Story = { decorators: [withApi()] };
export const 残さない: Story = {
  decorators: [withApi({ settings: async () => ({ ...sampleSettings, keepClosed: 0 }) })],
};
