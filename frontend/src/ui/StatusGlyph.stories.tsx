import type { Meta, StoryObj } from "@storybook/react-vite";
import { OrchestratorGlyph, StatusGlyph } from "./StatusGlyph";

const meta: Meta<typeof StatusGlyph> = { title: "ui/StatusGlyph", component: StatusGlyph };
export default meta;

// 文言は画面が出す。ここでは並べて見比べるために添える
const statuses = [
  ["idle", "待機中"],
  ["starting", "作業中"],
  ["working", "作業中"],
  ["waiting", "返事待ち"],
  ["stopped", "停止中"],
  ["terminal", "ターミナルで操作中"],
] as const;

export const エージェント: StoryObj<typeof StatusGlyph> = {
  render: () => (
    <ul className="m-0 flex list-none flex-col gap-2 p-6">
      {statuses.map(([status, label]) => (
        <li key={status} className="flex items-center gap-2">
          <StatusGlyph status={status} />
          <span>{label}</span>
          <code className="text-xs text-ink-sub">{status}</code>
        </li>
      ))}
    </ul>
  ),
};

export const オーケストレーター: StoryObj<typeof StatusGlyph> = {
  render: () => (
    <ul className="m-0 flex list-none flex-col gap-2 p-6">
      {statuses.map(([status, label]) => (
        <li key={status} className="flex items-center gap-2">
          <OrchestratorGlyph status={status} />
          <span>指揮 {label}</span>
          <code className="text-xs text-ink-sub">{status}</code>
        </li>
      ))}
    </ul>
  ),
};
