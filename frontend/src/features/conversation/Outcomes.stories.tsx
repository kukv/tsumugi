import type { Meta, StoryObj } from "@storybook/react-vite";
import { ApiError } from "../../api/client";
import { failing, pending } from "../../testing/fakeApi";
import { sampleAgent, sampleChanges, samplePullRequest, sampleTeamAgent } from "../../testing/samples";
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
        id === "long" ? { ...sampleChanges, files: 128, added: 12045, deleted: 9876 } : { ...sampleChanges, uncommitted: 2 },
    }),
  ],
};

export const 変更なし: Story = {
  args: { agents: [sampleAgent] },
  decorators: [
    withApi({ changes: async () => ({ files: 0, added: 0, deleted: 0, uncommitted: 0, canOpenPullRequest: false }) }),
  ],
};

export const CI失敗: Story = {
  args: { agents: [sampleTeamAgent] },
  decorators: [withApi({ pullRequest: async () => ({ ...samplePullRequest, review: "changes_requested", ci: "failure" }) })],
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
