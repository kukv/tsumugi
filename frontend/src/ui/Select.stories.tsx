import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Select } from "./Select";

const meta: Meta<typeof Select> = {
  title: "ui/Select",
  component: Select,
  args: {
    label: "グループ",
    options: [
      { value: "auth", label: "認証まわり" },
      { value: "", label: "未分類" },
    ],
  },
  render: function Render(args) {
    const [value, setValue] = useState("auth");
    return <Select {...args} value={value} onChange={setValue} />;
  },
};
export default meta;

type Story = StoryObj<typeof Select>;

export const 通常: Story = {};

export const 選べない: Story = { args: { disabled: true } };
