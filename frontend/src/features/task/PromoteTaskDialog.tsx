import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useRef, useState } from "react";
import { ApiError, errorMessage, type PromoteTaskInput, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showNotice } from "../../app/notice";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { Spinner } from "../../ui/Spinner";
import { TextArea } from "../../ui/TextArea";
import { useTree } from "../workspace/useTree";
import { FetchFailedBanner, RepoPicker } from "./RepoPicker";
import { useRepoSelection } from "./useRepoSelection";

type Props = {
  // オーケストレーターを付けるソロのタスク。null なら出さない
  task: TaskView | null;
  onOpenChange: (open: boolean) => void;
  // 昇格できた後(ツリーを取り直してから)。シェルはオーケストレーターを選ぶ
  onPromoted: (task: TaskView) => void;
};

// ソロのタスクにオーケストレーターを付ける。足すリポ(0 個でもよい)と、オーケストレーターへの最初の指示(空でもよい)
export function PromoteTaskDialog({ task, onOpenChange, onPromoted }: Props) {
  // タスクを替えて開き直したら入力を空にする
  return task ? <PromoteContent key={task.id} task={task} onOpenChange={onOpenChange} onPromoted={onPromoted} /> : null;
}

function PromoteContent({ task, onOpenChange, onPromoted }: Props & { task: TaskView }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const tree = useTree();
  const formId = useId();
  const [firstMessage, setFirstMessage] = useState("");
  // 「外して追加する」で押したボタンが消えるときのフォーカスの行き先は指示の欄。探す欄は RepoPicker が最後のリポを外すときに使う
  const searchRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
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
  const current = agent ? [agent.repo] : [];
  const candidates = tree.data?.find((w) => w.name === task.workspace)?.repos ?? [];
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
        firstMessage: firstMessage.trim(),
      },
      {
        onSuccess: (result) => {
          onOpenChange(false);
          onPromoted(result.task);
        },
        // ブランチを聞かれたリポの欄を出す。すでに選んだブランチは残す
        onError: (e) => {
          if (e instanceof ApiError && e.code === "need_base") selection.askBase(e.repo, e.candidates);
        },
      },
    );
  };
  // 取得できたリポだけで追加し直す。足すリポが残らなくても、今のリポだけで付けられる
  const fetched = fetchFailed ? selected.filter((r) => !fetchFailed.repos.includes(r)) : [];
  const promoteWithoutFailed = () => {
    // 押したボタンは Banner ごと消える。「追加する」は追加している間は押せずフォーカスを持てないので、指示の欄へ移す
    messageRef.current?.focus();
    selection.select(fetched);
    submit(fetched);
  };

  let body: ReactNode;
  if (tree.isPending) {
    body = (
      <div className="flex justify-center p-6 text-ink-sub">
        <Spinner />
      </div>
    );
  } else if (tree.isError) {
    body = (
      <ErrorState message={errorMessage(tree.error)} onRetry={() => void tree.refetch()} retrying={tree.isFetching} />
    );
  } else {
    body = (
      <form
        id={formId}
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit(selected);
        }}
      >
        <p className="m-0">
          オーケストレーターを付けます。{agent?.name} はそのまま、オーケストレーターの配下に入ります。オーケストレーターを付けたタスクは、ソロに戻せません。
        </p>
        <RepoPicker
          label="足すリポ（任意）"
          candidates={candidates}
          exclude={current}
          selection={selection}
          needBase={needBase}
          disabled={promote.isPending}
          searchRef={searchRef}
          emptyHint="選ばなければ、今のリポだけでオーケストレーターを付けます。"
        />
        <TextArea
          ref={messageRef}
          label="オーケストレーターへの最初の指示"
          hint="空なら、オーケストレーターはこれまでの会話を読んで、指示を待ちます"
          value={firstMessage}
          onChange={(e) => setFirstMessage(e.target.value)}
        />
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
    );
  }

  // 読み込み中も読み込み後も同じ Dialog のまま中身だけを替える(付け直すとフォーカスが飛ぶ)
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
            disabled={tree.isPending || tree.isError || !canPromote(selected)}
            loading={promote.isPending}
          >
            追加する
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}
