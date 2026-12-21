import type { Meta, StoryObj } from "@storybook/react-vite";
import { failing } from "../../testing/fakeApi";
import { sampleAgent } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { Composer } from "./Composer";

const meta: Meta<typeof Composer> = {
  title: "features/Composer",
  component: Composer,
  args: { agent: sampleAgent },
  decorators: [
    (Story) => (
      <div className="w-[720px]">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof Composer>;

// ⌘Enter で送信、Enter で改行
export const 通常: Story = { decorators: [withApi()] };

export const ターミナルで操作中: Story = { args: { agent: { ...sampleAgent, status: "terminal" } }, decorators: [withApi()] };

// 書いて送ると、送れなかった文が欄の下に出る(書いたものは残る)
export const 送れない: Story = { decorators: [withApi({ send: failing })] };
