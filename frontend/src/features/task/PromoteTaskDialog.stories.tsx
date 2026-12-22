import type { Meta, StoryObj } from "@storybook/react-vite";
import { screen, userEvent, within } from "storybook/test";
import { ApiError } from "../../api/client";
import { pending } from "../../testing/fakeApi";
import { sampleTask, sampleTree } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { PromoteTaskDialog } from "./PromoteTaskDialog";

const meta: Meta<typeof PromoteTaskDialog> = {
  title: "features/PromoteTaskDialog",
  component: PromoteTaskDialog,
  args: { task: sampleTask, onOpenChange: () => {}, onPromoted: () => {} },
};
export default meta;

type Story = StoryObj<typeof PromoteTaskDialog>;

const cluster = "github.com/kukv/br-cluster";

// 足すリポを選び、指示を書く。submit なら「追加する」も押す(ダイアログは body に出るので screen から探す)
async function fill({ repos = [cluster], message = "", submit = false }: { repos?: string[]; message?: string; submit?: boolean }) {
  const dialog = within(await screen.findByRole("dialog", { name: "エージェントを追加" }));
  // 候補を読み終えるまでは「追加する」を押せない
  await dialog.findByRole("textbox", { name: "ほかのリポを探す" });
  for (const repo of repos) await userEvent.click(dialog.getByRole("checkbox", { name: repo }));
  if (message !== "") {
    await userEvent.type(dialog.getByRole("textbox", { name: "オーケストレーターへの最初の指示" }), message);
  }
  if (submit) await userEvent.click(dialog.getByRole("button", { name: "追加する" }));
}

// 今のリポ(zitadel-tf)は候補に出ない。何も選ばずに追加すると、今のリポだけでオーケストレーターを付ける
export const 初め: Story = { decorators: [withApi()] };

// ワークスペースの候補が今のリポだけ
export const 候補なし: Story = {
  decorators: [withApi({ tree: async () => [{ ...sampleTree[0], repos: [sampleTask.agents[0].repo] }] })],
};

export const リポを選んで指示を書いた: Story = {
  decorators: [withApi()],
  play: () => fill({ message: "br-cluster のコールバックも /auth/callback に揃えて" }),
};

// デフォルトブランチが分からなかったリポの行に、元にするブランチを選ぶ欄が出る。選ぶまで追加できない
export const ブランチを聞かれた: Story = {
  decorators: [
    withApi({
      promoteTask: () =>
        Promise.reject(
          new ApiError("need_base", `${cluster} のデフォルトブランチを選んでください`, {
            repo: cluster,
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
            `次のリポを取得できませんでした: ${cluster}（ssh: Could not resolve hostname github.com）`,
            { repos: [cluster], reasons: ["ssh: Could not resolve hostname github.com"] },
          ),
        ),
    }),
  ],
  play: () => fill({ submit: true }),
};

// 追加している間は選び直せない
export const 追加中: Story = {
  decorators: [withApi({ promoteTask: pending })],
  play: () => fill({ message: "続きをお願いします", submit: true }),
};

// Go の検証の文がダイアログの中に出る。ダイアログは閉じない
export const 失敗: Story = {
  decorators: [
    withApi({
      promoteTask: () => Promise.reject(new ApiError("conflict", "このタスクにはもうオーケストレーターがいます")),
    }),
  ],
  play: () => fill({ repos: [], submit: true }),
};
