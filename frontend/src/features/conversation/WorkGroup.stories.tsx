import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { WorkGroup } from "./WorkGroup";

const meta: Meta<typeof WorkGroup> = { title: "features/WorkGroup", component: WorkGroup };
export default meta;

type Story = StoryObj<typeof WorkGroup>;

const wrap: Decorator = (Story) => (
  <div className="w-[620px] p-6">
    <Story />
  </div>
);

// 押すと開き、道具ごとに入力の頭と結果の 1 行目が出る。失敗した結果は危険の色、終わっていないものは「実行中」
export const 通常: Story = {
  decorators: [wrap],
  args: {
    tools: [
      {
        id: "toolu_01",
        name: "Bash",
        input: '{"command":"rg redirect_uris -n"}',
        output: 'main.tf:12:  redirect_uris = ["https://auth.example.com/callback"]',
        isError: false,
        done: true,
      },
      { id: "toolu_02", name: "Edit", input: '{"file_path":"main.tf"}', output: "", isError: false, done: true },
      {
        id: "toolu_03",
        name: "Bash",
        input: '{"command":"terraform plan"}',
        output: "Error: Missing required argument",
        isError: true,
        done: true,
      },
      { id: "toolu_04", name: "Bash", input: '{"command":"terraform fmt"}', output: "", isError: false, done: false },
    ],
  },
};

// 入力が JSON として読めなくても、そのまま出す
export const 読めない入力: Story = {
  decorators: [wrap],
  args: { tools: [{ id: "toolu_05", name: "Mystery", input: "not json", output: "", isError: false, done: true }] },
};
