import type { Meta, StoryObj } from "@storybook/react-vite";
import type { PlanUsageView } from "../../api/client";
import { withApi } from "../../testing/StoryProviders";
import { PlanUsage } from "./PlanUsage";

const meta: Meta<typeof PlanUsage> = {
  title: "features/PlanUsage",
  component: PlanUsage,
  decorators: [
    (Story) => (
      <div className="w-[260px]">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof PlanUsage>;

const hoursLater = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

const usage: PlanUsageView = {
  known: true,
  fiveHour: { known: true, percent: 42, resetsAt: hoursLater(2) },
  weekly: { known: true, percent: 63, resetsAt: hoursLater(72) },
  takenAt: new Date().toISOString(),
};

export const 通常: Story = { decorators: [withApi({ planUsage: async () => usage })] };

export const 週の枠が取れない: Story = {
  decorators: [withApi({ planUsage: async () => ({ ...usage, weekly: { known: false, percent: 0, resetsAt: "" } }) })],
};

// 何も描かない
export const 空: Story = { decorators: [withApi()] };

// 何も描かず、通知も出さない
export const 読み込み失敗: Story = {
  decorators: [
    withApi({
      planUsage: async () => {
        throw new Error("取得できませんでした");
      },
    }),
  ],
};
