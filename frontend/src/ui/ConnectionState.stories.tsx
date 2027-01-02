import type { Meta, StoryObj } from "@storybook/react-vite";
import { ConnectionState } from "./ConnectionState";

const meta: Meta<typeof ConnectionState> = { title: "ui/ConnectionState", component: ConnectionState };
export default meta;

export const 一覧: StoryObj<typeof ConnectionState> = {
  render: () => (
    <ul className="m-0 flex list-none flex-col gap-2 p-6">
      <li className="flex items-center gap-2">
        <span>windows-pc</span>
        <ConnectionState connected />
      </li>
      <li className="flex items-center gap-2">
        <span>mac-mini</span>
        <ConnectionState connected={false} />
      </li>
    </ul>
  ),
};
