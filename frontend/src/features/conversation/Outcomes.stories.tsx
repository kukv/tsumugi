import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { ApiError } from "../../api/client";
import { failing, pending } from "../../testing/fakeApi";
import {
  sampleAgent,
  sampleChanges,
  sampleNoPullRequest,
  sampleNotHostedPullRequest,
  samplePullRequest,
  sampleTeamAgent,
} from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { Outcomes } from "./Outcomes";

const meta: Meta<typeof Outcomes> = {
  title: "features/Outcomes",
  component: Outcomes,
  args: { agents: [sampleTeamAgent, sampleAgent] },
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

// PR のある行と、これから PR を作れる行。長い名前は切り、数字は押し出さない
export const 通常: Story = {
  args: {
    agents: [
      sampleTeamAgent,
      sampleAgent,
      { ...sampleAgent, id: "long", name: "example-organization-authentication-gateway" },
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
  args: { agents: [sampleAgent] },
  decorators: [
    withApi({ changes: async () => ({ files: 0, added: 0, deleted: 0, uncommitted: 0, canOpenPullRequest: false }) }),
  ],
};

// 3 体のうち、ブランチを切った 1 体だけを出す
export const ブランチなし: Story = {
  args: {
    agents: [sampleTeamAgent, { ...sampleAgent, branch: "" }, { ...sampleAgent, id: "app", name: "app", branch: "" }],
  },
};

export const CI失敗: Story = {
  args: { agents: [sampleTeamAgent] },
  decorators: [
    withApi({ pullRequest: async () => ({ ...samplePullRequest, review: "changes_requested", ci: "failure" }) }),
  ],
};

// 終わった PR に CI は出さない
export const マージ済み: Story = {
  args: { agents: [sampleTeamAgent] },
  decorators: [withApi({ pullRequest: async () => ({ ...samplePullRequest, state: "merged", ci: "success" }) })],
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
  args: { agents: [sampleAgent] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: `${sampleAgent.name} の PR を作る` }));
    await canvas.findByRole("button", { name: `${sampleAgent.name} の PR は依頼済み` });
  },
  decorators: [withApi({ pullRequest: async () => sampleNoPullRequest })],
};

// 依頼に失敗すると、理由がボタンの下に出る。改行は残し、長い行は折り返す
export const PR依頼の失敗: Story = {
  args: { agents: [sampleAgent] },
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
    await userEvent.click(await canvas.findByRole("button", { name: `${sampleAgent.name} の PR を作る` }));
    await canvas.findByRole("alert");
  },
};

// GitHub のリポジトリではない(GitLab など)。差分は出すが、PR は出さず「PR を作る」も出さない
export const GitHubではない: Story = {
  args: { agents: [sampleAgent] },
  decorators: [withApi({ pullRequest: async () => sampleNotHostedPullRequest })],
};
