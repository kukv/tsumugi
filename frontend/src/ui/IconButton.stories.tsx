import type { Meta, StoryObj } from "@storybook/react-vite";
import { X } from "lucide-react";
import { IconButton } from "./IconButton";

const meta: Meta<typeof IconButton> = { title: "ui/IconButton", component: IconButton };
export default meta;

export const 状態: StoryObj<typeof IconButton> = {
  render: () => (
    <div className="flex items-center gap-2 p-6">
      <IconButton label="閉じる" icon={<X aria-hidden="true" className="size-4" strokeWidth={1.8} />} />
      <IconButton label="無効" disabled icon={<X aria-hidden="true" className="size-4" strokeWidth={1.8} />} />
    </div>
  ),
};
