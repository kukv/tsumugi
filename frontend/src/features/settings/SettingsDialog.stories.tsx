import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ComponentProps, useState } from "react";
import { userEvent, within } from "storybook/test";
import { failing, pending } from "../../testing/fakeApi";
import { sampleTree } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { SettingsDialog } from "./SettingsDialog";

function Settings(args: ComponentProps<typeof SettingsDialog>) {
  const [page, setPage] = useState(args.page);
  return <SettingsDialog {...args} page={page} onPage={setPage} />;
}

const meta: Meta<typeof SettingsDialog> = {
  title: "features/SettingsDialog",
  component: SettingsDialog,
  render: (args) => <Settings key={args.page.kind} {...args} />,
  parameters: { layout: "fullscreen" },
  args: {
    page: { kind: "general" },
    workspaces: sampleTree,
    onPage: () => {},
    onClose: () => {},
    onOpenDialog: () => {},
    onOpenPolicy: () => {},
  },
};
export default meta;

type Story = StoryObj<typeof SettingsDialog>;
export const 通常: Story = { decorators: [withApi()] };
// 中身がいちばん長いページで、分類と中身が別々に送れることも見る
export const 狭い窓: Story = {
  args: { page: { kind: "ai" } },
  decorators: [withApi()],
  parameters: {
    viewport: { options: { narrow: { name: "狭い窓", styles: { width: "520px", height: "420px" } } } },
  },
  globals: { viewport: { value: "narrow" } },
};
export const ワークスペースが空: Story = { args: { workspaces: [] }, decorators: [withApi()] };
export const 読み込み中: Story = { decorators: [withApi({ settings: pending })] };
export const 読み込み失敗: Story = { decorators: [withApi({ settings: failing })] };
export const 変更を破棄する確かめ: Story = {
  decorators: [withApi()],
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const field = await body.findByRole("spinbutton", { name: "クローズ済みのエージェントを残す数" });
    await userEvent.clear(field);
    await userEvent.type(field, "20");
    await userEvent.click(body.getByRole("button", { name: "置き場所" }));
  },
};
