import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { GrowingTextArea } from "./GrowingTextArea";

function Demo({ size, initial }: { size: "md" | "lg"; initial: string }) {
  const [value, setValue] = useState(initial);
  return (
    <div className="w-96 rounded-card border border-edge bg-surface-2 p-2">
      <GrowingTextArea
        size={size}
        aria-label="指示"
        placeholder="指示を入力"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
    </div>
  );
}

const meta: Meta<typeof Demo> = { title: "ui/GrowingTextArea", component: Demo };
export default meta;
type Story = StoryObj<typeof Demo>;

export const Empty: Story = { args: { size: "md", initial: "" } };
export const Lines: Story = { args: { size: "md", initial: "1 行目\n2 行目\n3 行目" } };
// 上限まで伸びたら、欄の中でスクロールする
export const Full: Story = {
  args: { size: "lg", initial: Array.from({ length: 30 }, (_, i) => `${i + 1} 行目`).join("\n") },
};
