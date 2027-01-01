import { useQuery } from "@tanstack/react-query";
import { errorMessage, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { ErrorText } from "../../ui/ErrorText";
import { Spinner } from "../../ui/Spinner";
import { Blockers } from "./Blockers";
import { closeCheckQuery, hasChanges } from "./closeCheck";
import { useCloseTask } from "./useTaskActions";

type Props = {
  // 閉じるタスク。null なら出さない
  task: TaskView | null;
  onOpenChange: (open: boolean) => void;
};

// タスクを消す。未コミット・未 push があれば失うものの一覧を出し、破棄を選んだときだけ消す。無ければ確かめてから消す。
// 中を確かめていないサブモジュールがあれば、どちらの場合も worktree ごとに注意を出す
export function CloseTaskDialog({ task, onOpenChange }: Props) {
  return task ? <CloseTaskContent key={task.id} task={task} onOpenChange={onOpenChange} /> : null;
}

function CloseTaskContent({ task, onOpenChange }: Props & { task: TaskView }) {
  const { api } = useApp();
  const check = useQuery(closeCheckQuery(api, task.id));
  const close = useCloseTask(task.id, {
    onClosed: () => onOpenChange(false),
    // 確認のあとに変更が増えて断られたときは、その一覧を出す
    onError: () => check.refetch(),
  });
  const changed = check.data?.filter(hasChanges) ?? [];
  const noteOnly = check.data?.filter((b) => !hasChanges(b)) ?? [];
  const dirty = changed.length > 0;

  let body;
  if (check.isPending) {
    body = (
      <div className="flex justify-center p-6 text-ink-sub">
        <Spinner label="確認中" />
      </div>
    );
  } else if (check.isError) {
    body = (
      <ErrorState
        message={errorMessage(check.error)}
        onRetry={() => void check.refetch()}
        retrying={check.isFetching}
      />
    );
  } else {
    body = (
      <>
        {dirty ? (
          <>
            <p className="m-0">
              次の未コミットの変更と未 push のコミットを、ローカルブランチごと破棄します。元に戻せません。push
              済みのブランチと PR は残ります。
            </p>
            <Blockers blockers={changed} />
          </>
        ) : (
          <p className="m-0">
            {task.title} を削除します。エージェントを停止し、worktree とタスクのディレクトリを削除します。push
            済みのブランチと PR は残ります。
          </p>
        )}
        {noteOnly.length > 0 && <Blockers blockers={noteOnly} />}
      </>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="タスクを削除"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          {check.isSuccess && (
            <Button variant="danger" loading={close.isPending} onClick={() => close.mutate(dirty)}>
              {dirty ? "破棄して削除" : "タスクを削除"}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {body}
        {close.isError && <ErrorText>{errorMessage(close.error)}</ErrorText>}
      </div>
    </Dialog>
  );
}
