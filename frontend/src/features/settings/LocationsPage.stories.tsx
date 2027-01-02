import type { Meta, StoryObj } from "@storybook/react-vite";
import { ApiError } from "../../api/client";
import { withApi } from "../../testing/StoryProviders";
import { LocationsPage } from "./LocationsPage";

const meta: Meta<typeof LocationsPage> = {
  title: "features/LocationsPage",
  component: LocationsPage,
  parameters: { layout: "padded" },
  args: { onDirtyChange: () => {} },
};
export default meta;

type Story = StoryObj<typeof LocationsPage>;
export const 通常: Story = { decorators: [withApi()] };
export const 空: Story = { decorators: [withApi({ checkLocation: async () => ({ exists: true, repos: 0 }) })] };
export const 保存できない: Story = {
  decorators: [
    withApi({
      saveLocations: async () => {
        throw new ApiError("validation", "入力が正しくありません: 置き場所を指定してください");
      },
    }),
  ],
};
