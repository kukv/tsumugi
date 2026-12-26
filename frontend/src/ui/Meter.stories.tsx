import type { Meta, StoryObj } from "@storybook/react-vite";
import { Meter } from "./Meter";

const meta: Meta<typeof Meter> = { title: "ui/Meter", component: Meter };
export default meta;

const samples = [
  [0, false],
  [42, false],
  [85, true],
  [112, true],
] as const;

export const 割合の一覧: StoryObj<typeof Meter> = {
  render: () => (
    <ul className="m-0 flex w-60 list-none flex-col gap-2 p-6">
      {samples.map(([percent, high]) => (
        <li key={percent} className="flex items-center gap-2">
          <Meter percent={percent} high={high} label={`${percent}% の例`} />
          <span className="w-9 text-right text-2xs text-ink-sub">{percent}%</span>
        </li>
      ))}
    </ul>
  ),
};
