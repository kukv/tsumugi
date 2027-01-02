import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ComponentProps, useState } from "react";
import { userEvent, within } from "storybook/test";
import { failing, pending } from "../../testing/fakeApi";
import { sampleTree } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { SettingsView } from "./SettingsView";

function Settings(args: ComponentProps<typeof SettingsView>) {
  const [page, setPage] = useState(args.page);
  return (
    <main className="flex h-svh flex-col bg-surface text-ink">
      <header className="shrink-0 border-b border-line px-4 py-3">
        <h1 className="m-0 text-ui font-semibold">設定</h1>
      </header>
      <SettingsView {...args} page={page} onPage={setPage} />
    </main>
  );
}

const meta: Meta<typeof SettingsView> = {
  title: "features/SettingsView",
  component: SettingsView,
  render: (args) => <Settings key={args.page.kind} {...args} />,
  parameters: { layout: "fullscreen" },
  args: {
    page: { kind: "general" },
    workspaces: sampleTree,
    onPage: () => {},
    onDirtyChange: () => {},
    onOpenDialog: () => {},
    onOpenPolicy: () => {},
  },
};
export default meta;

type Story = StoryObj<typeof SettingsView>;
export const 通常: Story = { decorators: [withApi()] };
export const ワークスペースが空: Story = { args: { workspaces: [] }, decorators: [withApi()] };
export const 読み込み中: Story = { decorators: [withApi({ settings: pending })] };
export const 読み込み失敗: Story = { decorators: [withApi({ settings: failing })] };
export const 変更を破棄する確かめ: Story = {
  decorators: [withApi()],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const field = await canvas.findByRole("spinbutton", { name: "クローズ済みのエージェントを残す数" });
    await userEvent.clear(field);
    await userEvent.type(field, "20");
    await userEvent.click(canvas.getByRole("button", { name: "置き場所" }));
  },
};
