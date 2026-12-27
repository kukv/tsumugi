import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { failing, pending } from "../../testing/fakeApi";
import { sampleAttachmentItem } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { MessageEditor } from "./MessageEditor";

const meta: Meta<typeof MessageEditor> = {
  title: "features/MessageEditor",
  component: MessageEditor,
  args: {
    agentId: "a1",
    messageId: "m1",
    text: "redirect_uris に末尾スラッシュ付きの URL を足して",
    attachments: [],
    onSent: () => {},
    onCancel: () => {},
  },
  decorators: [
    (Story) => (
      <div className="flex w-[780px] flex-col bg-surface p-6">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof MessageEditor>;

const send: Story["play"] = async ({ canvasElement }) => {
  await userEvent.click(within(canvasElement).getByRole("button", { name: "送信" }));
};

export const 編集中: Story = { decorators: [withApi()] };

export const 添付あり: Story = {
  args: { attachments: sampleAttachmentItem.attachments },
  decorators: [withApi()],
};

export const 送信中: Story = { decorators: [withApi({ rewrite: pending })], play: send };

export const 失敗: Story = { decorators: [withApi({ rewrite: failing })], play: send };
