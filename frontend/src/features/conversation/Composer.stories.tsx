import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRef, useState } from "react";
import { userEvent, within } from "storybook/test";
import type { AgentView, ChoiceView, TaskView } from "../../api/client";
import { failing } from "../../testing/fakeApi";
import { sampleAgent, sampleBothAISettings, sampleLead, sampleTask } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { autoChoice } from "../model/labels";
import { Composer } from "./Composer";
import { createDrafts } from "./drafts";

// 書きかけの文と添付は外側が持つ(本番では Shell)
function Written({ agent, initial = "", task = sampleTask }: { agent: AgentView; initial?: string; task?: TaskView }) {
  const [drafts] = useState(() => {
    const d = createDrafts();
    d.set(agent.id, initial);
    return d;
  });
  const inputRef = useRef<HTMLTextAreaElement>(null);
  return <Composer agent={agent} task={task} drafts={drafts} inputRef={inputRef} />;
}

const meta: Meta<typeof Written> = {
  title: "features/Composer",
  component: Written,
  args: { agent: { ...sampleAgent, status: "idle" } },
  decorators: [
    (Story) => (
      <div className="w-full max-w-[780px] bg-surface p-6">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof Written>;

const working: AgentView = { ...sampleAgent, status: "working" };

// 送信は押せない
export const 空: Story = { decorators: [withApi()] };

export const 文あり: Story = {
  args: { initial: "redirect_uris に末尾スラッシュ付きの URL を足して。\nterraform plan の結果も見せて" },
  decorators: [withApi()],
};

// 欄は 220px まで伸び、それより長い文は欄の中でスクロールする
export const 長い文: Story = {
  args: { initial: Array.from({ length: 20 }, (_, i) => `${i + 1}. redirect_uris を確かめる`).join("\n") },
  decorators: [withApi()],
};

// 止めるだけが出る
export const 作業中: Story = { args: { agent: working }, decorators: [withApi()] };

// 作業中でも送れるので、止めると送信が並ぶ
export const 作業中で文あり: Story = {
  args: { agent: working, initial: "PR は下書きで作って" },
  decorators: [withApi()],
};

// 送れなかった理由が欄の下に出る(書いたものは残る)
export const 送信の失敗: Story = {
  args: { initial: "PR は下書きで作って" },
  decorators: [withApi({ send: failing })],
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "送信" }));
  },
};

// / で始めると、欄の上にコマンドの候補が出る。↑↓ で選び、Enter か Tab で入れる
export const コマンドの候補: Story = {
  decorators: [
    withApi(),
    // 候補は欄の上に重なるので、上に場所を空ける
    (Story) => (
      <div className="pt-72">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    await userEvent.type(within(canvasElement).getByRole("textbox"), "/su");
  },
};

// 左端の＋か、貼り付けか、ドロップで付ける。× で外す
export const 添付あり: Story = {
  args: { initial: "この画面を直して" },
  decorators: [withApi()],
  play: async ({ canvasElement }) => {
    await userEvent.upload(within(canvasElement).getByTestId("file-picker"), [
      new File(["x"], "画面.png", { type: "image/png" }),
      new File(["x"], "とても長い名前のサーバーのログファイル-2026-12-27.log"),
    ]);
  },
};

// 閉じた状態
export const モデルとエフォートを選んだとき: Story = {
  args: { agent: { ...working, choice: { ai: "claude", model: "opus", effort: "high" } }, initial: "続けて" },
  decorators: [withApi()],
};

// 「既定」には、実際に使われるものを添える
export const 既定の中身が分かるとき: Story = {
  decorators: [withApi({ appliedModel: async () => ({ model: "Opus 5.6", effort: "medium" }) })],
};

// 対応する段階が無いモデルでは、エフォートを出さない
export const エフォートの無いモデル: Story = {
  args: { agent: { ...sampleAgent, status: "idle", choice: { ai: "claude", model: "haiku", effort: "" } } },
  decorators: [withApi()],
};

// 自分用と、これから作るエージェント用のボタンが並ぶ
export const リードの会話: Story = {
  args: {
    agent: { ...sampleLead, choice: { ai: "claude", model: "opus", effort: "high" } },
    task: { ...sampleTask, spawnChoice: { ai: "claude", model: "haiku", effort: "" } },
  },
  decorators: [withApi()],
};

const longModelChoice: ChoiceView = { ai: "claude", model: "opus", effort: "最高" };

export const 長いモデル名: Story = {
  args: {
    agent: { ...sampleLead, choice: longModelChoice },
    task: { ...sampleTask, spawnChoice: longModelChoice },
  },
  decorators: [
    withApi({
      models: async () => [{ id: "opus", name: "Opus 5.6（1M context）", efforts: ["最高"] }],
    }),
  ],
};

// 「エージェント」のボタンは、選んだ「自動」だけを出す
export const エージェントが自動のリードの会話: Story = {
  args: { agent: sampleLead, task: { ...sampleTask, spawnChoice: autoChoice } },
  decorators: [withApi({ settings: async () => sampleBothAISettings })],
};

// 送信は押せず、理由が欄の下に出る
export const AIがオフの会話: Story = {
  args: { initial: "続けて" },
  decorators: [
    withApi({
      settings: async () => ({
        ...sampleBothAISettings,
        ai: { ...sampleBothAISettings.ai, claude: { ...sampleBothAISettings.ai.claude, enabled: false } },
      }),
    }),
  ],
};
