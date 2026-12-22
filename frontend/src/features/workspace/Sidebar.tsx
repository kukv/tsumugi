import { FolderPlus, Plus, Settings } from "lucide-react";
import type { CSSProperties } from "react";
import type { AgentView, TaskView, WorkspaceView } from "../../api/client";
import { Button } from "../../ui/Button";
import { cx } from "../../ui/cx";
import { EmptyState } from "../../ui/EmptyState";
import { IconButton } from "../../ui/IconButton";
import { OrchestratorMark, StatusDot } from "../../ui/StatusDot";
import { TreeItem } from "../../ui/TreeItem";
import { WorkspaceIcon } from "../../ui/WorkspaceIcon";
import { statusLabel } from "./agentStatus";
import { orderWorkspaces, visibleWorkspaces, waitingCount, workspaceColor, workspaceWaiting } from "./workspaceOrder";

type Props = {
  workspaces: WorkspaceView[];
  // ツリーをまだ取れていない(読み込み中・失敗)ときは偽。そのあいだは「ワークスペースがありません」を出さない
  ready?: boolean;
  // 最近開いた順のワークスペース名
  recent: string[];
  selectedWorkspace: string | null;
  selectedTaskId: string | null;
  selectedAgentId: string | null;
  onSelectWorkspace: (name: string) => void;
  // タスクを押したときは、オーケストレーターのいるタスクならオーケストレーター、ソロなら唯一のエージェントを選ぶ
  onSelect: (task: TaskView, agent: AgentView | null) => void;
  onNewTask: () => void;
  onNewWorkspace: () => void;
  onOpenSwitcher: () => void;
  onCloseWorkspace: (name: string) => void;
  onSettings: () => void;
};

// 信号ボタンの場所。つかんで窓を動かせる
const drag = { "--wails-draggable": "drag" } as CSSProperties;

const orchestratorOf = (task: TaskView) => task.agents.find((a) => a.role === "orchestrator");

// 左のサイドバー(幅 250px)。上から信号ボタンの場所、選んでいるワークスペースのタスク、「＋ 新しいタスク」、
// 下の帯にワークスペースのアイコン。データは受け取るだけで、取得は Shell が行う
export function Sidebar({
  workspaces,
  ready = true,
  recent,
  selectedWorkspace,
  selectedTaskId,
  selectedAgentId,
  onSelectWorkspace,
  onSelect,
  onNewTask,
  onNewWorkspace,
  onOpenSwitcher,
  onCloseWorkspace,
  onSettings,
}: Props) {
  const current = workspaces.find((w) => w.name === selectedWorkspace) ?? orderWorkspaces(workspaces, recent)[0] ?? null;
  const { shown, overflow } = visibleWorkspaces(workspaces, recent);

  return (
    <nav aria-label="ワークスペースとタスク" className="flex w-[250px] shrink-0 flex-col bg-ground">
      <div aria-hidden="true" className="h-[38px] shrink-0" style={drag} />
      {current ? (
        <>
          <div className="flex items-center gap-2 px-3.5 pb-2">
            <h2 className="m-0 min-w-0 flex-1 truncate text-ui font-semibold text-ink">{current.name}</h2>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`${current.name} を閉じる`}
              onClick={() => onCloseWorkspace(current.name)}
            >
              閉じる…
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2.5">
            {current.tasks.length === 0 ? (
              <p className="m-0 px-2 py-1 text-xs text-ink-sub">タスクはまだありません</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {current.tasks.map((task) => (
                  <TaskRows
                    key={task.id}
                    task={task}
                    selectedTaskId={selectedTaskId}
                    selectedAgentId={selectedAgentId}
                    onSelect={onSelect}
                  />
                ))}
              </ul>
            )}
          </div>
        </>
      ) : !ready ? (
        <div className="min-h-0 flex-1" />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-2.5">
          <EmptyState
            icon={<FolderPlus aria-hidden="true" className="size-7" strokeWidth={1.6} />}
            title="ワークスペースがありません"
            description="ワークスペースを作ると、その中にタスクを作れます。"
            action={
              <Button variant="secondary" onClick={onNewWorkspace}>
                ワークスペースを作る
              </Button>
            }
          />
        </div>
      )}
      <div className="px-2.5 pt-2">
        <Button variant="secondary" className="w-full" disabled={!current} onClick={onNewTask}>
          ＋ 新しいタスク
        </Button>
      </div>
      <div className="flex items-center gap-2 px-3.5 py-3">
        <div role="group" aria-label="ワークスペース" className="flex items-center gap-2">
          {shown.map((w) => (
            <WorkspaceIcon
              key={w.name}
              name={w.name}
              colorIndex={workspaceColor(w.name)}
              selected={w.name === current?.name}
              waiting={workspaceWaiting(w) > 0}
              onClick={() => onSelectWorkspace(w.name)}
            />
          ))}
        </div>
        {overflow && (
          <IconButton
            size="sm"
            label="ワークスペースの一覧を開く"
            icon={<span aria-hidden="true">…</span>}
            onClick={onOpenSwitcher}
          />
        )}
        <IconButton
          size="sm"
          label="ワークスペースを追加"
          icon={<Plus aria-hidden="true" className="size-4" strokeWidth={2} />}
          onClick={onNewWorkspace}
        />
        <IconButton
          size="sm"
          className="ml-auto"
          label="設定"
          icon={<Settings aria-hidden="true" className="size-4" strokeWidth={2} />}
          onClick={onSettings}
        />
      </div>
    </nav>
  );
}

type TaskRowsProps = Pick<Props, "selectedTaskId" | "selectedAgentId" | "onSelect"> & { task: TaskView };

function TaskRows({ task, selectedTaskId, selectedAgentId, onSelect }: TaskRowsProps) {
  const orchestrator = orchestratorOf(task);
  const taskSelected = task.id === selectedTaskId;

  // ソロのタスク: 1 行。状態の点と、色だけに頼らないよう状態の文言も付ける
  if (!orchestrator) {
    const agent = task.agents[0] ?? null;
    return (
      <li className={cx("rounded-control", taskSelected && "bg-selected")}>
        <TreeItem
          depth={0}
          label={task.name}
          marker={agent ? <StatusDot status={agent.status} /> : undefined}
          note={agent ? `ソロ・${statusLabel(agent.status)}` : "ソロ"}
          noteTone={agent?.status === "waiting" ? "waiting" : "sub"}
          selected={taskSelected}
          inBlock={taskSelected}
          onClick={() => onSelect(task, agent)}
        />
      </li>
    );
  }

  // オーケストレーターのいるタスク: 選んでいるときだけ、エージェントの行を並べる(オーケストレーターの行は作らない)
  const members = task.agents.filter((a) => a !== orchestrator);
  const waiting = waitingCount(task);
  // 指揮の状態は ◎ の色と文言で出す。返事待ちがあれば件数を見せ、指揮の状態は読み上げにだけ入れる
  const orchestratorState = `指揮 ${statusLabel(orchestrator.status)}`;
  return (
    <li className={cx("flex flex-col gap-1 rounded-control", taskSelected && "bg-selected")}>
      <TreeItem
        inBlock={taskSelected}
        depth={0}
        label={task.name}
        marker={<OrchestratorMark status={orchestrator.status} />}
        srNote={waiting > 0 ? orchestratorState : undefined}
        note={waiting > 0 ? `返事待ち ${waiting}` : orchestratorState}
        noteTone={waiting > 0 ? "waiting" : "sub"}
        selected={taskSelected && !members.some((a) => a.id === selectedAgentId)}
        onClick={() => onSelect(task, orchestrator)}
      />
      {taskSelected && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {members.map((agent) => (
            <li key={agent.id}>
              <TreeItem
                inBlock
                depth={1}
                label={agent.name}
                marker={<StatusDot status={agent.status} />}
                note={statusLabel(agent.status)}
                noteTone={agent.status === "waiting" ? "waiting" : "sub"}
                selected={agent.id === selectedAgentId}
                onClick={() => onSelect(task, agent)}
              />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
