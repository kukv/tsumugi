import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, SquareTerminal } from "lucide-react";
import type { CSSProperties } from "react";
import { type AgentView, errorMessage, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showNotice } from "../../app/notice";
import { BarButton } from "../../ui/BarButton";
import { type TaskActions, TaskMenu } from "../task/TaskMenu";
import { agentLabel, orchestratorLabel } from "../workspace/agentStatus";

type Props = {
  task: TaskView;
  agent: AgentView;
  // 名前を変えているあいだは、名前の代わりに欄を出す
  renaming: boolean;
  onRenameEnd: () => void;
} & TaskActions;

// 見出しの帯はつかんで窓を動かせるので、押せるものは外す
const noDrag = { "--wails-draggable": "no-drag" } as CSSProperties;

// 会話の見出し。タスク名と相手、右にターミナルで開くとメニュー。帯の高さと余白は Shell が決める。
// オーケストレーターのいるタスクのエージェントは、オーケストレーターとの会話になる
export function ConversationHeader({ task, agent, renaming, onRenameEnd, ...actions }: Props) {
  const counterpart = task.solo || agent.role === "orchestrator" ? "あなた" : orchestratorLabel;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      {renaming ? (
        <RenameField task={task} onEnd={onRenameEnd} />
      ) : (
        <h1
          style={noDrag}
          title={task.name}
          onDoubleClick={() => actions.onRename(task)}
          className="m-0 min-w-0 cursor-default truncate text-ui font-semibold"
        >
          {task.title}
        </h1>
      )}
      <span className="ml-1.5 min-w-0 truncate text-xs text-ink-sub">
        {counterpart} ⇄ {agentLabel(agent)}
      </span>
      <div className="flex-1" />
      {agent.status !== "terminal" && <TerminalButton key={agent.id} agent={agent} />}
      <TaskMenu task={task} align="end" trigger={<BarButton icon={Ellipsis} label="タスクのメニュー" />} {...actions} />
    </div>
  );
}

// タスクの名前を変える欄。Enter か外を押すと決まり、Esc でやめる。空にすると、ブランチ名の表示に戻る
function RenameField({ task, onEnd }: { task: TaskView; onEnd: () => void }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const rename = useMutation({
    mutationFn: (title: string) => api.renameTask(task.id, title),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["tree"] }),
    onError: (e: unknown) => showNotice(errorMessage(e)),
  });
  return (
    <input
      autoFocus
      aria-label="タスクの名前"
      style={noDrag}
      defaultValue={task.title}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        // 変換の確定と取り消しでは終わらない(Safari は isComposing が偽で keyCode 229)
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Escape") e.currentTarget.value = task.title;
        if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
      }}
      // 決めるのはここだけ。Enter も Esc も、欄を離れることで終わる
      onBlur={(e) => {
        const title = e.currentTarget.value.trim();
        if (title !== task.title) rename.mutate(title);
        onEnd();
      }}
      className="-ml-2 h-7 w-64 min-w-0 rounded-control border border-accent bg-surface-2 px-2 text-ui font-semibold text-ink outline-none"
    />
  );
}

function TerminalButton({ agent }: { agent: AgentView }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const open = useMutation({
    mutationFn: () => api.openInTerminal(agent.id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["tree"] }),
    onError: (e: unknown) => showNotice(errorMessage(e)),
  });
  return (
    <BarButton icon={SquareTerminal} label="ターミナルで開く" disabled={open.isPending} onClick={() => open.mutate()} />
  );
}
