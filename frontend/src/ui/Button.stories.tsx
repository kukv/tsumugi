import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./Button";

const variants = [
  ["primary", "送信"],
  ["secondary", "ターミナルで開く"],
  ["ghost", "キャンセル"],
  ["danger", "タスクを閉じる"],
] as const;

const meta: Meta<typeof Button> = { title: "ui/Button", component: Button };
export default meta;

// 種類 × 通常 / 無効 / 読み込み中 / 小
export const Variants: StoryObj<typeof Button> = {
  render: () => (
    <div className="grid grid-cols-[72px_repeat(4,max-content)] items-center gap-2 p-6">
      {variants.map(([variant, text]) => (
        <div key={variant} className="contents">
          <span className="text-xs text-ink-sub">{variant}</span>
          <Button variant={variant}>{text}</Button>
          <Button variant={variant} disabled>
            {text}
          </Button>
          <Button variant={variant} loading>
            {text}
          </Button>
          <Button variant={variant} size="sm">
            {text}
          </Button>
        </div>
      ))}
    </div>
  ),
};
