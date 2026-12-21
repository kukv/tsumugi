import type { Meta, StoryObj } from "@storybook/react-vite";
import { ConversationHeader } from "../features/conversation/ConversationPane";
import { sampleAgent, sampleOrchestrator, sampleTask, sampleTeamAgent, sampleTeamTask } from "../testing/samples";
import { withApi } from "../testing/StoryProviders";
import { TitleBar } from "./TitleBar";

// ツリーを閉じた窓では、左の 84px が信号ボタンの場所(Storybook では空いて見える)
const meta: Meta<typeof TitleBar> = {
  title: "app/TitleBar",
  component: TitleBar,
  args: { treeShown: true, fullscreen: false },
  decorators: [withApi()],
};
export default meta;

type Story = StoryObj<typeof TitleBar>;

export const 会話を選んでいない: Story = {};

export const 会話: Story = {
  render: (args) => (
    <TitleBar {...args}>
      <ConversationHeader task={sampleTask} agent={sampleAgent} onCloseTask={() => {}} />
    </TitleBar>
  ),
};

export const オーケストレーターとの会話: Story = {
  render: (args) => (
    <TitleBar {...args}>
      <ConversationHeader task={sampleTeamTask} agent={sampleOrchestrator} onCloseTask={() => {}} />
    </TitleBar>
  ),
};

export const オーケストレーターとエージェントの会話: Story = {
  render: (args) => (
    <TitleBar {...args}>
      <ConversationHeader task={sampleTeamTask} agent={sampleTeamAgent} onCloseTask={() => {}} />
    </TitleBar>
  ),
};

export const ツリーを畳んだ: Story = { ...会話, args: { treeShown: false } };

export const ターミナルで操作中: Story = {
  render: (args) => (
    <TitleBar {...args}>
      <ConversationHeader task={sampleTask} agent={{ ...sampleAgent, status: "terminal" }} onCloseTask={() => {}} />
    </TitleBar>
  ),
};

// ツリーを閉じた窓。見出しは信号ボタンの右から始まる
export const ツリーを閉じた: Story = {
  args: { treeShown: false },
  render: (args) => (
    <TitleBar {...args}>
      <ConversationHeader task={sampleTask} agent={sampleAgent} onCloseTask={() => {}} />
    </TitleBar>
  ),
};

// 全画面でツリーを閉じた。信号ボタンが隠れるので、見出しは会話の左端(メニュー列の右)から始まる
export const 全画面でツリーを閉じた: Story = {
  args: { treeShown: false, fullscreen: true },
  render: (args) => (
    <TitleBar {...args}>
      <ConversationHeader task={sampleTask} agent={sampleAgent} onCloseTask={() => {}} />
    </TitleBar>
  ),
};
