import { FolderPlus, Plus } from "lucide-react";
import { useState } from "react";
import { type AgentView, errorMessage, type TaskView } from "../../api/client";
import { Button } from "../../ui/Button";
import { EmptyState } from "../../ui/EmptyState";
import { ErrorState } from "../../ui/ErrorState";
import { IconButton } from "../../ui/IconButton";
import { Spinner } from "../../ui/Spinner";
import { StatusDot } from "../../ui/StatusDot";
import { TreeItem } from "../../ui/TreeItem";
import { agentLabel, statusLabel } from "./agentStatus";
import { useTree } from "./useTree";

type Props = {
  selectedAgentId: string | null;
  // タスクを押したときは、そのタスクの最初のエージェント(オーケストレーターのいるタスクならオーケストレーター、ソロなら唯一のエージェント)を選ぶ
  onSelect: (task: TaskView, agent: AgentView | null) => void;
  // ソロのタスクの行の「＋」。そのタスクにオーケストレーターを付けるダイアログを開く
  onAddAgent: (task: TaskView) => void;
  onNewTask: () => void;
  onNewWorkspace: () => void;
};

// 左のツリー。ワークスペース → タスク → エージェント。下に作るボタン。
// オーケストレーターのいるタスクでは、Go が agents の先頭にオーケストレーターを置くので、その順に並べる
export function WorkspaceTree({ selectedAgentId, onSelect, onAddAgent, onNewTask, onNewWorkspace }: Props) {
  const tree = useTree();
  // たたんだワークスペースの名前。初めは全部開いておく
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (name: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(name)) next.add(name);
      return next;
    });

  let body;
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
  } else if (tree.data.length === 0) {
    body = (
      <EmptyState
        icon={<FolderPlus aria-hidden="true" className="size-7" strokeWidth={1.6} />}
        title="ワークスペースがありません"
        description="ワークスペースを作ると、その中にタスクを作れます。"
      />
    );
  } else {
    body = (
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {tree.data.map((ws) => {
          const open = !collapsed.has(ws.name);
          return (
            <li key={ws.name} className="flex flex-col gap-1">
              <TreeItem depth={0} heading label={ws.name} expanded={open} onClick={() => toggle(ws.name)} />
              {open && ws.tasks.length === 0 && <p className="m-0 py-1 pl-10 text-xs text-ink-sub">タスクはまだありません</p>}
              {open && ws.tasks.length > 0 && (
                <ul className="m-0 flex list-none flex-col gap-1 p-0">
                  {ws.tasks.map((task) => (
                    <li key={task.id} className="flex flex-col gap-1">
                      <TreeItem
                        depth={1}
                        label={task.name}
                        onClick={() => onSelect(task, task.agents[0] ?? null)}
                        action={
                          task.solo
                            ? (labelId) => (
                                <IconButton
                                  size="sm"
                                  label="エージェントを追加"
                                  // 同じ名前のボタンが並ぶので、どのタスクのものかを説明として読ませる
                                  aria-describedby={labelId}
                                  onClick={() => onAddAgent(task)}
                                  icon={<Plus aria-hidden="true" className="size-3.5" strokeWidth={2} />}
                                />
                              )
                            : undefined
                        }
                      />
                      <ul className="m-0 flex list-none flex-col gap-1 p-0">
                        {task.agents.map((agent) => (
                          <li key={agent.id}>
                            <TreeItem
                              depth={2}
                              label={agentLabel(agent)}
                              marker={<StatusDot status={agent.status} />}
                              note={statusLabel(agent.status)}
                              noteTone={agent.status === "waiting" ? "waiting" : "sub"}
                              selected={agent.id === selectedAgentId}
                              onClick={() => onSelect(task, agent)}
                            />
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  const hasWorkspace = (tree.data?.length ?? 0) > 0;
  return (
    <nav
      aria-label="ワークスペースとタスク"
      className="flex w-[270px] shrink-0 flex-col gap-2 border-r border-line bg-surface px-2.5 py-3.5"
    >
      <div className="min-h-0 flex-1 overflow-y-auto">{body}</div>
      <Button variant="secondary" className="w-full" disabled={!hasWorkspace} onClick={onNewTask}>
        ＋ 新しいタスク
      </Button>
      <Button variant="ghost" className="w-full" onClick={onNewWorkspace}>
        ＋ ワークスペース
      </Button>
    </nav>
  );
}
