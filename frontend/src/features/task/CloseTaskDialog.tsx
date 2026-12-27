import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type BlockerView, errorMessage, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { Spinner } from "../../ui/Spinner";

type Props = {
  // 閉じるタスク。null なら出さない
  task: TaskView | null;
  onOpenChange: (open: boolean) => void;
};

// タスクを消す。未コミット・未 push があれば失うものの一覧を出し、破棄を選んだときだけ消す。無ければ確かめてから消す
export function CloseTaskDialog({ task, onOpenChange }: Props) {
  return task ? <CloseTaskContent key={task.id} task={task} onOpenChange={onOpenChange} /> : null;
}

function CloseTaskContent({ task, onOpenChange }: Props & { task: TaskView }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  // 開くたびに worktree の今の様子を調べ直す(残しておかない)
  const check = useQuery({
    queryKey: ["close-check", task.id],
    queryFn: () => api.checkClose(task.id),
    gcTime: 0,
    staleTime: 0,
  });
  const close = useMutation({
    mutationFn: (discard: boolean) => (discard ? api.discardTask(task.id) : api.closeTask(task.id)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["tree"] });
      onOpenChange(false);
    },
    // 確認のあとに変更が増えて断られたときは、その一覧を出す
    onError: () => check.refetch(),
  });
  const dirty = check.isSuccess && check.data.length > 0;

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
  } else if (dirty) {
    body = <Blockers blockers={check.data} />;
  } else {
    body = (
      <p className="m-0">
        {task.title} を削除します。エージェントを停止し、worktree とタスクのディレクトリを削除します。push
        済みのブランチと PR は残ります。
      </p>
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
        {close.isError && (
          <p role="alert" className="m-0 text-xs text-danger">
            {errorMessage(close.error)}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function Blockers({ blockers }: { blockers: BlockerView[] }) {
  return (
    <>
      <p className="m-0">
        次の未コミットの変更と未 push のコミットを、ローカルブランチごと破棄します。元に戻せません。push
        済みのブランチと PR は残ります。
      </p>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {blockers.map((b) => (
          <li key={b.worktree}>
            <Card>
              <div className="flex flex-col gap-1">
                <span className="font-semibold">{b.agent}</span>
                <span className="font-mono text-xs break-all text-ink-sub">{b.worktree}</span>
                {b.uncommitted.length > 0 && (
                  <>
                    <span className="text-xs text-ink-sub">未コミットのファイル</span>
                    <ul className="m-0 flex list-none flex-col p-0 font-mono text-xs">
                      {b.uncommitted.map((file) => (
                        <li key={file} className="break-all">
                          {file}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {b.unpushed > 0 && <span className="text-xs">未 push のコミット {b.unpushed} 件</span>}
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </>
  );
}
