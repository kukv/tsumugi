import type { Meta, StoryObj } from "@storybook/react-vite";
import { Card } from "./Card";

const meta: Meta<typeof Card> = { title: "ui/Card", component: Card };
export default meta;

export const Tones: StoryObj<typeof Card> = {
  render: () => (
    <div className="flex w-[620px] flex-col gap-3 p-6">
      <Card>
        <p className="m-0">通常の面</p>
      </Card>
      <Card tone="warning">
        <p className="m-0 text-xs text-waiting">実行の許可を求めています</p>
      </Card>
    </div>
  ),
};
