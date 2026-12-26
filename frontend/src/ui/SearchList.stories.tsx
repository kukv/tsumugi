import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { userEvent, within } from "storybook/test";
import { type SearchOption, SearchList } from "./SearchList";

const option = (label: string, problem = ""): SearchOption => ({ value: `/Users/me/${label}`, label, problem });

const repos = [
  option("ghq/github.com/kukv/aurora"),
  option("ghq/github.com/kukv/tsumugi"),
  option("ghq/github.com/kukv/warden-tf"),
  option("src/scratch", "origin がありません"),
];

type Demo = {
  options?: SearchOption[];
  initial?: string[];
  loading?: boolean;
  error?: string;
  disabled?: boolean;
};

// 選んだものを持って置く
function Harness({ options = repos, initial = [], loading = false, error, disabled }: Demo) {
  const [selected, setSelected] = useState<string[]>(initial);
  return (
    <div className="w-[420px]">
      <SearchList
        label="リポジトリ"
        placeholder="名前で探す"
        options={options}
        selected={selected}
        onToggle={(v) => setSelected((prev) => (prev.includes(v) ? prev.filter((r) => r !== v) : [...prev, v]))}
        loading={loading}
        error={error}
        disabled={disabled}
      />
    </div>
  );
}

const meta: Meta<typeof Harness> = { title: "ui/SearchList", component: Harness };
export default meta;

type Story = StoryObj<typeof Harness>;

const search =
  (text: string): Story["play"] =>
  async ({ canvasElement }) => {
    await userEvent.type(within(canvasElement).getByRole("textbox", { name: "リポジトリ" }), text);
  };

export const 通常: Story = {};

export const 結果あり: Story = { args: { initial: [repos[1].value] }, play: search("kukv") };

// 選べないものは理由を添えて並べ、押しても選ばない
export const 選べないものがある: Story = { play: search("s") };

// 並べるのは 20 件まで。ほかにもあることを下に出す
export const 上限を超える: Story = {
  args: { options: Array.from({ length: 21 }, (_, i) => option(`ghq/github.com/kukv/repo-${i + 1}`)) },
  play: search("repo"),
};

export const 見つからない: Story = { args: { options: [] }, play: search("kukv") };

export const 読み込み中: Story = { args: { options: [], loading: true }, play: search("kukv") };

export const 読み込み失敗: Story = {
  args: { options: [], error: "予期しないエラーが起きました" },
  play: search("kukv"),
};

export const 選び直せない: Story = { args: { disabled: true } };
