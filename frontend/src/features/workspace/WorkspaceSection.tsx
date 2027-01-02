import { ArchiveRestore, ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import type { GroupView, TaskView, WorkspaceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { keyLabel } from "../../app/platform";
import type { DialogTarget } from "../../app/useShellDialog";
import { cx } from "../../ui/cx";
import { Disclosure } from "../../ui/Disclosure";
import { IconButton } from "../../ui/IconButton";
import { WorkspaceBadge } from "../../ui/WorkspaceBadge";
import { GroupMenu } from "./GroupMenu";
import { focusRing, MenuButton } from "./SidebarRow";
import { TaskRows, type TaskRowsProps } from "./TaskRows";
import { type Badge, collapsedBadge, groupSections } from "./taskSections";
import { shortcutCount } from "./workspaceOrder";
import { WorkspaceRowMenu } from "./WorkspaceRowMenu";

type Props = {
  workspace: WorkspaceView;
  // 並びの番号と色
  index: number;
  color: number;
  current: boolean;
  isCollapsed: (key: string) => boolean;
  onToggle: (key: string) => void;
  rows: Omit<TaskRowsProps, "task" | "depth">;
  onPick: (name: string) => void;
  onNewTask: (workspace: string, groupId: string) => void;
  onOpenDialog: (target: DialogTarget) => void;
  onOpenSettings: (name: string) => void;
  onRemoveGroup: (workspace: string, groupId: string) => void;
  onRestore: (task: TaskView) => void;
};

const headerButton = cx("flex min-w-0 items-center gap-2 rounded-control text-left", focusRing);
const hoverOnly = "opacity-0 group-focus-within/header:opacity-100 group-hover/header:opacity-100";

// ワークスペースの行と、その下のグループとタスク
export function WorkspaceSection(props: Props) {
  const { workspace, index, color, current, isCollapsed, onToggle, rows } = props;
  const { platform } = useApp();
  const { name, title, dir, tasks, archivedTasks } = workspace;
  const open = !isCollapsed(`ws:${name}`);
  const hasGroups = workspace.groups.length > 0;
  const Chevron = open ? ChevronDown : ChevronRight;
  const newTask = (groupId: string) => props.onNewTask(name, groupId);
  const taskRows = (list: TaskView[]) => (
    <ul className="m-0 flex list-none flex-col gap-px p-0">
      {list.map((task) => (
        <TaskRows key={task.id} task={task} depth={hasGroups ? 2 : 1} {...rows} />
      ))}
    </ul>
  );

  return (
    // ワークスペースどうしは、余白と横の区切り線で分ける
    <li className="mt-1.5 flex flex-col gap-px border-t border-line pt-1.5 first:mt-0 first:border-t-0 first:pt-0">
      <div className="group/header relative flex h-8 shrink-0 items-center gap-1 rounded-control pr-1 hover:bg-hover">
        <button
          type="button"
          aria-label={`${title} の開閉`}
          aria-expanded={open}
          onClick={() => onToggle(`ws:${name}`)}
          // 幅を詰めて、アイコンを左から 20px に置く。字下げはここを起点にする
          className={cx("flex h-6 w-4 shrink-0 items-center justify-center rounded-control text-ink-sub", focusRing)}
        >
          <Chevron aria-hidden="true" className="size-3.5" strokeWidth={2} />
        </button>
        <button
          type="button"
          data-row={`ws:${name}`}
          title={dir}
          aria-current={current ? "location" : undefined}
          onClick={() => props.onPick(name)}
          className={cx(headerButton, "h-8 flex-1", "font-bold", current ? "text-ink" : "text-ink-sub")}
        >
          <WorkspaceBadge name={title} colorIndex={color} />
          <span className="min-w-0 truncate">{title}</span>
        </button>{" "}
        {!open && <BadgeNote badge={collapsedBadge(tasks, rows.doneTaskIds)} />}
        {index < shortcutCount && (
          <kbd className={cx("shrink-0 font-sans text-2xs text-ink-sub", hoverOnly)}>
            {keyLabel(platform, String(index + 1))}
          </kbd>
        )}
        <IconButton
          label={`${title} に新しいタスク`}
          title="新しいタスク"
          icon={<Plus aria-hidden="true" className="size-4" strokeWidth={1.8} />}
          className={hoverOnly}
          onClick={(e) => {
            e.currentTarget.focus();
            newTask("");
          }}
        />
        <WorkspaceRowMenu
          workspace={workspace}
          trigger={
            <MenuButton
              aria-label={`${title} のメニュー`}
              className={cx("static shrink-0 group-focus-within/header:opacity-100 group-hover/header:opacity-100")}
            />
          }
          onNewTask={() => newTask("")}
          onOpenDialog={props.onOpenDialog}
          onOpenSettings={props.onOpenSettings}
        />
      </div>
      {open && (
        <div role="group" aria-label={title} className="flex flex-col gap-px">
          {groupSections(workspace).map(({ group, tasks: list }) =>
            !hasGroups ? (
              <div key="all">{taskRows(list)}</div>
            ) : (
              <GroupBlock
                key={group?.id ?? ""}
                group={group}
                tasks={list}
                foldKey={group ? `group:${group.id}` : `ungrouped:${name}`}
                doneTaskIds={rows.doneTaskIds}
                isCollapsed={isCollapsed}
                onToggle={onToggle}
                onNewTask={newTask}
                onRename={(groupId) => props.onOpenDialog({ kind: "renameGroup", workspace: name, groupId })}
                onRemove={(groupId) => props.onRemoveGroup(name, groupId)}
              >
                {taskRows(list)}
              </GroupBlock>
            ),
          )}
          {tasks.length === 0 && <p className="m-0 py-1 pr-2 pl-9 text-ink-sub">まだありません</p>}
          {archivedTasks.length > 0 && (
            <ArchivedTasks
              tasks={archivedTasks}
              open={rows.isOpened(`archived:${name}`)}
              onOpenChange={() => rows.toggleOpened(`archived:${name}`)}
              onRestore={props.onRestore}
              onDelete={rows.onClose}
            />
          )}
        </div>
      )}
    </li>
  );
}

// グループ(group が null なら未分類)の見出しと、その下のタスク
function GroupBlock({
  group,
  tasks,
  foldKey,
  doneTaskIds,
  isCollapsed,
  onToggle,
  onNewTask,
  onRename,
  onRemove,
  children,
}: {
  group: GroupView | null;
  tasks: TaskView[];
  foldKey: string;
  doneTaskIds: string[];
  isCollapsed: (key: string) => boolean;
  onToggle: (key: string) => void;
  onNewTask: (groupId: string) => void;
  onRename: (groupId: string) => void;
  onRemove: (groupId: string) => void;
  children: React.ReactNode;
}) {
  const title = group?.title ?? "未分類";
  const open = !isCollapsed(foldKey);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-px">
      <div className="group/header flex h-7 shrink-0 items-center gap-1 rounded-control pr-1 hover:bg-hover">
        <button
          type="button"
          data-row={foldKey}
          title={title}
          aria-expanded={open}
          onClick={() => onToggle(foldKey)}
          className={cx(headerButton, "h-7 flex-1 gap-1 pl-9 text-2xs font-semibold text-ink-sub")}
        >
          <Chevron aria-hidden="true" className="size-3" strokeWidth={2} />
          <span className="min-w-0 truncate">{title}</span>
          <span aria-hidden="true" className="shrink-0 font-normal">
            {tasks.length}
          </span>
        </button>{" "}
        {!open && <BadgeNote badge={collapsedBadge(tasks, doneTaskIds)} />}
        {group && (
          <GroupMenu
            group={group}
            trigger={
              <MenuButton
                aria-label={`${title} のメニュー`}
                className="static shrink-0 group-focus-within/header:opacity-100 group-hover/header:opacity-100"
              />
            }
            onNewTask={() => onNewTask(group.id)}
            onRename={() => onRename(group.id)}
            onRemove={() => onRemove(group.id)}
          />
        )}
      </div>
      {/* 縦の線は、開閉の矢印の下に、中の最後まで引く */}
      {open && (
        <div className="relative before:pointer-events-none before:absolute before:inset-y-0 before:left-[42px] before:z-10 before:w-px before:bg-line">
          {children}
        </div>
      )}
    </div>
  );
}

function BadgeNote({ badge }: { badge: Badge }) {
  if (!badge) return null;
  if (badge.kind === "working") return <span className="shrink-0 text-2xs text-ink-sub">作業中 {badge.count}</span>;
  return (
    <span className="flex shrink-0 gap-1.5 text-2xs font-medium">
      {badge.waiting > 0 && <span className="text-waiting">対応待ち {badge.waiting}</span>}{" "}
      {badge.done > 0 && <span className="text-done">完了 {badge.done}</span>}
    </span>
  );
}

// アーカイブ済みのタスク。会話は開けず、戻すか削除だけできる
function ArchivedTasks({
  tasks,
  open,
  onOpenChange,
  onRestore,
  onDelete,
}: {
  tasks: TaskView[];
  open: boolean;
  onOpenChange: () => void;
  onRestore: (task: TaskView) => void;
  onDelete: (task: TaskView) => void;
}) {
  return (
    <div className="pl-8">
      <Disclosure
        quiet
        flush
        open={open}
        onOpenChange={onOpenChange}
        summary={<span>アーカイブ済み {tasks.length}</span>}
      >
        <ul className="m-0 flex max-h-40 list-none flex-col overflow-y-auto p-0">
          {tasks.map((task) => (
            <li
              key={task.id}
              data-row={`archived:${task.id}`}
              tabIndex={-1}
              className={cx("flex h-8 shrink-0 items-center rounded-control pl-4", focusRing)}
            >
              <span title={task.name} className="min-w-0 flex-1 truncate text-ink-sub">
                {task.title}
              </span>
              <IconButton
                label={`${task.title} を戻す`}
                title="戻す"
                icon={<ArchiveRestore aria-hidden="true" className="size-4" strokeWidth={1.8} />}
                onClick={() => onRestore(task)}
              />
              <IconButton
                label={`${task.title} を削除`}
                title="削除"
                icon={<Trash2 aria-hidden="true" className="size-4" strokeWidth={1.8} />}
                onClick={(e) => {
                  // macOS の WebKit は押してもフォーカスを当てない。ダイアログを閉じたときに戻れるよう、自分で当てる
                  e.currentTarget.focus();
                  onDelete(task);
                }}
              />
            </li>
          ))}
        </ul>
      </Disclosure>
    </div>
  );
}
