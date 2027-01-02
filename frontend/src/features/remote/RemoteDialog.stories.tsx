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
            address: "192.168.1.20",
            connected: true,
            problem: null,
            canListTasks: false,
            canReadTimeline: false,
            canSend: false,
            acceptsSend: false,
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

const connectedPeer = sampleActiveRemote.peers[0]!;
const lostPeer = {
  id: "peer-3",
  name: "mac-mini",
  number: "0000 1111 2222 3333 4444",
  address: null,
  connected: false,
  problem: null,
  canListTasks: false,
  canReadTimeline: false,
  canSend: false,
  acceptsSend: false,
};
const remembered = (...peers: (typeof sampleRemote)["peers"]) =>
  withApi({ remoteStatus: async () => ({ ...sampleRemote, peers }) });

export const 接続中と切断中: Story = { decorators: [remembered(connectedPeer, lostPeer)] };

// 長い名前(64 文字)は途中で切り、状態は名前の横に残る
export const 長い名前の切断中: Story = {
  decorators: [remembered({ ...lostPeer, name: "long-pc-name-".repeat(5).slice(0, 64) })],
};

export const 理由のある相手: Story = {
  decorators: [
    remembered({
      ...lostPeer,
      problem: "相手の PC で取り消された可能性があります。つなぐ必要が無ければ、この PC でも取り消してください",
    }),
  ],
};

const askRevoke: Story["play"] = async () => {
  await userEvent.click(await screen.findByRole("button", { name: "取り消す" }));
};

export const 取り消しの確かめ_接続中: Story = { decorators: [remembered(connectedPeer)], play: askRevoke };

// 切れている相手には、相手の PC でも取り消すように添える。名前は 64 文字で、途中で折り返す
export const 取り消しの確かめ_切断中: Story = {
  decorators: [remembered({ ...lostPeer, name: "long-pc-name-".repeat(5).slice(0, 64) })],
  play: askRevoke,
};

const askAllow: Story["play"] = async () => {
  await userEvent.click(await screen.findByRole("button", { name: "許可する" }));
};

export const 送信を許可している相手: Story = { decorators: [remembered({ ...connectedPeer, acceptsSend: true })] };

export const 送信の許可の確かめ: Story = { decorators: [remembered(connectedPeer)], play: askAllow };

// バックエンドは保存に失敗しても止めるので、許可していない表示のまま、やり直せる
let stopped = false;
export const 送信の許可をやめる失敗: Story = {
  decorators: [
    withApi({
      remoteStatus: async () => ({ ...sampleRemote, peers: [{ ...connectedPeer, acceptsSend: !stopped }] }),
      setRemoteSend: () => {
        stopped = true;
        return Promise.reject(
          new ApiError(
            "conflict",
            "いまの状態ではできません: いまは送信を止めています。保存できなかったので、このまま tsumugi を開き直すと許可に戻ります。もう一度試してください",
          ),
        );
      },
    }),
  ],
  // 開き直したときも、許可している状態から始める
  beforeEach: () => {
    stopped = false;
  },
  play: async () => {
    await userEvent.click(await screen.findByRole("button", { name: "許可をやめる" }));
  },
};

const askAddress: Story["play"] = async () => {
  await userEvent.click(await screen.findByRole("button", { name: "アドレスを変更" }));
};

export const アドレスの変更_接続中: Story = {
  decorators: [remembered({ ...connectedPeer, address: "192.168.1.10" })],
  play: askAddress,
};

export const アドレスの変更_切断中: Story = {
  decorators: [remembered({ ...lostPeer, address: "192.168.1.10" })],
  play: askAddress,
};

export const アドレスの変更_失敗: Story = {
  decorators: [
    withApi({
      remoteStatus: async () => ({ ...sampleRemote, peers: [{ ...lostPeer, address: "192.168.1.10" }] }),
      changeRemoteAddress: () =>
        Promise.reject(
          new ApiError("conflict", "いまの状態ではできません: アドレスを保存できませんでした。もう一度試してください"),
        ),
    }),
  ],
  play: async (context) => {
    await askAddress(context);
    await userEvent.click(await screen.findByRole("button", { name: "変更" }));
  },
};

export const 使えない: Story = {
  decorators: [
    withApi({
      remoteStatus: async () => ({
        ...sampleRemote,
        blocked:
          "この PC で、別の tsumugi がリモート接続を使っています。そちらを終えると、1 分ほどで使えるようになります",
      }),
    }),
  ],
};

export const 待ち受けられない: Story = {
  decorators: [
    withApi({
      remoteStatus: async () => ({
        ...sampleRemote,
        peers: [lostPeer],
        listenError: "ポート 28460 で待ち受けられません",
      }),
    }),
  ],
};

const askRenew: Story["play"] = async () => {
  await userEvent.click(await screen.findByRole("button", { name: "鍵を再作成" }));
};

const renewable =
  (...peers: (typeof sampleRemote)["peers"]) =>
  async () => ({
    ...sampleRemote,
    peers,
    canRenewKey: true,
  });

export const 鍵の再作成の確かめ: Story = {
  decorators: [withApi({ remoteStatus: renewable(connectedPeer, lostPeer) })],
  play: askRenew,
};

export const 鍵の再作成の確かめ_相手なし: Story = {
  decorators: [withApi({ remoteStatus: renewable() })],
  play: askRenew,
};

// 長い一覧は中でスクロールする。名前は 64 文字で、途中で折り返す
export const 鍵の再作成の確かめ_相手が多い: Story = {
  decorators: [
    withApi({
      remoteStatus: renewable(
        ...Array.from({ length: 10 }, (_, i) => ({
          ...lostPeer,
          id: `peer-${i}`,
          name: "long-pc-name-".repeat(5).slice(0, 64),
        })),
      ),
    }),
  ],
  play: askRenew,
};

export const 鍵の再作成の確かめ_壊れている: Story = {
  decorators: [
    withApi({
      remoteStatus: async () => ({
        ...sampleRemote,
        blocked: "この PC の鍵か、覚えた相手の記録を読めないので、リモート接続を使えません。ほかの機能は使えます",
        canRenewKey: true,
      }),
    }),
  ],
  play: askRenew,
};

export const 鍵の再作成の失敗: Story = {
  decorators: [
    withApi({
      remoteStatus: renewable(connectedPeer),
      renewRemoteKey: () =>
        Promise.reject(
          new ApiError("conflict", "いまの状態ではできません: 鍵を消せませんでした。もう一度試してください"),
        ),
    }),
  ],
  play: async (context) => {
    await askRenew(context);
    await userEvent.click(await screen.findByRole("button", { name: "再作成" }));
  },
};
