import type { Meta, StoryObj } from "@storybook/react-vite";
import { WorkspaceBadge } from "./WorkspaceBadge";

const meta: Meta<typeof WorkspaceBadge> = { title: "ui/WorkspaceBadge", component: WorkspaceBadge };
export default meta;

const names = ["home-lab", "infra", "tsumugi", "docs", "blog", "日本語の名前"];

export const 色: StoryObj<typeof WorkspaceBadge> = {
  render: () => (
    <ul className="m-0 flex list-none flex-col gap-2 p-6">
      {names.map((name, i) => (
        <li key={name} className="flex items-center gap-2.5">
          <WorkspaceBadge name={name} colorIndex={i} />
          <span>{name}</span>
        </li>
      ))}
    </ul>
  ),
};
