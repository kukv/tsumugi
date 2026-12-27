import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage, type TaskView, type WorkspaceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showNotice } from "../../app/notice";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { CheckboxGroup } from "../../ui/CheckboxGroup";
import { ErrorState } from "../../ui/ErrorState";
import { Sheet } from "../../ui/Sheet";
import { agentLabel } from "./agentStatus";
import { closeRows } from "./closeWorkspace";

type Props = {
  // 閉じるワークスペース。null なら出さない
  workspace: WorkspaceView | null;
  onOpenChange: (open: boolean) => void;
  // 止まるタスクを開く(シートは閉じる)
  onOpenTask: (task: TaskView) => void;
  // ワークスペースを閉じ終えた後(ツリーを取り直してから)
  onClosed: (name: string) => void;
};

const removeDirValue = "remove-dir";
const discardValue = "discard";

// ワークスペースを閉じる。タスクごとに今の CheckClose を並べ、閉じられるものだけ閉じるか、全部閉じてからワークスペースを閉じる。
// 変更の残るタスクは、破棄を選んだときだけ一緒に消す。アーカイブ済みのタスクも並べる
export function CloseWorkspaceSheet({ workspace, ...rest }: Props) {
  return workspace ? <CloseWorkspaceContent key={workspace.name} workspace={workspace} {...rest} /> : null;
}

function CloseWorkspaceContent({
  workspace,
  onOpenChange,
  onOpenTask,
  onClosed,
}: Props & { workspace: WorkspaceView }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const [removeDir, setRemoveDir] = useState(true);
  const [discard, setDiscard] = useState(false);
  const tasks = [...workspace.tasks, ...workspace.archivedTasks];
  // 開くたびに worktree の今の様子を調べ直す(残しておかない)
  const checks = useQueries({
    queries: tasks.map((t) => ({
      queryKey: ["close-check", t.id],
      queryFn: () => api.checkClose(t.id),
      gcTime: 0,
      staleTime: 0,
    })),
  });
  const blockers = Object.fromEntries(tasks.map((t, i) => [t.id, checks[i]?.data]));
  const rows = closeRows(tasks, blockers);
  const closable = rows.filter((r) => r.closable);
  // 調べ終えて、変更が残っていたタスク
  const isDirty = (t: TaskView) => (blockers[t.id]?.length ?? 0) > 0;
  const dirty = tasks.filter(isDirty);
  const removable = rows.every((r) => r.closable || (discard && isDirty(r.task)));
  const failedCheck = checks.find((c) => c.isError);

  // 途中で失敗しても、そこまでに閉じたタスクは閉じたまま。ツリーと妨げを調べ直す(終わるまで押せないままにする)
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["tree"] }),
      queryClient.invalidateQueries({ queryKey: ["close-check"] }),
    ]);
  const closeSome = useMutation({
    mutationFn: async (targets: TaskView[]) => {
      for (const t of targets) await api.closeTask(t.id);
    },
    onSettled: refresh,
  });
  const closeAll = useMutation({
    mutationFn: async (targets: TaskView[]) => {
      for (const t of targets) await (discard && isDirty(t) ? api.discardTask(t.id) : api.closeTask(t.id));
      return api.closeWorkspace(workspace.name, removeDir);
    },
    onSuccess: async (result) => {
      if (result.dirKept) showNotice(`${result.dir} にほかのファイルがあるため、ディレクトリは残しました`);
      await queryClient.invalidateQueries({ queryKey: ["tree"] });
      onClosed(workspace.name);
    },
    onError: refresh,
  });
  const busy = closeSome.isPending || closeAll.isPending;
  const failure = closeAll.error ?? closeSome.error;
  // 閉じている途中は、Escape や幕のクリックでもシートを閉じない(失敗の理由を消さず、開き直して押し直させない)
  const onSheetOpenChange = (open: boolean) => {
    if (!busy) onOpenChange(open);
  };

  return (
    <Sheet open onOpenChange={onSheetOpenChange} title={`${workspace.title} を削除しますか?`}>
      <div className="flex flex-col gap-3">
        <p className="m-0 text-ink-sub">
          削除すると、すべてのエージェントを停止し、worktree
          とタスクの記録を削除します。削除するのはコミットのないブランチとマージ済みのローカルブランチだけで、push
          済みのブランチと PR には触れません。
        </p>
        {rows.length > 0 && (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {rows.map((row) => {
              const working = row.task.agents.filter((a) => a.status === "working" || a.status === "starting");
              const archived = workspace.archivedTasks.includes(row.task);
              return (
                <li key={row.task.id}>
                  <Card>
                    <div className="flex items-start gap-3">
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="font-semibold break-all">{row.task.title}</span>
                        {archived && <span className="text-xs text-ink-sub">アーカイブ済み</span>}
                        {row.closable ? (
                          <span className="text-xs text-ink-sub">削除できます</span>
                        ) : (
                          <ul className="m-0 flex list-none flex-col p-0 text-xs">
                            {row.reasons.map((reason) => (
                              <li key={reason}>{reason}</li>
                            ))}
                          </ul>
                        )}
                        {working.map((a) => (
                          <span key={a.id} className="text-xs text-ink-sub">
                            {agentLabel(a)} が作業中です。削除すると停止します
                          </span>
                        ))}
                      </div>
                      {isDirty(row.task) && !archived && (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`そのタスクを開く（${row.task.title}）`}
                          disabled={busy}
                          onClick={() => {
                            onOpenChange(false);
                            onOpenTask(row.task);
                          }}
                        >
                          そのタスクを開く
                        </Button>
                      )}
                    </div>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
        {failedCheck && (
          <ErrorState
            message={errorMessage(failedCheck.error)}
            onRetry={() => checks.filter((c) => c.isError).forEach((c) => void c.refetch())}
            retrying={checks.some((c) => c.isFetching)}
          />
        )}
        {dirty.length > 0 && (
          <CheckboxGroup
            label="残っている変更"
            options={[
              {
                value: discardValue,
                label: "未コミット・未 push の変更も破棄",
                description: "ローカルブランチごと削除します。元に戻せません",
              },
            ]}
            value={discard ? [discardValue] : []}
            onValueChange={(v) => setDiscard(v.includes(discardValue))}
            disabled={busy}
          />
        )}
        <CheckboxGroup
          label="ディレクトリ"
          options={[
            {
              value: removeDirValue,
              label: `${workspace.dir} も削除`,
              description: "中身がリポジトリへのリンクと空の tasks/ だけのときに削除します",
            },
          ]}
          value={removeDir ? [removeDirValue] : []}
          onValueChange={(v) => setRemoveDir(v.includes(removeDirValue))}
          disabled={busy}
        />
        {failure && (
          <p role="alert" className="m-0 text-xs text-danger">
            {errorMessage(failure)}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          <Button
            variant="secondary"
            disabled={closable.length === 0 || busy}
            loading={closeSome.isPending}
            onClick={() => {
              closeAll.reset();
              closeSome.mutate(closable.map((r) => r.task));
            }}
          >
            削除できる {closable.length} 件だけ削除
          </Button>
          <Button
            variant="danger"
            disabled={!removable || busy}
            loading={closeAll.isPending}
            onClick={() => {
              closeSome.reset();
              closeAll.mutate(rows.map((r) => r.task));
            }}
          >
            ワークスペースを削除
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
