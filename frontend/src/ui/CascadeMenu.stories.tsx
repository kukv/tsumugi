import type { Meta, StoryObj } from "@storybook/react-vite";
import { Ellipsis } from "lucide-react";
import { BarButton } from "./BarButton";
import { CascadeItem, CascadeMenu, CascadeSub } from "./CascadeMenu";

const meta: Meta<typeof CascadeMenu> = { title: "ui/CascadeMenu", component: CascadeMenu };
export default meta;

// 選んでいる項目、次の一覧がある項目、押せない項目
export const 通常: StoryObj<typeof CascadeMenu> = {
  render: () => (
    <div className="flex h-60 justify-center p-6">
      <CascadeMenu defaultOpen trigger={<BarButton icon={Ellipsis} label="メニュー" />}>
        <CascadeSub
          current
          items={
            <>
              <CascadeItem current onSelect={() => {}}>
                東京
              </CascadeItem>
              <CascadeItem onSelect={() => {}}>大阪</CascadeItem>
            </>
          }
        >
          日本
        </CascadeSub>
        <CascadeSub disabled note="準備中" items={null}>
          海外
        </CascadeSub>
        <CascadeItem onSelect={() => {}}>とても長い名前の項目は、途中で切って出す</CascadeItem>
      </CascadeMenu>
    </div>
  ),
};
