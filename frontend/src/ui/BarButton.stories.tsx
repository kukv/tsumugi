import type { Meta, StoryObj } from "@storybook/react-vite";
import { Inbox, PanelLeft, SquarePen, SquareTerminal } from "lucide-react";
import { BarButton } from "./BarButton";

const meta: Meta<typeof BarButton> = { title: "ui/BarButton", component: BarButton };
export default meta;

export const 状態: StoryObj<typeof BarButton> = {
  render: () => (
    <div className="flex items-center gap-1 p-6">
      <BarButton icon={PanelLeft} label="サイドバー" hint="⌘⇧S" pressed />
      <BarButton icon={Inbox} label="返事待ち" />
      <BarButton icon={Inbox} label="返事待ち" badge={2} />
      <BarButton icon={Inbox} label="返事待ち" badge={12} />
      <BarButton icon={SquarePen} label="新しいタスク" />
      <BarButton icon={SquareTerminal} label="ターミナルで開く" disabled />
    </div>
  ),
};
