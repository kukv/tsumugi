import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useRef } from "react";
import { ApiError } from "../../api/client";
import { withApi } from "../../testing/StoryProviders";
import { FetchFailedBanner, RepoPicker } from "./RepoPicker";
import { useRepoSelection } from "./useRepoSelection";

const zitadel = "github.com/kukv/zitadel-tf";
const cluster = "github.com/kukv/br-cluster";

type Demo = {
  candidates: string[];
  // 初めに選んでおくリポ
  initial?: string[];
  // 初めにブランチを聞かれているリポ
  asked?: { repo: string; candidates: string[] };
  exclude?: string[];
};

// RepoPicker を state つきで置く
function Harness({ candidates, initial = [], asked, exclude = [] }: Demo) {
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
        label="リポ"
        candidates={candidates}
        exclude={exclude}
        selection={selection}
        needBase={needBase}
        disabled={false}
        searchRef={useRef<HTMLInputElement>(null)}
        emptyHint="このワークスペースにはまだリポの候補がありません。下で探して足してください。"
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

export const 候補あり: Story = { args: { candidates: [zitadel, cluster], initial: [zitadel] } };

export const 候補なし: Story = { args: { candidates: [] } };

// 候補にあるリポを exclude すると、候補にも検索にも出ない
export const 除いたリポがある: Story = { args: { candidates: [zitadel, cluster], exclude: [cluster] } };

export const ブランチを聞かれた: Story = {
  args: {
    candidates: [zitadel, cluster],
    initial: [zitadel, cluster],
    asked: { repo: cluster, candidates: ["main", "develop"] },
  },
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
