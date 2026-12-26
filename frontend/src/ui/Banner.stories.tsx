import type { Meta, StoryObj } from "@storybook/react-vite";
import { Banner } from "./Banner";
import { Button } from "./Button";

const meta: Meta<typeof Banner> = { title: "ui/Banner", component: Banner };
export default meta;

export const Tones: StoryObj<typeof Banner> = {
  render: () => (
    <div className="flex w-[560px] flex-col gap-3 p-6">
      <Banner tone="warning">
        動作を確認した Claude Code は 2.1.353 です（いまは 2.1.400）。動きが違うかもしれません。
      </Banner>
      <Banner tone="danger">
        同梱プラグインを設置できませんでした。エージェントの縛りが効かない可能性があります。
      </Banner>
      <Banner onDismiss={() => {}}>タスクを閉じました</Banner>
      <Banner
        onDismiss={() => {}}
        action={
          <Button variant="ghost" size="sm">
            開く
          </Button>
        }
      >
        warden-tf が返事を待っています
      </Banner>
    </div>
  ),
};
