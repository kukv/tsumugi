import type { Meta, StoryObj } from "@storybook/react-vite";
import { screen, userEvent } from "storybook/test";
import { ApiError } from "../../api/client";
import { failing } from "../../testing/fakeApi";
import { sampleActiveRemote, sampleRemote } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { RemoteDialog } from "./RemoteDialog";

const meta: Meta<typeof RemoteDialog> = {
  title: "features/RemoteDialog",
  component: RemoteDialog,
  args: { onOpenChange: () => {} },
};
export default meta;

type Story = StoryObj<typeof RemoteDialog>;

// 相手がつながっている。2 台目は長い名前(64 文字)で、途中で切る
export const 通常: Story = {
  decorators: [
    withApi({
      remoteStatus: async () => ({
        ...sampleRemote,
        peers: [
          ...sampleActiveRemote.peers,
          {
            id: "peer-2",
            name: "long-pc-name-".repeat(5).slice(0, 64),
            number: "",
            connected: true,
            problem: null,
            canListTasks: false,
          },
        ],
      }),
    }),
  ],
};

export const 空: Story = { decorators: [withApi()] };

export const 読み込み失敗: Story = { decorators: [withApi({ remoteStatus: failing })] };

export const コードを作成した: Story = {
  decorators: [withApi({ remoteStatus: async () => ({ ...sampleActiveRemote, peers: [] }) })],
};

export const つながらない: Story = {
  decorators: [
    withApi({
      connectRemote: () =>
        Promise.reject(
          new ApiError(
            "conflict",
            "いまの状態ではできません: 相手の PC に届きません。アドレスと、相手の PC の接続コードがまだ有効かを確かめてください",
          ),
        ),
    }),
  ],
  play: async () => {
    await userEvent.type(await screen.findByRole("textbox", { name: "アドレス" }), "192.168.1.20");
    await userEvent.type(screen.getByRole("textbox", { name: "接続コード" }), sampleActiveRemote.code);
    await userEvent.click(screen.getByRole("button", { name: "接続" }));
  },
};
