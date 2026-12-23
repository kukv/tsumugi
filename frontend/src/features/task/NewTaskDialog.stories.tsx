import type { Meta, StoryObj } from "@storybook/react-vite";
import { screen, userEvent, within } from "storybook/test";
import { ApiError } from "../../api/client";
import { failing } from "../../testing/fakeApi";
import { withApi } from "../../testing/StoryProviders";
import { NewTaskDialog } from "./NewTaskDialog";

const meta: Meta<typeof NewTaskDialog> = {
  title: "features/NewTaskDialog",
  component: NewTaskDialog,
  args: { open: true, workspace: "home-lab", onOpenChange: () => {}, onCreated: () => {} },
};
export default meta;

type Story = StoryObj<typeof NewTaskDialog>;

const zitadel = "github.com/kukv/zitadel-tf";
const cluster = "github.com/kukv/br-cluster";

// タスク名を入れ、リポジトリを探して選ぶ。submit なら「作る」も押す(ダイアログは body に出るので screen から探す)
async function fill(repos: string[], { submit = false } = {}) {
  const dialog = within(await screen.findByRole("dialog", { name: "home-lab に新しいタスク" }));
  await userEvent.type(dialog.getByRole("textbox", { name: "タスク名" }), "unify-login");
  for (const repo of repos) {
    await userEvent.type(dialog.getByRole("textbox", { name: "リポジトリ" }), repo);
    await userEvent.click(await dialog.findByRole("button", { name: repo }));
  }
  if (submit) await userEvent.click(dialog.getByRole("button", { name: "作る" }));
}

export const 通常: Story = { decorators: [withApi()] };

// ghq にリポジトリが無い
export const 空: Story = {
  decorators: [withApi({ ghqRepos: async () => [] })],
  play: async () => {
    const dialog = within(await screen.findByRole("dialog", { name: "home-lab に新しいタスク" }));
    await userEvent.type(dialog.getByRole("textbox", { name: "リポジトリ" }), "kukv");
  },
};

export const 読み込み失敗: Story = {
  decorators: [withApi({ ghqRepos: failing })],
  play: async () => {
    const dialog = within(await screen.findByRole("dialog", { name: "home-lab に新しいタスク" }));
    await userEvent.type(dialog.getByRole("textbox", { name: "リポジトリ" }), "kukv");
  },
};

// リポジトリ 1 つはソロのタスク
export const リポが1つ: Story = {
  decorators: [withApi()],
  play: () => fill([zitadel]),
};

// リポジトリ 2 つ以上はオーケストレーターが起動する。案内の文が変わる
export const リポが2つ: Story = {
  decorators: [withApi()],
  play: () => fill([zitadel, cluster]),
};

// デフォルトブランチが分からなかったリポの行にだけ、元にするブランチを選ぶ欄が出る
export const デフォルトブランチが分からない: Story = {
  decorators: [
    withApi({
      createTask: () =>
        Promise.reject(
          new ApiError("need_base", `${cluster} のデフォルトブランチを選んでください`, {
            repo: cluster,
            candidates: ["main", "develop"],
          }),
        ),
    }),
  ],
  play: () => fill([zitadel, cluster], { submit: true }),
};

// 取得できなかったリポを並べ、「外して作る」で残りのリポだけで作り直せる
export const 取得できないリポがある: Story = {
  decorators: [
    withApi({
      createTask: () =>
        Promise.reject(
          new ApiError(
            "fetch_failed",
            `次のリポジトリを取得できませんでした: ${cluster}（ssh: Could not resolve hostname github.com）`,
            { repos: [cluster], reasons: ["ssh: Could not resolve hostname github.com"] },
          ),
        ),
    }),
  ],
  play: () => fill([zitadel, cluster], { submit: true }),
};

// Go の検証の文がダイアログの中に出る
export const 作れない: Story = {
  decorators: [
    withApi({
      createTask: () => Promise.reject(new ApiError("conflict", "同じ名前のタスクのディレクトリがすでにあります")),
    }),
  ],
  play: () => fill([zitadel], { submit: true }),
};
