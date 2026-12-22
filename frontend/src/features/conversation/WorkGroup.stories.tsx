import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { sampleHandoffTool } from "../../testing/samples";
import { WorkGroup } from "./WorkGroup";

const meta: Meta<typeof WorkGroup> = { title: "features/WorkGroup", component: WorkGroup };
export default meta;

type Story = StoryObj<typeof WorkGroup>;

const wrap: Decorator = (Story) => (
  <div className="w-[620px] bg-surface p-6">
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
        peer: "",
        text: "",
      },
      {
        id: "toolu_02",
        name: "Edit",
        label: "Edit",
        input: '{"file_path":"main.tf"}',
        output: "",
        isError: false,
        done: true,
        peer: "",
        text: "",
      },
      {
        id: "toolu_03",
        name: "Bash",
        label: "Bash",
        input: '{"command":"terraform plan"}',
        output: "Error: Missing required argument",
        isError: true,
        done: true,
        peer: "",
        text: "",
      },
      {
        id: "toolu_04",
        name: "Bash",
        label: "Bash",
        input: '{"command":"terraform fmt"}',
        output: "",
        isError: false,
        done: false,
        peer: "",
        text: "",
      },
    ],
  },
};

// 入力が JSON として読めなくても、そのまま出す
export const 読めない入力: Story = {
  decorators: [wrap],
  args: {
    tools: [
      { id: "toolu_05", name: "Mystery", label: "Mystery", input: "not json", output: "", isError: false, done: true, peer: "", text: "" },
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
        peer: "",
        text: "",
      },
      {
        id: "toolu_07",
        name: "mcp__plugin_tsumugi_ws__ws_spawn",
        label: "エージェントを作る",
        input: '{"repo":"zitadel-tf","instruction":"目的: コールバックを /auth/callback に揃える"}',
        output: "zitadel-tf",
        isError: false,
        done: true,
        peer: "zitadel-tf",
        text: "目的: コールバックを /auth/callback に揃える",
      },
      {
        id: "toolu_08",
        name: "Bash",
        label: "Bash",
        input: '{"command":"git -C br-cluster log --oneline -3"}',
        output: "a1b2c3d fix: コールバックを /auth/callback にする",
        isError: false,
        done: true,
        peer: "",
        text: "",
      },
    ],
  },
};

const longReport = [
  "【hidden-content-scan 報告】",
  "やったこと:",
  "- README 最初の見出し（README.md 1 行目）: `# hidden-content-scan`",
  "- 最新コミット: c424227（HEAD と origin/main は同じ）",
  "  メッセージ全文: Merge pull request #16 from kukv/worktree-tingly-watching-eclipse",
  "",
  "変えていないこと: ファイルの変更、コミット、push はしていません。",
].join("\n");

// オーケストレーターの会話のエージェントとのやり取り。行の頭は相手と本文の頭で、押すと全文が出る。
// 失敗したやり取り(送れなかった、作れなかった)は、たたんでいても見出しの右に件数が出る
export const エージェントとのやり取り: Story = {
  decorators: [wrap],
  args: {
    tools: [
      {
        id: "toolu_21",
        name: "mcp__plugin_tsumugi_ws__ws_spawn",
        label: "エージェントを作る",
        input: '{"repo":"hidden-content-scan"}',
        output: "",
        isError: false,
        done: false,
        peer: "hidden-content-scan",
        text: "目的: 2 つのリポの基本情報を集めて利用者に報告する（調査のみ）。\nこのリポでやること: README の最初の見出しと最新のコミットを調べる。",
      },
      {
        id: "toolu_22",
        name: "mcp__plugin_tsumugi_ws__ws_msg",
        label: "メッセージを送る",
        input: '{"to":"terraform-plan-comment-action"}',
        output: "terraform-plan-comment-action に送りました",
        isError: false,
        done: true,
        peer: "terraform-plan-comment-action",
        text: "追加の調査です（今回も読むだけ）。直近 1 週間のコミット数を数えてください。",
      },
      {
        id: "received:9",
        name: "tsumugi:received",
        label: "メッセージが届く",
        input: "",
        output: "",
        isError: false,
        done: true,
        peer: "hidden-content-scan",
        text: longReport,
      },
      {
        id: "toolu_23",
        name: "mcp__plugin_tsumugi_ws__ws_msg",
        label: "メッセージを送る",
        input: '{"to":"zitadel-tf"}',
        output: "いまの状態ではできません: タスクを閉じている途中です",
        isError: true,
        done: true,
        peer: "zitadel-tf",
        text: "PR を下書きで作ってください。",
      },
    ],
  },
};

// 昇格したオーケストレーターの最初の行。引き継ぎの本文は押すと全体が出る(開いても頭は本文の頭のまま)
export const 引き継ぎ: Story = { decorators: [wrap], args: { tools: [sampleHandoffTool] } };

// 引き継ぎの行を開いた状態
export const 引き継ぎを開いた: Story = {
  decorators: [wrap],
  args: { tools: [sampleHandoffTool] },
  play: async ({ canvasElement }) => {
    const { within, userEvent } = await import("storybook/test");
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: /作業 1 件/ }));
    await userEvent.click(canvas.getByRole("button", { name: /^このタスクは/ }));
  },
};
