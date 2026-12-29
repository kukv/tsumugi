import type { Meta, StoryObj } from "@storybook/react-vite";
import { sampleRemote, sampleSettings } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { Dialog } from "../../ui/Dialog";
import { TextField } from "../../ui/TextField";
import { RemoteRequest } from "./RemoteRequest";

const meta: Meta<typeof RemoteRequest> = {
  title: "features/RemoteRequest",
  component: RemoteRequest,
  decorators: [
    withApi({
      settings: async () => ({ ...sampleSettings, remote: true }),
      remoteStatus: async () => ({
        ...sampleRemote,
        request: { id: "1", name: "windows-pc", number: "a1b2 c3d4 e5f6 a7b8" },
      }),
    }),
  ],
};
export default meta;

type Story = StoryObj<typeof RemoteRequest>;

export const 通常: Story = {};

// ほかのダイアログを開いているときは、その手前に出す
export const ダイアログの手前: Story = {
  render: () => (
    <>
      <Dialog open onOpenChange={() => {}} title="新しいタスク">
        <TextField label="タスク名" value="書きかけのタスク" readOnly />
      </Dialog>
      <RemoteRequest />
    </>
  ),
};
