import type { Meta, StoryObj } from "@storybook/react-vite";
import { failing } from "../testing/fakeApi";
import { sampleWarnings } from "../testing/samples";
import { withApi } from "../testing/StoryProviders";
import { WarningBanner } from "./WarningBanner";

const meta: Meta<typeof WarningBanner> = { title: "app/WarningBanner", component: WarningBanner };
export default meta;

type Story = StoryObj<typeof WarningBanner>;

export const 通常: Story = { decorators: [withApi({ warnings: async () => sampleWarnings })] };

// 警告が無ければ何も出さない
export const 空: Story = { decorators: [withApi({ warnings: async () => [] })] };

// 読めなかったときも何も出さない(帯は補助の情報なので画面を止めない)
export const 読み込み失敗: Story = { decorators: [withApi({ warnings: failing })] };
