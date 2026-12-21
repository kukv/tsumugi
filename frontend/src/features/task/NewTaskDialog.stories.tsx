import type { Meta, StoryObj } from "@storybook/react-vite";
import { screen, userEvent, within } from "storybook/test";
import { ApiError } from "../../api/client";
import { failing } from "../../testing/fakeApi";
import { withApi } from "../../testing/StoryProviders";
import { NewTaskDialog } from "./NewTaskDialog";

const meta: Meta<typeof NewTaskDialog> = {
  title: "features/NewTaskDialog",
  component: NewTaskDialog,
  args: { open: true, onOpenChange: () => {}, onCreated: () => {} },
};
export default meta;

type Story = StoryObj<typeof NewTaskDialog>;

const zitadel = "github.com/kukv/zitadel-tf";
const cluster = "github.com/kukv/br-cluster";

// タスク名を入れ、リポを選ぶ。submit なら「作る」も押す(ダイアログは body に出るので screen から探す)
async function fill(repos: string[], { submit = false } = {}) {
  const dialog = within(await screen.findByRole("dialog", { name: "新しいタスク" }));
  await userEvent.type(await dialog.findByRole("textbox", { name: "タスク名" }), "unify-login");
  for (const repo of repos) await userEvent.click(dialog.getByRole("checkbox", { name: repo }));
  if (submit) await userEvent.click(dialog.getByRole("button", { name: "作る" }));
}

// 「ほかのリポを探す」に文字を入れると ghq のリポから探して足せる
export const 通常: Story = { decorators: [withApi()] };

export const 空: Story = { decorators: [withApi({ tree: async () => [] })] };

export const 読み込み失敗: Story = { decorators: [withApi({ tree: failing })] };

// リポ 1 つはソロのタスク
export const リポが1つ: Story = {
  decorators: [withApi()],
  play: () => fill([zitadel]),
};

// リポ 2 つ以上はオーケストレーターが起動する。最初の指示の欄もオーケストレーター宛てになる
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
            `次のリポを取得できませんでした: ${cluster}（ssh: Could not resolve hostname github.com）`,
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
      createTask: () => Promise.reject(new ApiError("conflict", "同じ名前のブランチがすでにあります")),
    }),
  ],
  play: () => fill([zitadel], { submit: true }),
};
