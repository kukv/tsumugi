import type { Meta, StoryObj } from "@storybook/react-vite";
import { failing } from "../../testing/fakeApi";
import { sampleBlockers, sampleTask, sampleTree } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { CloseWorkspaceSheet } from "./CloseWorkspaceSheet";

const meta: Meta<typeof CloseWorkspaceSheet> = {
  title: "features/CloseWorkspaceSheet",
  component: CloseWorkspaceSheet,
  args: { workspace: sampleTree[0], onOpenChange: () => {}, onOpenTask: () => {}, onClosed: () => {} },
};
export default meta;

type Story = StoryObj<typeof CloseWorkspaceSheet>;

// fix-warden-login に未コミットと未 push があり、ワークスペースは閉じられない
export const 止まるタスクあり: Story = {
  decorators: [withApi({ checkClose: async (taskId) => (taskId === sampleTask.id ? sampleBlockers : []) })],
};

// どのタスクにも妨げが無い。作業中のエージェントは閉じると止まる
export const 全部閉じられる: Story = { decorators: [withApi()] };

export const タスク0件: Story = {
  args: {
    workspace: {
      name: "empty-ws",
      title: "empty-ws",
      dir: "/Users/me/dev/workspaces/empty-ws",
      repos: [],
      specReview: true,
      sandbox: true,
      groups: [],
      tasks: [],
      archivedTasks: [],
    },
  },
  decorators: [withApi()],
};

export const 調べ直しの失敗: Story = { decorators: [withApi({ checkClose: failing })] };
