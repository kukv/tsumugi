import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef } from "react";
import { ApiError, errorMessage, type PromoteTaskInput, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showNotice } from "../../app/notice";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { FetchFailedBanner, RepoPicker } from "./RepoPicker";
import { useRepoSelection } from "./useRepoSelection";

type Props = {
  // オーケストレーターを付けるソロのタスク。null なら出さない
  task: TaskView | null;
  onOpenChange: (open: boolean) => void;
  // 昇格できた後(ツリーを取り直してから)。シェルはオーケストレーターを選ぶ
  onPromoted: (task: TaskView) => void;
};

// ソロのタスクにオーケストレーターを付ける。聞くのは足すリポジトリだけ(0 個でもよい)
export function PromoteTaskDialog({ task, onOpenChange, onPromoted }: Props) {
  // タスクを替えて開き直したら入力を空にする
  return task ? <PromoteContent key={task.id} task={task} onOpenChange={onOpenChange} onPromoted={onPromoted} /> : null;
}

function PromoteContent({ task, onOpenChange, onPromoted }: Props & { task: TaskView }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const formId = useId();
  // 探す欄。「外して追加する」で押したボタンが消えるときと、最後のリポジトリを外すときのフォーカスの行き先
  const searchRef = useRef<HTMLInputElement>(null);
  const promote = useMutation({
    mutationFn: (input: PromoteTaskInput) => api.promoteTask(input),
    // 引き継ぎを渡せなかったことは、ダイアログを閉じたあとも分かるようにアプリの通知で出す
    onSuccess: ({ warning }) => {
      if (warning !== "") showNotice(warning);
    },
    // 失敗しても昇格していることがあるので、成否によらず取り直す
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["tree"] }),
  });
  // 選び直したら前の失敗は使えない
  const selection = useRepoSelection(() => promote.reset());
  const { selected } = selection;
  // 今のエージェント。昇格したあとツリーを取り直すと先頭はオーケストレーターになるので、役割で探す
  const agent = task.agents.find((a) => a.role === "agent");
  const current = agent ? [agent.repoPath] : [];
  const error = promote.error instanceof ApiError ? promote.error : null;
  const needBase = error?.code === "need_base" ? error : null;
  const fetchFailed = error?.code === "fetch_failed" ? error : null;

  // 足すリポは 0 個でもよい
  const canPromote = (repos: string[]) => selection.basesReady(repos) && !promote.isPending;
  const submit = (repos: string[]) => {
    if (!canPromote(repos)) return;
    promote.mutate(
      {
        taskId: task.id,
        repos: repos.map((repo) => ({ repo, base: selection.bases[repo]?.base.trim() ?? "" })),
        // 空の指示では、オーケストレーターはこれまでの会話を読んで指示を待つ
        firstMessage: "",
      },
      {
        onSuccess: (result) => {
          onOpenChange(false);
          onPromoted(result.task);
        },
        // ブランチを聞かれたリポの欄を出す。すでに選んだブランチは残す
        onError: (e) => {
          if (e instanceof ApiError && e.code === "need_base") selection.askBase(e.repoPath, e.candidates);
        },
      },
    );
  };
  // 取得できたリポだけで追加し直す。足すリポが残らなくても、今のリポだけで付けられる
  const fetched = fetchFailed ? selected.filter((r) => !fetchFailed.repos.includes(r)) : [];
  const promoteWithoutFailed = () => {
    // 押したボタンは Banner ごと消える。「追加する」は追加している間は押せずフォーカスを持てないので、探す欄へ移す
    searchRef.current?.focus();
    selection.select(fetched);
    submit(fetched);
  };

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="エージェントを追加"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={!canPromote(selected)}
            loading={promote.isPending}
          >
            追加する
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          submit(selected);
        }}
      >
        <p className="m-0">
          オーケストレーターを付けます。{agent?.name}{" "}
          はそのまま、オーケストレーターの配下に入ります。オーケストレーターを付けたタスクは、ソロに戻せません。
        </p>
        <div className="flex flex-col gap-1.5">
          <RepoPicker
            label="足すリポジトリ（任意）"
            exclude={current}
            selection={selection}
            needBase={needBase}
            disabled={promote.isPending}
            searchRef={searchRef}
          />
          <p className="m-0 text-xs text-ink-sub">選ばなければ、今のリポジトリだけでオーケストレーターを付けます。</p>
        </div>
        {fetchFailed && (
          <FetchFailedBanner
            error={fetchFailed}
            retryLabel="外して追加する"
            canRetry={canPromote(fetched)}
            onRetry={promoteWithoutFailed}
          />
        )}
        {promote.isError && !needBase && !fetchFailed && (
          <p role="alert" className="m-0 text-xs text-danger">
            {errorMessage(promote.error)}
          </p>
        )}
      </form>
    </Dialog>
  );
}
