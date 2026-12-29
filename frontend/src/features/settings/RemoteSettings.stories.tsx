import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import type { RemoteApi } from "../../api/remote";
import { failing } from "../../testing/fakeApi";
import { fakeRemote, sampleLocal, sampleOffline, sampleRemoteSettings, sampleWindows } from "../../testing/fakeRemote";
import { withApi } from "../../testing/StoryProviders";
import { RemoteSettings } from "./RemoteSettings";

const withRemote = (api: Partial<RemoteApi> = {}, machines = [sampleLocal, sampleWindows, sampleOffline]) =>
  withApi({}, { remote: fakeRemote({ machines, api }) });

const meta: Meta<typeof RemoteSettings> = {
  title: "features/RemoteSettings",
  component: RemoteSettings,
  decorators: [
    (Story) => (
      <div className="max-w-lg p-6 text-ui">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof RemoteSettings>;

const press =
  (name: string): Story["play"] =>
  async ({ canvasElement }) =>
    userEvent.click(await within(canvasElement).findByRole("button", { name }));

export const 通常: Story = { decorators: [withRemote()] };

export const コードを表示: Story = { decorators: [withRemote()], play: press("PC を追加") };

export const 外す前の確認: Story = { decorators: [withRemote()], play: press("win-desktop を外す") };

// 受け付けは初期状態でオフ
export const 空: Story = {
  decorators: [
    withRemote({ remoteSettings: async () => ({ ready: true, on: false, problem: "", peers: [], distros: [] }) }, [
      sampleLocal,
    ]),
  ],
};

// 受け付けはオンだが、公開できていない
export const 公開できていない: Story = {
  decorators: [
    withRemote({
      remoteSettings: async () => ({ ...sampleRemoteSettings, problem: "Tailscale につながっていません" }),
    }),
  ],
};

// 受け付けはオフにしたが、公開が残っている
export const 公開を消せていない: Story = {
  decorators: [
    withRemote({
      remoteSettings: async () => ({
        ...sampleRemoteSettings,
        on: false,
        problem: "公開を消せていません。自動でもう一度試します",
      }),
    }),
  ],
};

// 受け付けを使えない版で、WSL だけを使える
export const WSLだけ: Story = {
  decorators: [withRemote({ remoteSettings: async () => ({ ...sampleRemoteSettings, ready: false }) })],
};

export const 読み込み失敗: Story = { decorators: [withRemote({ remoteSettings: failing })] };
