import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import type { SettingsView } from "../../api/client";
import { sampleBothAISettings, sampleKinds, sampleSettings } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { autoChoice } from "../model/labels";
import { AIPage } from "./AIPage";

const meta: Meta<typeof AIPage> = {
  title: "features/AIPage",
  component: AIPage,
  parameters: { layout: "padded" },
  args: { onDirtyChange: () => {} },
};
export default meta;

type Story = StoryObj<typeof AIPage>;

export const 通常: Story = { decorators: [withApi()] };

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
