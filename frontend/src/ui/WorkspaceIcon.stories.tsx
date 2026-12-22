import type { Meta, StoryObj } from "@storybook/react-vite";
import { WorkspaceIcon } from "./WorkspaceIcon";

const meta: Meta<typeof WorkspaceIcon> = { title: "ui/WorkspaceIcon", component: WorkspaceIcon };
export default meta;

const names = ["home-lab", "infra", "tsumugi", "docs", "blog", "ops"];

export const 色と状態: StoryObj<typeof WorkspaceIcon> = {
  render: () => (
    <div className="flex flex-col gap-4 bg-ground p-6">
      {[
        ["通常", false, false],
        ["選択中", true, false],
        ["返事待ち", false, true],
        ["選択中・返事待ち", true, true],
      ].map(([label, selected, waiting]) => (
        <div key={String(label)} className="flex items-center gap-3">
          <span className="w-32 text-xs text-ink-sub">{String(label)}</span>
          {names.map((name, i) => (
            <WorkspaceIcon key={name} name={name} colorIndex={i} selected={Boolean(selected)} waiting={Boolean(waiting)} onClick={() => {}} />
          ))}
        </div>
      ))}
    </div>
  ),
};
