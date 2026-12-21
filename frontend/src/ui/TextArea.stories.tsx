import type { Meta, StoryObj } from "@storybook/react-vite";
import { TextArea } from "./TextArea";

const meta: Meta<typeof TextArea> = { title: "ui/TextArea", component: TextArea };
export default meta;

export const States: StoryObj<typeof TextArea> = {
  render: () => (
    <div className="flex w-96 flex-col gap-3 p-6">
      <TextArea label="最初の指示" defaultValue="redirect_uris に末尾スラッシュ付きの URL を足して" />
      <TextArea label="あなたとして zitadel-tf に送る" placeholder="メッセージを書く" rows={2} />
      <TextArea label="本文" defaultValue="" error="本文を入力してください" />
      <TextArea label="ターミナルで操作中" defaultValue="" disabled rows={2} />
    </div>
  ),
};
