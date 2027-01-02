import type { Meta, StoryObj } from "@storybook/react-vite";
import { screen, userEvent } from "storybook/test";
import { sampleActiveRemote, sampleRemoteTask, sampleTree } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { SearchDialog } from "./SearchDialog";

const meta: Meta<typeof SearchDialog> = {
  title: "features/SearchDialog",
  component: SearchDialog,
  args: { workspaces: sampleTree, remote: true, onClose: () => {}, onPick: () => {} },
  decorators: [
    withApi({
      remoteStatus: async () => sampleActiveRemote,
      remoteTasks: async () => [{ title: "仕事用", tasks: [sampleRemoteTask] }],
    }),
  ],
};
export default meta;

type Story = StoryObj<typeof SearchDialog>;

const type = (text: string) => async () => userEvent.type(await screen.findByRole("combobox"), text);

export const 開いた直後: Story = {};

export const 結果あり: Story = { play: type("a") };

export const 見つからない: Story = { play: type("zzz") };
