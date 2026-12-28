import type { Meta, StoryObj } from "@storybook/react-vite";
import { ErrorText } from "./ErrorText";

const meta: Meta<typeof ErrorText> = { title: "ui/ErrorText", component: ErrorText };
export default meta;

export const Sizes: StoryObj<typeof ErrorText> = {
  render: () => (
    <div className="flex w-96 flex-col gap-3 p-6">
      <ErrorText>保存できません</ErrorText>
      <ErrorText size="2xs">送信できません</ErrorText>
    </div>
  ),
};
