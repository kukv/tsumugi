import type { Meta, StoryObj } from "@storybook/react-vite";
import { withApi } from "../../testing/StoryProviders";
import { Markdown } from "./Markdown";

const meta: Meta<typeof Markdown> = {
  title: "features/Markdown",
  component: Markdown,
  decorators: [
    withApi(),
    (Story) => (
      <div className="w-[620px] p-6 text-sm leading-relaxed">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof Markdown>;

// エージェントの報告によくある形。空行なしの改行もそのまま改行になる
export const 報告: Story = {
  args: {
    source: [
      "【hidden-content-scan 報告】",
      "やったこと:",
      "- README 最初の見出し: `# hidden-content-scan`",
      "- 最新コミット: c424227（HEAD と origin/main は同じ）",
      "",
      "| リポ | 総数 | マージ |",
      "|---|---|---|",
      "| hidden-content-scan | 0 | 0 |",
      "",
      "```sh",
      "git log --since=2026-12-14 origin/main --oneline | wc -l",
      "```",
      "",
      "- [x] 読むだけで調べた",
      "- [ ] push",
      "",
      "詳しくは [PR #3](https://github.com/kukv/tsumugi/pull/3) を見てください。",
    ].join("\n"),
  },
};

// 生の HTML、http(s) でないリンク、画像は、そのまま描かない
export const 描かないもの: Story = {
  args: {
    source: [
      '<b>太字のタグ</b> と <img src="https://example.com/a.png">',
      "",
      "[javascript のリンク](javascript:void) と ![画像](https://example.com/a.png)",
    ].join("\n"),
  },
};
