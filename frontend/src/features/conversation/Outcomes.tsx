import { useMutation, useMutationState, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { type ChangesView, errorMessage, type OutcomeView, type PullRequestView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { cx } from "../../ui/cx";
import { requestPullRequestKey, useChanges, usePullRequest, useSettledError } from "./useOutcome";

// PR の状態の文言。開いている PR はレビューの状態で言い分ける
const stateLabels: Record<string, string> = { draft: "下書き", merged: "マージ済み", closed: "クローズ" };
const reviewLabels: Record<string, string> = {
  none: "オープン",
  required: "レビュー待ち",
  approved: "承認済み",
  changes_requested: "修正の依頼あり",
};

// CI の文言と色。none は出さない
const ciLabels: Record<string, { text: string; color: string }> = {
  pending: { text: "CI 実行中", color: "text-working" },
  success: { text: "CI 成功", color: "text-ink-sub group-hover:text-ink" },
  failure: { text: "CI 失敗", color: "text-danger" },
};

function DiffStat({ changes }: { changes: ChangesView }) {
  if (changes.files === 0) return <span className="shrink-0 text-2xs text-ink-sub">変更なし</span>;
  return (
    // relative が無いと、sr-only(absolute)が欄のスクロールの外にはみ出して数えられる
    <span className="relative shrink-0 text-2xs tabular-nums">
      <span className="sr-only">{`${changes.files} ファイル、${changes.added} 行追加、${changes.deleted} 行削除`}</span>
      <span aria-hidden="true" className="flex gap-1.5">
        <span>{`+${changes.added}`}</span>
        <span>{`−${changes.deleted}`}</span>
        <span className="text-ink-sub">{`${changes.files} 件`}</span>
      </span>
    </span>
  );
}

function PullRequestButton({ pr }: { pr: PullRequestView }) {
  const { api } = useApp();
  const finished = pr.state === "merged" || pr.state === "closed";
  const ci = finished ? undefined : ciLabels[pr.ci];
  return (
    <button
      type="button"
      title={pr.title}
      onClick={() => void api.openUrl(pr.url)}
      className="group flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-xs hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-ink"
    >
      <span className="min-w-0 flex-1 truncate">
        <span className="tabular-nums">{`#${pr.number}`}</span> {stateLabels[pr.state] ?? reviewLabels[pr.review]}
      </span>{" "}
      {ci && <span className={cx("shrink-0", ci.color)}>{ci.text}</span>}
      <ArrowUpRight size={14} aria-hidden="true" className="-mr-1 shrink-0 text-ink-sub group-hover:text-ink" />
    </button>
  );
}

// リードの行の名前に付ける印
const leadMark = "（リード）";

function OutcomeRow({ row }: { row: OutcomeView }) {
  const { agentId, worktree } = row;
  const { api } = useApp();
  const queryClient = useQueryClient();
  const changes = useChanges(agentId, worktree);
  const pullRequest = usePullRequest(agentId, worktree);
  const changesError = useSettledError(changes);
  const pullRequestError = useSettledError(pullRequest);
  const requestKey = requestPullRequestKey(agentId, worktree);
  const request = useMutation({
    mutationKey: requestKey,
    mutationFn: () => api.requestPullRequest(agentId, worktree),
    // 欄を離れても結果を残す。届いた依頼は、頼んだ相手のターンが終わったら消える(useAgentEvents)
    gcTime: Infinity,
    // 取り直しは待たない。待つあいだは送っている途中の扱いになり、ターンの終わりを取りこぼす
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["changes", agentId, worktree] });
      void queryClient.invalidateQueries({ queryKey: ["pull-request", agentId, worktree] });
    },
  });
  // 欄を離れて戻っても、依頼済みと失敗の理由が分かるよう、最後に押した分をキャッシュから読む
  const [lastRequest] = useMutationState({
    filters: { mutationKey: requestKey },
    select: ({ state }) => ({ status: state.status, error: state.error }),
  }).slice(-1);
  const requested = lastRequest?.status === "success";
  const name = row.lead ? `${worktree}${leadMark}` : worktree;
  // 「PR が無い」という前の値が残っていても、いま調べられていなければ作らせない。GitHub のリポジトリでなければ作れない
  const canCreate =
    pullRequest.isSuccess &&
    !pullRequest.data.exists &&
    !pullRequest.data.notHosted &&
    changes.data?.canOpenPullRequest;
  return (
    <li className="shrink-0 rounded-card bg-surface-2 p-1">
      <div className="flex flex-col gap-0.5 px-2 py-1.5">
        <div className="flex items-center gap-2">
          {/* 長い名前は worktree の名前だけを切り、リードの印は残す */}
          <span title={name} className="flex min-w-0 flex-1 text-ui font-medium">
            <span className="truncate">{worktree}</span>
            {row.lead && <span className="shrink-0">{leadMark}</span>}
          </span>
          {changes.data && <DiffStat changes={changes.data} />}
        </div>
        <span className="truncate text-2xs text-ink-sub">{row.branch}</span>
        {changes.data && changes.data.uncommitted > 0 && (
          <span className="text-2xs text-ink-sub">{`未コミット ${changes.data.uncommitted}`}</span>
        )}
        {changesError && <p className="m-0 text-2xs text-danger">差分を読めません</p>}
      </div>
      {pullRequest.data?.exists && <PullRequestButton pr={pullRequest.data} />}
      {pullRequest.data?.notHosted && (
        <p className="m-0 px-2 pb-1.5 text-2xs text-ink-sub">GitHub のリポジトリではないため、PR は表示しません</p>
      )}
      {canCreate && (
        <div className="px-2 pt-0.5 pb-2">
          <Button
            variant="secondary"
            size="sm"
            aria-label={requested ? `${name} の PR は依頼済み` : `${name} の PR を作成`}
            loading={lastRequest?.status === "pending"}
            disabled={requested}
            onClick={() => request.mutate()}
          >
            {requested ? "依頼済み" : "PR を作成"}
          </Button>
        </div>
      )}
      {lastRequest?.error && !pullRequest.data?.exists && (
        <p role="alert" className="m-0 px-2 pb-1.5 text-2xs wrap-anywhere whitespace-pre-wrap text-danger">
          {errorMessage(lastRequest.error)}
        </p>
      )}
      {pullRequestError && (
        <p className="m-0 px-2 pb-1.5 text-2xs wrap-anywhere text-danger">{errorMessage(pullRequestError)}</p>
      )}
    </li>
  );
}

// ブランチを切った worktree ごとの成果(差分、PR、CI)。並べ替えると押そうとしたボタンが動くので、並びは変えない。
// どの行を出すかはバックエンドが決める
export function Outcomes({ rows }: { rows: OutcomeView[] }) {
  if (rows.length === 0) return null;
  return (
    <section className="flex shrink-0 flex-col gap-2 pt-2">
      <h2 className="m-0 px-1.5 text-ui font-semibold text-ink">成果</h2>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {rows.map((row) => (
          <OutcomeRow key={`${row.agentId}/${row.worktree}`} row={row} />
        ))}
      </ul>
    </section>
  );
}
