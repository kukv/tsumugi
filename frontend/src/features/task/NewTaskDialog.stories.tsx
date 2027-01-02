import type { Meta, StoryObj } from "@storybook/react-vite";
import { screen, userEvent, within } from "storybook/test";
import { ApiError, type RepoOptionView } from "../../api/client";
import { failing } from "../../testing/fakeApi";
import { sampleRepos, sampleTree } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { NewTaskDialog } from "./NewTaskDialog";

const meta: Meta<typeof NewTaskDialog> = {
  title: "features/NewTaskDialog",
  component: NewTaskDialog,
  args: {
    open: true,
    workspaces: sampleTree,
    workspace: "home-lab",
    groupId: "",
    onOpenChange: () => {},
    onCreated: () => {},
  },
};
export default meta;

type Story = StoryObj<typeof NewTaskDialog>;

const [cluster, , , warden] = sampleRepos;

// タスク名を入れ、リポジトリを探して選ぶ。submit なら「作る」も押す(ダイアログは body に出るので screen から探す)
async function fill(repos: RepoOptionView[], { submit = false } = {}) {
  const dialog = within(await screen.findByRole("dialog", { name: "新しいタスク" }));
  await userEvent.type(dialog.getByRole("textbox", { name: "タスク名" }), "unify-login");
  for (const repo of repos) {
    await userEvent.type(dialog.getByRole("textbox", { name: "リポジトリ" }), repo.name);
    await userEvent.click(await dialog.findByRole("button", { name: repo.label }));
  }
  if (submit) await userEvent.click(dialog.getByRole("button", { name: "作成" }));
}

export const 通常: Story = { decorators: [withApi()] };

// 置き場所の下にリポジトリが無い
export const 空: Story = {
  decorators: [withApi({ repos: async () => [] })],
  play: async () => {
    const dialog = within(await screen.findByRole("dialog", { name: "新しいタスク" }));
    await userEvent.type(dialog.getByRole("textbox", { name: "リポジトリ" }), "kukv");
  },
};

// 選べないリポジトリは、理由を添えて押せない形で並ぶ
export const 選べないリポがある: Story = {
  decorators: [withApi()],
  play: async () => {
    const dialog = within(await screen.findByRole("dialog", { name: "新しいタスク" }));
    await userEvent.type(dialog.getByRole("textbox", { name: "リポジトリ" }), "src");
  },
};

export const 読み込み失敗: Story = {
  decorators: [withApi({ repos: failing })],
  play: async () => {
    const dialog = within(await screen.findByRole("dialog", { name: "新しいタスク" }));
    await userEvent.type(dialog.getByRole("textbox", { name: "リポジトリ" }), "kukv");
  },
};

// リポジトリを選ばなくても作れる。リードがあとから足す
export const リポを選ばない: Story = {
  decorators: [withApi()],
  play: () => fill([]),
};

// リポジトリ 1 つでもリードが付き、作業を分ける
export const リポが1つ: Story = {
  decorators: [withApi()],
  play: () => fill([warden]),
};

// リポジトリ 2 つ以上でも、案内の文は 1 つのときと同じ
export const リポが2つ: Story = {
  decorators: [withApi()],
  play: () => fill([warden, cluster]),
};

// デフォルトブランチが分からなかったリポの行にだけ、元にするブランチを選ぶ欄が出る
export const デフォルトブランチが分からない: Story = {
  decorators: [
    withApi({
      createTask: () =>
        Promise.reject(
          new ApiError("need_base", `${cluster.label} のデフォルトブランチを選んでください`, {
            repo: cluster.label,
            repoPath: cluster.path,
            candidates: ["main", "develop"],
          }),
        ),
    }),
  ],
  play: () => fill([warden, cluster], { submit: true }),
};

// 取得できなかったリポを並べ、「外して作る」で残りのリポだけで作り直せる
export const 取得できないリポがある: Story = {
  decorators: [
    withApi({
      createTask: () =>
        Promise.reject(
          new ApiError(
            "fetch_failed",
            `次のリポジトリを取得できませんでした: ${cluster.path}（ssh: Could not resolve hostname github.com）`,
            { repos: [cluster.path], reasons: ["ssh: Could not resolve hostname github.com"] },
          ),
        ),
    }),
  ],
  play: () => fill([warden, cluster], { submit: true }),
};

// バックエンドの検証の文がダイアログの中に出る
export const 作れない: Story = {
  decorators: [
    withApi({
      createTask: () => Promise.reject(new ApiError("conflict", "同じ名前のタスクのディレクトリがすでにあります")),
    }),
  ],
  play: () => fill([warden], { submit: true }),
};
