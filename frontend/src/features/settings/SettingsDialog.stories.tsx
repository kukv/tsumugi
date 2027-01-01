import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { ApiError, type SettingsView } from "../../api/client";
import { failing, pending } from "../../testing/fakeApi";
import { sampleBothAISettings, sampleKinds, sampleSettings } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { autoChoice } from "../model/labels";
import { SettingsDialog } from "./SettingsDialog";

const meta: Meta<typeof SettingsDialog> = {
  title: "features/SettingsDialog",
  component: SettingsDialog,
  args: { open: true, onOpenChange: () => {} },
};
export default meta;

type Story = StoryObj<typeof SettingsDialog>;

export const 通常: Story = { decorators: [withApi()] };

// 置き場所の下にリポジトリが無い。全部外すか 0 個にすると保存できない
export const 空: Story = { decorators: [withApi({ checkLocation: async () => ({ exists: true, repos: 0 }) })] };

export const リモート接続がオン: Story = {
  decorators: [withApi({ settings: async () => ({ ...sampleSettings, remote: true }) })],
};

export const 読み込み中: Story = { decorators: [withApi({ settings: pending })] };

export const 読み込み失敗: Story = { decorators: [withApi({ settings: failing })] };

// 置き場所を外して「保存」を押すと、バックエンドの検証の文が欄の下に出る
export const 保存できない: Story = {
  decorators: [
    withApi({
      saveLocations: () =>
        Promise.reject(new ApiError("validation", "入力が正しくありません: 置き場所を指定してください")),
    }),
  ],
};

// 自動で選ぶための、AI ごとのモデル、優先、閾値も出る
export const AIが両方オン: Story = { decorators: [withApi({ settings: async () => sampleBothAISettings })] };

// 新しいタスクのエージェントの初期値が「自動」
export const エージェントが自動: Story = {
  decorators: [
    withApi({
      settings: async () => ({ ...sampleBothAISettings, ai: { ...sampleBothAISettings.ai, agent: autoChoice } }),
    }),
  ],
};

// 作業の種類ごとのモデルを変えた設定
const withKinds: SettingsView = {
  ...sampleBothAISettings,
  ai: {
    ...sampleBothAISettings.ai,
    claude: {
      enabled: true,
      model: "opus",
      effort: "medium",
      kinds: {
        ...sampleKinds,
        design: { model: "opus", effort: "high" },
        review: { model: "", effort: "high" },
      },
    },
  },
};

const openKinds: Story["play"] = async ({ canvasElement }) => {
  const body = within(canvasElement.ownerDocument.body);
  const [first] = await body.findAllByRole("button", { name: /作業の種類ごとのモデル/ });
  if (first) await userEvent.click(first);
};

// たたんでいても、変えた種類が見出しに出る
export const 種類ごとのモデル: Story = { decorators: [withApi({ settings: async () => withKinds })] };

export const 種類ごとのモデルを開く: Story = { ...種類ごとのモデル, play: openKinds };

// 使用率で選ぶための欄は出ない
export const AIが1つで種類ごとのモデルを開く: Story = {
  decorators: [
    withApi({
      settings: async () => ({
        ...withKinds,
        ai: { ...withKinds.ai, openai: { ...withKinds.ai.openai, enabled: false }, agent: autoChoice },
      }),
    }),
  ],
  play: openKinds,
};

// Codex を使えない OS
export const Codexを使えない: Story = {
  decorators: [
    withApi({ settings: async () => ({ ...sampleSettings, codexUnavailable: "Windows ではまだ使えません" }) }),
  ],
};

// 動いている会話がある AI をオフにして保存すると、止めてよいかを確かめる
export const AIをオフにする確かめ: Story = {
  decorators: [withApi({ settings: async () => sampleBothAISettings })],
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("checkbox", { name: "Claude を使う" }));
    await userEvent.click(body.getByRole("button", { name: "保存" }));
  },
};
