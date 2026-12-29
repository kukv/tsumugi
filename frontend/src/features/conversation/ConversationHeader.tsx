import { Ellipsis } from "lucide-react";
import { type RefObject, useEffect, useRef } from "react";
import type { AgentView, TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { isLocal } from "../../app/machines";
import { BarButton } from "../../ui/BarButton";
import { noDrag } from "../../ui/drag";
import { isComposing } from "../../ui/keys";
import { type TaskActions, TaskMenu } from "../task/TaskMenu";
import { useRenameTask } from "../task/useTaskActions";
import { agentLabel, leadLabel } from "../workspace/agentStatus";

type Props = {
  task: TaskView;
  agent: AgentView;
  // 名前を変えているあいだは、名前の代わりに欄を出す
  renaming: boolean;
  onRenameEnd: () => void;
  // 会話の入力欄。名前の変更をキーで終えたら、ここへフォーカスを移す
  composerRef: RefObject<HTMLTextAreaElement | null>;
} & TaskActions;

// 会話の見出し。タスク名と相手、右にメニュー。帯の高さと余白は Shell が決める。
// エージェントは、リードとの会話になる。サイドバーを閉じていても分かるよう、手元以外の PC の名前も出す
export function ConversationHeader({ task, agent, renaming, onRenameEnd, composerRef, ...actions }: Props) {
  const menuRef = useRef<HTMLButtonElement>(null);
  const { machine, online } = useApp();
  const counterpart = agent.role === "lead" ? "あなた" : leadLabel;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      {renaming ? (
        <RenameField
          task={task}
          onEnd={onRenameEnd}
          // 入力欄が無ければ、メニューのボタンへ移す
          onLeaveByKey={() => (composerRef.current ?? menuRef.current)?.focus()}
        />
      ) : (
        <h1
          style={noDrag}
          title={task.name}
          onDoubleClick={online ? () => actions.onRename(task) : undefined}
          className="m-0 min-w-0 cursor-default truncate text-ui font-semibold"
        >
          {task.title}
        </h1>
      )}
      <span className="ml-1.5 min-w-0 truncate text-xs text-ink-sub">
        {counterpart} ⇄ {agentLabel(agent)}
        {!isLocal(machine) && ` ・ ${machine.name}`}
      </span>
      <div className="flex-1" />
      <TaskMenu
        task={task}
        align="end"
        trigger={<BarButton ref={menuRef} icon={Ellipsis} label="タスクのメニュー" />}
        {...actions}
      />
    </div>
  );
}

// タスクの名前を変える欄。Enter か外を押すと決まり、Esc でやめる。空にすると、作ったときのタスク名の表示に戻る
function RenameField({ task, onEnd, onLeaveByKey }: { task: TaskView; onEnd: () => void; onLeaveByKey: () => void }) {
  const rename = useRenameTask(task.id);
  const field = useRef<HTMLInputElement>(null);
  // 全部を選ぶのは出たときだけ。フォーカスのたびに選ぶと、窓に戻って続きを打ったときに書きかけが消える
  useEffect(() => field.current?.select(), []);
  return (
    <input
      ref={field}
      autoFocus
      aria-label="タスク名"
      style={noDrag}
      defaultValue={task.title}
      // バックエンドの上限(domain/task の titleMaxLen)と同じ
      maxLength={100}
      onKeyDown={(e) => {
        // 変換の確定と取り消しでは終わらない
        if (isComposing(e.nativeEvent)) return;
        if (e.key !== "Enter" && e.key !== "Escape") return;
        // 移った先の入力欄に、この Enter で改行が入らないようにする
        e.preventDefault();
        if (e.key === "Escape") e.currentTarget.value = task.title;
        onLeaveByKey();
      }}
      // 決めるのはここだけ。Enter も Esc も、欄を離れることで終わる
      onBlur={(e) => {
        // 窓がフォーカスを失っただけなら、欄は activeElement のまま。まだ決めない
        if (document.activeElement === e.currentTarget) return;
        const title = e.currentTarget.value.trim();
        if (title !== task.title) rename.mutate(title);
        onEnd();
      }}
      className="-ml-2 h-7 w-64 min-w-0 rounded-control border border-accent bg-surface-2 px-2 text-ui font-semibold text-ink outline-none"
    />
  );
}
