import type { Meta, StoryObj } from "@storybook/react-vite";
import { sampleRemote, sampleSettings } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { Dialog } from "../../ui/Dialog";
import { TextField } from "../../ui/TextField";
import { RemoteRequest } from "./RemoteRequest";

// 許可を待つ相手がいる状態
const requested = (name: string) =>
  withApi({
    settings: async () => ({ ...sampleSettings, remote: true }),
    remoteStatus: async () => ({ ...sampleRemote, request: { id: "1", name, number: "a1b2 c3d4 e5f6 a7b8 c9d0" } }),
  });

const meta: Meta<typeof RemoteRequest> = {
  title: "features/RemoteRequest",
  component: RemoteRequest,
};
export default meta;

type Story = StoryObj<typeof RemoteRequest>;

export const 通常: Story = { decorators: [requested("windows-pc")] };

// 名前は途中で切り、確認番号の行は残る
export const 長い名前: Story = { decorators: [requested("長い名前の相手の端末".repeat(7).slice(0, 64))] };

// ほかのダイアログを開いているときは、その手前に出す
export const ダイアログの手前: Story = {
  decorators: [requested("windows-pc")],
  render: () => (
    <>
      <Dialog open onOpenChange={() => {}} title="新しいタスク">
        <TextField label="タスク名" value="書きかけのタスク" readOnly />
      </Dialog>
      <RemoteRequest />
    </>
  ),
};
