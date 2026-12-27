import type { Meta, StoryObj } from "@storybook/react-vite";
import { TextArea } from "./TextArea";

const meta: Meta<typeof TextArea> = { title: "ui/TextArea", component: TextArea };
export default meta;

export const States: StoryObj<typeof TextArea> = {
  render: () => (
    <div className="flex w-96 flex-col gap-3 p-6">
      <TextArea label="方針" rows={4} defaultValue={"## リード\n\n- 要件に関わる点は、利用者に上げてください。"} />
      <TextArea label="メモ" rows={3} hint="あとから変更できます" />
      <TextArea label="本文" rows={3} defaultValue="下書き" error="保存できません" />
      <TextArea label="変更できない欄" rows={3} defaultValue="保存中の文" readOnly />
    </div>
  ),
};
