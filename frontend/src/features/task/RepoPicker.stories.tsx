import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useRef } from "react";
import { ApiError } from "../../api/client";
import { failing } from "../../testing/fakeApi";
import { withApi } from "../../testing/StoryProviders";
import { FetchFailedBanner, RepoPicker } from "./RepoPicker";
import { useRepoSelection } from "./useRepoSelection";

const zitadel = "github.com/kukv/zitadel-tf";
const cluster = "github.com/kukv/br-cluster";

type Demo = {
  // 初めに選んでおくリポジトリ
  initial?: string[];
  // 初めにブランチを聞かれているリポジトリ
  asked?: { repo: string; candidates: string[] };
  exclude?: string[];
};

// RepoPicker を state つきで置く
function Harness({ initial = [], asked, exclude = [] }: Demo) {
  const selection = useRepoSelection(() => {});
  // 開いた状態から始める。選んだものを初期値にする入口が hook に無いので、描いた後に一度だけ写す
  useEffect(() => {
    selection.select(initial);
    if (asked) selection.askBase(asked.repo, asked.candidates);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const needBase = asked
    ? new ApiError("need_base", `${asked.repo} のデフォルトブランチを選んでください`, {
        repo: asked.repo,
        candidates: asked.candidates,
      })
    : null;
  return (
    <div className="flex w-[420px] flex-col gap-4">
      <RepoPicker
        label="リポジトリ"
        exclude={exclude}
        selection={selection}
        needBase={needBase}
        disabled={false}
        searchRef={useRef<HTMLInputElement>(null)}
      />
    </div>
  );
}

const meta: Meta<typeof Harness> = {
  title: "features/RepoPicker",
  component: Harness,
  decorators: [withApi()],
};
export default meta;

type Story = StoryObj<typeof Harness>;

export const 通常: Story = { args: { initial: [zitadel] } };

export const 空: Story = { args: {}, decorators: [withApi({ ghqRepos: async () => [] })] };

export const 読み込み失敗: Story = { args: {}, decorators: [withApi({ ghqRepos: failing })] };

// exclude したリポジトリは検索に出ない
export const 除いたリポがある: Story = { args: { exclude: [cluster] } };

export const ブランチを聞かれた: Story = {
  args: { initial: [zitadel, cluster], asked: { repo: cluster, candidates: ["main", "develop"] } },
};

export const 取得できないリポの帯: StoryObj<typeof FetchFailedBanner> = {
  render: () => (
    <FetchFailedBanner
      error={
        new ApiError("fetch_failed", "取得できませんでした", {
          repos: [cluster],
          reasons: ["ssh: Could not resolve hostname github.com"],
        })
      }
      retryLabel="外して作る"
      canRetry
      onRetry={() => {}}
    />
  ),
};
