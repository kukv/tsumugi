import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { ApiError } from "../../api/client";
import { failing, pending } from "../../testing/fakeApi";
import {
  sampleChanges,
  sampleLeadOutcome,
  sampleNoPullRequest,
  sampleNotHostedPullRequest,
  samplePullRequest,
  sampleOutcome,
  sampleTeamOutcome,
} from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { Outcomes } from "./Outcomes";

const meta: Meta<typeof Outcomes> = {
  title: "features/Outcomes",
  component: Outcomes,
  args: { rows: [sampleTeamOutcome, sampleOutcome] },
  decorators: [
    // 右の欄の中と同じ幅と余白
    (Story) => (
      <div className="w-[290px] bg-surface px-2.5 pb-3">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof Outcomes>;

// PR のある行と、これから PR を作れる行。長い名前は切り、数字とリードの印は押し出さない
export const 通常: Story = {
  args: {
    rows: [
      sampleLeadOutcome,
      { ...sampleLeadOutcome, agentId: "long", worktree: "example-organization-authentication-gateway" },
      sampleTeamOutcome,
      sampleOutcome,
      { ...sampleOutcome, agentId: "long", worktree: "example-organization-authentication-gateway" },
    ],
  },
  decorators: [
    withApi({
      changes: async (id) =>
        id === "long"
          ? { ...sampleChanges, files: 128, added: 12045, deleted: 9876 }
          : { ...sampleChanges, uncommitted: 2 },
    }),
  ],
};

export const 変更なし: Story = {
  args: { rows: [sampleOutcome] },
  decorators: [
    withApi({ changes: async () => ({ files: 0, added: 0, deleted: 0, uncommitted: 0, canOpenPullRequest: false }) }),
  ],
};

export const CI失敗: Story = {
  args: { rows: [sampleTeamOutcome] },
  decorators: [
    withApi({ pullRequest: async () => ({ ...samplePullRequest, review: "changes_requested", ci: "failure" }) }),
  ],
};

// 終わった行は「完了」にたたむ。終わった PR に CI は出さない
export const 完了あり: Story = {
  decorators: [
    withApi({
      pullRequest: async (id) =>
        id === sampleTeamOutcome.agentId
          ? { ...samplePullRequest, state: "merged", ci: "success" }
          : sampleNoPullRequest,
    }),
  ],
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: "完了 1" }));
  },
};

// 名前だけを出す
export const 読み込み中: Story = { decorators: [withApi({ changes: pending, pullRequest: pending })] };

// 理由は欄の中で折り返す
export const 読み込み失敗: Story = {
  decorators: [
    withApi({
      changes: failing,
      pullRequest: async () => {
        throw new ApiError(
          "conflict",
          "GitHub を読めません。ターミナルで gh auth login を実行してください: https://github.com/example/a-very-long-repository-name-without-breaks",
        );
      },
    }),
  ],
};

// 「PR を作る」を押すと、ボタンは「依頼済み」になって押せない
export const PR依頼済み: Story = {
  args: { rows: [sampleOutcome] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: `${sampleOutcome.worktree} の PR を作成` }));
    await canvas.findByRole("button", { name: `${sampleOutcome.worktree} の PR は依頼済み` });
  },
  decorators: [withApi({ pullRequest: async () => sampleNoPullRequest })],
};

// 依頼に失敗すると、理由がボタンの下に出る。改行は残し、長い行は折り返す
export const PR依頼の失敗: Story = {
  args: { rows: [sampleOutcome] },
  decorators: [
    withApi({
      requestPullRequest: async () => {
        throw new ApiError(
          "conflict",
          [
            "いまの状態ではできません: エージェントを起動できませんでした:",
            "spawn /Users/example/.local/share/a-very-long-directory-name-without-breaks/bin/claude ENOENT",
          ].join("\n"),
        );
      },
    }),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: `${sampleOutcome.worktree} の PR を作成` }));
    await canvas.findByRole("alert");
  },
};

// GitHub のリポジトリではない(GitLab など)。差分は出すが、PR は出さず「PR を作る」も出さない
export const GitHubではない: Story = {
  args: { rows: [sampleOutcome] },
  decorators: [withApi({ pullRequest: async () => sampleNotHostedPullRequest })],
};
