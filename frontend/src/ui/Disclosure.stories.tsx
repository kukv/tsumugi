import type { Meta, StoryObj } from "@storybook/react-vite";
import { Disclosure } from "./Disclosure";

const meta: Meta<typeof Disclosure> = { title: "ui/Disclosure", component: Disclosure };
export default meta;

// 初めはたたんである。押すと開く
export const Default: StoryObj<typeof Disclosure> = {
  render: () => (
    <div className="w-[620px] p-6">
      <Disclosure
        summary={
          <>
            <span className="shrink-0">作業 3 件</span>
            <span className="min-w-0 truncate text-idle">
              Bash rg redirect_uris ・ Edit main.tf ・ Bash terraform plan
            </span>
          </>
        }
      >
        <p className="m-0 font-mono text-xs">中身</p>
      </Disclosure>
    </div>
  ),
};

// 枠と地なし。会話の中の作業のまとまりに使う
export const Quiet: StoryObj<typeof Disclosure> = {
  render: () => (
    <div className="w-[620px] bg-surface p-6">
      <Disclosure
        quiet
        summary={
          <>
            <span className="shrink-0">作業 3 件</span>
            <span className="min-w-0 truncate text-idle">
              Bash rg redirect_uris ・ Edit main.tf ・ Bash terraform plan
            </span>
          </>
        }
      >
        <p className="m-0 font-mono text-xs">中身</p>
      </Disclosure>
    </div>
  ),
};
