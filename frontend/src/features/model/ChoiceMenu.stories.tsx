import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ComponentProps, useState } from "react";
import { userEvent, within } from "storybook/test";
import { failing } from "../../testing/fakeApi";
import { withApi } from "../../testing/StoryProviders";
import { ChoiceMenu } from "./ChoiceMenu";
import { autoChoice } from "./labels";

type Props = Omit<ComponentProps<typeof ChoiceMenu>, "onChoose" | "onChooseAuto"> & { right?: boolean; auto?: boolean };

// 選ぶと、ボタンの文字が変わる。right なら、右に場所が無い位置に置く。auto なら「自動」も出す
function Demo({ right = false, auto = false, choice: initial, ...rest }: Props) {
  const [choice, setChoice] = useState(initial);
  return (
    <div className={right ? "flex h-[420px] justify-end" : "flex h-[420px] pl-40"}>
      <ChoiceMenu
        {...rest}
        choice={choice}
        onChoose={setChoice}
        onChooseAuto={auto ? () => setChoice(autoChoice) : undefined}
      />
    </div>
  );
}

const meta: Meta<typeof Demo> = {
  title: "features/ChoiceMenu",
  component: Demo,
  args: {
    label: "モデル",
    choice: { ai: "claude", model: "opus", effort: "high" },
    ais: ["claude", "openai"],
    applied: { model: "Opus 5.6", effort: "medium" },
  },
  decorators: [withApi()],
};
export default meta;

type Story = StoryObj<typeof Demo>;

// 名前の順に押して開く
const open =
  (...names: string[]): Story["play"] =>
  async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button"));
    const body = within(canvasElement.ownerDocument.body);
    for (const name of names) await userEvent.click(await body.findByRole("menuitem", { name }));
  };

export const 閉じた状態: Story = {};

export const AIの一覧: Story = { play: open() };

export const モデルの一覧: Story = { play: open("Claude") };

export const エフォートの一覧: Story = { play: open("Claude", "Opus") };

export const 既定の中身: Story = {
  args: { choice: { ai: "claude", model: "", effort: "" } },
  play: open("Claude", "既定（Opus 5.6）"),
};

// 右に場所が無ければ左に開く
export const 左に開く: Story = { args: { right: true }, play: open("Claude", "Opus") };

// Haiku には > が付かず、選ぶと決まる
export const エフォートの無いモデル: Story = {
  args: { choice: { ai: "claude", model: "haiku", effort: "" } },
  play: open("Claude"),
};

// もう一方の AI は選べない
export const 始まった会話: Story = { args: { started: true }, play: open() };

// これから作るエージェント用。先頭の「自動」は、選ぶとすぐ決まる
export const 自動を選べる: Story = { args: { auto: true }, play: open() };

// AI が 1 つなら、自動で決まるのはモデルだけ
export const AIが1つで自動を選べる: Story = { args: { auto: true, ais: ["claude"] }, play: open() };

export const 自動を選んだ: Story = { args: { auto: true, choice: autoChoice }, play: open() };

export const OpenAI: Story = { args: { choice: { ai: "openai", model: "gpt-5.5", effort: "low" } } };

// 設定の、AI ごとのモデルを選ぶところ
export const モデルから選ぶ: Story = { args: { ais: ["claude"], skipAI: true }, play: open("Opus") };

export const 読み込み失敗: Story = { decorators: [withApi({ models: failing })], play: open("Claude") };
