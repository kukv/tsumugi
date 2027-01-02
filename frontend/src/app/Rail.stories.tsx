import type { Meta, StoryObj } from "@storybook/react-vite";
import { Inbox, ListTodo } from "lucide-react";
import { Rail } from "./Rail";

const meta: Meta<typeof Rail> = {
  title: "app/Rail",
  component: Rail,
  args: {
    items: [
      { view: "tasks", label: "タスク", icon: ListTodo },
      { view: "waiting", label: "対応待ち", icon: Inbox, badge: 2 },
    ],
    current: "tasks",
    lowered: true,
    divided: true,
    onSelect: () => {},
    onSettings: () => {},
  },
  decorators: [
    (Story) => (
      <div className="flex h-svh">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof Rail>;

export const 通常: Story = {};

export const リモート接続がオン: Story = { args: { remote: { connected: 0, onOpen: () => {} } } };

export const 相手が接続中: Story = { args: { remote: { connected: 2, onOpen: () => {} } } };
