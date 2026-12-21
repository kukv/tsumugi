import type { Meta, StoryObj } from "@storybook/react-vite";
import { Message } from "./Message";

const meta: Meta<typeof Message> = { title: "ui/Message", component: Message };
export default meta;

// あなた / 相手 / 改行を含む長い本文
export const Tones: StoryObj<typeof Message> = {
  render: () => (
    <div className="flex w-[720px] flex-col gap-3.5 p-6">
      <Message author="あなた" initial="あ" tone="user" time="10:43">
        redirect_uris に新しいコールバックを追加して。br-cluster 側は /auth/callback に統一する
      </Message>
      <Message author="zitadel-tf" initial="Z" tone="agent" time="10:47">
        redirect_uri は末尾スラッシュあり・なしのどちらに揃えますか？
      </Message>
      <Message author="zitadel-tf" initial="Z" tone="agent" time="10:52">
        {"main.tf を直しました。\n- redirect_uris に https://auth.example.com/auth/callback を追加\n- terraform plan は 1 to change"}
      </Message>
    </div>
  ),
};
