import type { Meta, StoryObj } from "@storybook/react-vite";
import { Archive, Ellipsis, PenLine, Plus, UserPlus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { BarButton } from "./BarButton";
import { Popover, PopoverItem, PopoverSeparator } from "./Popover";
import { WorkspaceBadge } from "./WorkspaceBadge";

const meta: Meta<typeof Popover> = { title: "ui/Popover", component: Popover };
export default meta;

function Demo({ align, width, children }: { align?: "start" | "end"; width: number; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <div className={align === "end" ? "flex justify-end p-6" : "flex p-6"}>
      <Popover
        label="メニュー"
        align={align}
        width={width}
        open={open}
        onOpenChange={setOpen}
        trigger={<BarButton icon={Ellipsis} label="メニュー" />}
      >
        {children}
      </Popover>
    </div>
  );
}

export const 操作: StoryObj<typeof Popover> = {
  render: () => (
    <Demo width={240}>
      <PopoverItem icon={PenLine} onSelect={() => {}}>
        名前を変える
      </PopoverItem>
      <PopoverItem icon={UserPlus} onSelect={() => {}}>
        エージェントを追加
      </PopoverItem>
      <PopoverSeparator />
      <PopoverItem icon={Archive} onSelect={() => {}}>
        タスクを閉じる
      </PopoverItem>
    </Demo>
  ),
};

export const 選んでいる項目と右揃え: StoryObj<typeof Popover> = {
  render: () => (
    <Demo align="end" width={280}>
      {["home-lab", "infra", "とても長い名前のワークスペースは途中で切る"].map((name, i) => (
        <PopoverItem key={name} current={i === 0} onSelect={() => {}}>
          <span className="flex h-10 items-center gap-2.5">
            <WorkspaceBadge name={name} colorIndex={i} />
            <span className="min-w-0 flex-1 truncate">{name}</span>
            <kbd className="font-sans text-2xs text-ink-sub">⌘{i + 1}</kbd>
          </span>
        </PopoverItem>
      ))}
      <PopoverSeparator />
      <PopoverItem icon={Plus} onSelect={() => {}}>
        新しいワークスペース
      </PopoverItem>
    </Demo>
  ),
};
