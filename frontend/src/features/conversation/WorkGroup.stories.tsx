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
        label: "Bash",
        input: '{"command":"rg redirect_uris -n"}',
        output: 'main.tf:12:  redirect_uris = ["https://auth.example.com/callback"]',
        isError: false,
        done: true,
      },
      {
        id: "toolu_02",
        name: "Edit",
        label: "Edit",
        input: '{"file_path":"main.tf"}',
        output: "",
        isError: false,
        done: true,
      },
      {
        id: "toolu_03",
        name: "Bash",
        label: "Bash",
        input: '{"command":"terraform plan"}',
        output: "Error: Missing required argument",
        isError: true,
        done: true,
      },
      {
        id: "toolu_04",
        name: "Bash",
        label: "Bash",
        input: '{"command":"terraform fmt"}',
        output: "",
        isError: false,
        done: false,
      },
    ],
  },
};

// 入力が JSON として読めなくても、そのまま出す
export const 読めない入力: Story = {
  decorators: [wrap],
  args: {
    tools: [
      { id: "toolu_05", name: "Mystery", label: "Mystery", input: "not json", output: "", isError: false, done: true },
    ],
  },
};

// tsumugi の ws の道具は、CLI の名前でなく Go が決めた利用者向けの名前(label)で出す。名前の幅は名前に合わせる
export const ワークスペースの道具: Story = {
  decorators: [wrap],
  args: {
    tools: [
      {
        id: "toolu_06",
        name: "mcp__plugin_tsumugi_ws__ws_ls",
        label: "エージェントの一覧",
        input: "{}",
        output: "br-cluster 作業中",
        isError: false,
        done: true,
      },
      {
        id: "toolu_07",
        name: "mcp__plugin_tsumugi_ws__ws_spawn",
        label: "エージェントを作る",
        input: '{"repo":"zitadel-tf"}',
        output: "zitadel-tf",
        isError: false,
        done: true,
      },
      {
        id: "toolu_08",
        name: "Bash",
        label: "Bash",
        input: '{"command":"git -C br-cluster log --oneline -3"}',
        output: "a1b2c3d fix: コールバックを /auth/callback にする",
        isError: false,
        done: true,
      },
    ],
  },
};
