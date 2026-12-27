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

// ワークスペースを閉じる。タスクごとに今の CheckClose を並べ、閉じられるものだけ閉じるか、全部閉じてからワークスペースを閉じる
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
  // 開くたびに worktree の今の様子を調べ直す(残しておかない)
  const checks = useQueries({
    queries: workspace.tasks.map((t) => ({
      queryKey: ["close-check", t.id],
      queryFn: () => api.checkClose(t.id),
      gcTime: 0,
      staleTime: 0,
    })),
  });
  const blockers = Object.fromEntries(workspace.tasks.map((t, i) => [t.id, checks[i]?.data]));
  const rows = closeRows(workspace.tasks, blockers);
  const closable = rows.filter((r) => r.closable);
  const failedCheck = checks.find((c) => c.isError);

  // 途中で失敗しても、そこまでに閉じたタスクは閉じたまま。ツリーと妨げを調べ直す(終わるまで押せないままにする)
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["tree"] }),
      queryClient.invalidateQueries({ queryKey: ["close-check"] }),
    ]);
  const closeSome = useMutation({
    mutationFn: async (tasks: TaskView[]) => {
      for (const t of tasks) await api.closeTask(t.id);
    },
    onSettled: refresh,
  });
  const closeAll = useMutation({
    mutationFn: async (tasks: TaskView[]) => {
      for (const t of tasks) await api.closeTask(t.id);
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
    <Sheet open onOpenChange={onSheetOpenChange} title={`${workspace.name} を削除しますか?`}>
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
              const stopped = !row.closable && blockers[row.task.id] !== undefined;
              return (
                <li key={row.task.id}>
                  <Card>
                    <div className="flex items-start gap-3">
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="font-semibold break-all">{row.task.title}</span>
                        {row.closable ? (
                          <span className="text-xs text-ink-sub">終了できます</span>
                        ) : (
                          <ul className="m-0 flex list-none flex-col p-0 text-xs">
                            {row.reasons.map((reason) => (
                              <li key={reason}>{reason}</li>
                            ))}
                          </ul>
                        )}
                        {working.map((a) => (
                          <span key={a.id} className="text-xs text-ink-sub">
                            {agentLabel(a)} が作業中です。終了すると停止します
                          </span>
                        ))}
                      </div>
                      {stopped && (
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
            終了できる {closable.length} 件だけ終了
          </Button>
          <Button
            variant="danger"
            disabled={closable.length !== rows.length || busy}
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
