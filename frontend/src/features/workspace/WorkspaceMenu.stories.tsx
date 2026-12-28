import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import type { WorkspaceView } from "../../api/client";
import { onlyLocal } from "../../app/machines";
import { sampleIncompatible, sampleLocal, sampleOffline, sampleWindows, sampleWsl } from "../../testing/fakeRemote";
import { sampleManyWorkspaces, sampleTree } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { Button } from "../../ui/Button";
import { WorkspaceMenu } from "./WorkspaceMenu";

const local = (workspaces: WorkspaceView[]) => [{ machine: onlyLocal, workspaces }];

const meta: Meta<typeof WorkspaceMenu> = {
  title: "features/WorkspaceMenu",
  component: WorkspaceMenu,
  decorators: [withApi()],
  args: {
    trigger: <Button variant="ghost">切り替える</Button>,
    onPick: () => {},
    onNew: () => {},
    onClose: () => {},
    onEditPolicy: () => {},
    onOpenPolicy: () => {},
    onToggleSpecReview: () => {},
    onToggleSandbox: () => {},
    onRename: () => {},
  },
  // 開いた状態から始める
  render: function Opened(args) {
    const [open, setOpen] = useState(true);
    return (
      <div className="flex p-6">
        <WorkspaceMenu {...args} open={open} onOpenChange={setOpen} />
      </div>
    );
  },
};
export default meta;

type Story = StoryObj<typeof WorkspaceMenu>;

export const 通常: Story = { args: { machines: local(sampleTree), current: sampleTree[0] } };

// 6 個以上なので絞り込む欄が出る
export const ワークスペースが7つ: Story = {
  args: { machines: local(sampleManyWorkspaces), current: sampleManyWorkspaces[2] },
};

// spec の承認を求めないワークスペースでは、「spec の承認: オフ」を出す
export const specの承認を求めない: Story = {
  args: { machines: local(sampleTree), current: { ...sampleTree[0], specReview: false } },
};

// サンドボックスを使わないワークスペースでは、「サンドボックス: オフ」を出す
export const サンドボックスを使わない: Story = {
  args: { machines: local(sampleTree), current: { ...sampleTree[0], sandbox: false } },
};

// Windows では「サンドボックスなし」を出し、選べない
export const Windows: Story = {
  args: { machines: local(sampleTree), current: sampleTree[0] },
  decorators: [withApi({}, { platform: "windows" })],
};

// PC ごとの見出しと状態。見ている PC(win-desktop)では「方針を開く」とサンドボックスを出さない
export const 複数のPC: Story = {
  args: {
    machines: [
      { machine: sampleLocal, workspaces: sampleTree },
      { machine: sampleWindows, workspaces: [sampleTree[0]] },
      { machine: sampleWsl, workspaces: [sampleTree[1]] },
      { machine: sampleOffline, workspaces: [] },
      { machine: sampleIncompatible, workspaces: [] },
    ],
    current: sampleTree[0],
  },
  decorators: [withApi({}, { machine: sampleWindows })],
};
