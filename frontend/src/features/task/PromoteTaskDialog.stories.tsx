import type { Meta, StoryObj } from "@storybook/react-vite";
import { screen, userEvent, within } from "storybook/test";
import { ApiError, type RepoOptionView } from "../../api/client";
import { failing, pending } from "../../testing/fakeApi";
import { sampleRepos, sampleTask } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { PromoteTaskDialog } from "./PromoteTaskDialog";

const meta: Meta<typeof PromoteTaskDialog> = {
  title: "features/PromoteTaskDialog",
  component: PromoteTaskDialog,
  args: { task: sampleTask, onOpenChange: () => {}, onPromoted: () => {} },
};
export default meta;

type Story = StoryObj<typeof PromoteTaskDialog>;

const [cluster] = sampleRepos;

// 足すリポジトリを探して選ぶ。submit なら「追加する」も押す(ダイアログは body に出るので screen から探す)
async function fill({ repos = [cluster], submit = false }: { repos?: RepoOptionView[]; submit?: boolean }) {
  const dialog = within(await screen.findByRole("dialog", { name: "エージェントを追加" }));
  for (const repo of repos) {
    await userEvent.type(dialog.getByRole("textbox", { name: "足すリポジトリ（任意）" }), repo.name);
    await userEvent.click(await dialog.findByRole("button", { name: repo.label }));
  }
  if (submit) await userEvent.click(dialog.getByRole("button", { name: "追加する" }));
}

// 今のリポジトリ(zitadel-tf)は検索に出ない。何も選ばずに追加すると、今のリポジトリだけでオーケストレーターを付ける
export const 初め: Story = { decorators: [withApi()] };

// 置き場所の下にリポジトリが無い
export const 空: Story = {
  decorators: [withApi({ repos: async () => [] })],
  play: async () => {
    const dialog = within(await screen.findByRole("dialog", { name: "エージェントを追加" }));
    await userEvent.type(dialog.getByRole("textbox", { name: "足すリポジトリ（任意）" }), "kukv");
  },
};

export const 読み込み失敗: Story = {
  decorators: [withApi({ repos: failing })],
  play: async () => {
    const dialog = within(await screen.findByRole("dialog", { name: "エージェントを追加" }));
    await userEvent.type(dialog.getByRole("textbox", { name: "足すリポジトリ（任意）" }), "kukv");
  },
};

export const リポを選んだ: Story = {
  decorators: [withApi()],
  play: () => fill({}),
};

// デフォルトブランチが分からなかったリポの行に、元にするブランチを選ぶ欄が出る。選ぶまで追加できない
export const ブランチを聞かれた: Story = {
  decorators: [
    withApi({
      promoteTask: () =>
        Promise.reject(
          new ApiError("need_base", `${cluster.label} のデフォルトブランチを選んでください`, {
            repo: cluster.label,
            repoPath: cluster.path,
            candidates: ["main", "develop"],
          }),
        ),
    }),
  ],
  play: () => fill({ submit: true }),
};

// 取得できなかったリポを並べ、「外して追加する」で残りのリポ(無ければ今のリポだけ)で追加し直せる
export const 取得できなかった: Story = {
  decorators: [
    withApi({
      promoteTask: () =>
        Promise.reject(
          new ApiError(
            "fetch_failed",
            `次のリポジトリを取得できませんでした: ${cluster.path}（ssh: Could not resolve hostname github.com）`,
            { repos: [cluster.path], reasons: ["ssh: Could not resolve hostname github.com"] },
          ),
        ),
    }),
  ],
  play: () => fill({ submit: true }),
};

// 追加している間は選び直せない
export const 追加中: Story = {
  decorators: [withApi({ promoteTask: pending })],
  play: () => fill({ submit: true }),
};

// バックエンドの検証の文がダイアログの中に出る。ダイアログは閉じない
export const 失敗: Story = {
  decorators: [
    withApi({
      promoteTask: () => Promise.reject(new ApiError("conflict", "このタスクにはもうオーケストレーターがいます")),
    }),
  ],
  play: () => fill({ repos: [], submit: true }),
};
