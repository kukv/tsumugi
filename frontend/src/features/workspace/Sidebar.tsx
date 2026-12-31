import { ArchiveRestore, Ellipsis, type LucideIcon, MonitorSmartphone, Settings, Trash2 } from "lucide-react";
import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from "react";
import type { AgentStatus, AgentView, TaskView, WorkspaceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { cx } from "../../ui/cx";
import { Disclosure } from "../../ui/Disclosure";
import { drag } from "../../ui/drag";
import { IconButton } from "../../ui/IconButton";
import { StatusGlyph } from "../../ui/StatusGlyph";
import { RemoteTasks } from "../remote/RemoteTasks";
import { useRemoteStatus } from "../remote/useRemote";
import { type AgentActions, AgentMenu } from "../task/AgentMenu";
import { type TaskActions, TaskMenu } from "../task/TaskMenu";
import { statusLabel } from "./agentStatus";
import { leadOf } from "./lastSeen";
import { PlanUsage } from "./PlanUsage";
import { taskActivity } from "./taskStatus";
import { waitingCount } from "./workspaceOrder";

type Props = {
  workspace: WorkspaceView | null;
  // ツリーをまだ取れていない(読み込み中・失敗)ときは偽。そのあいだは「まだありません」を出さない
  ready: boolean;
  // ワークスペース名のボタンと、押して出るメニュー
  switcher: ReactNode;
  selectedTaskId: string | null;
  selectedAgentId: string | null;
  // 完了(作業が終わり、まだ見ていない)のタスク
  doneTaskIds: string[];
  // タスクを押したときは、リードがいればリード、ソロなら唯一のエージェントを選ぶ
  onSelect: (task: TaskView, agent: AgentView | null) => void;
  onSettings: () => void;
  // リモート接続を開く。設定がオフなら渡さず、行も出さない
  onRemote?: () => void;
  // アーカイブ済みのタスクを一覧に戻す
  onRestore: (task: TaskView) => void;
} & TaskActions &
  AgentActions;

const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-accent-ink focus-visible:ring-inset";

// 左のサイドバー(幅 260px)。上から、上端の段(ボタンは Shell が重ねる)、ワークスペース名、タスクの一覧、アーカイブ済み、プランの使用率、リモート接続(設定がオンのときだけ)、設定と版。
// 窓の地に直接置き、ツリーは受け取るだけで、取得は Shell が行う(プランの使用率は PlanUsage が自分で読む)
export function Sidebar({ workspace, ready, switcher, onSettings, onRemote, onRestore, ...rest }: Props) {
  const { version } = useApp();
  return (
    <nav aria-label="ワークスペースとタスク" className="flex w-[260px] shrink-0 flex-col">
      <div aria-hidden="true" className="h-[52px] shrink-0" style={drag} />
      {workspace && <div className="px-2">{switcher}</div>}
      <h2 className="m-0 mt-3 flex h-7 shrink-0 items-center px-4 text-2xs font-semibold text-ink-sub">タスク</h2>
      <ul className="m-0 flex min-h-0 flex-1 list-none flex-col gap-px overflow-y-auto px-2 py-0.5">
        {workspace?.tasks.map((task) => (
          <TaskRows key={task.id} task={task} {...rest} />
        ))}
        {ready && workspace?.tasks.length === 0 && <li className="px-2 py-1 text-ink-sub">まだありません</li>}
        {onRemote && <RemoteTasks />}
      </ul>
      {workspace && workspace.archivedTasks.length > 0 && (
        <ArchivedTasks
          key={workspace.name}
          tasks={workspace.archivedTasks}
          onRestore={onRestore}
          onDelete={rest.onClose}
        />
      )}
      <PlanUsage />
      {onRemote && (
        <div className="flex px-2 pt-2">
          <RemoteButton onClick={onRemote} />
        </div>
      )}
      <div className="flex items-center gap-2 p-2">
        <FootButton icon={Settings} label="設定" onClick={onSettings} />
        <span className="shrink-0 pr-2 text-2xs text-ink-sub">{version}</span>
      </div>
    </nav>
  );
}

// リモート接続を開く行。つながっている相手がいる間だけ、右に印を出す。
// 設定がオンのときだけ描くので、オフでは状態を問い合わせない
function RemoteButton({ onClick }: { onClick: () => void }) {
  const connected = useRemoteStatus().data?.peers.filter((peer) => peer.connected).length ?? 0;
  const note = connected === 0 ? undefined : connected === 1 ? "接続中" : `${connected} 台接続中`;
  return <FootButton icon={MonitorSmartphone} label="リモート接続" note={note} onClick={onClick} />;
}

// サイドバーの下の、ダイアログを開く行
function FootButton({
  icon: Icon,
  label,
  note,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  note?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        // macOS の WebKit は、ボタンをマウスで押してもフォーカスを当てない。ダイアログを閉じたときに戻れるよう、自分で当てる
        e.currentTarget.focus();
        onClick();
      }}
      className={cx(
        "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-control px-2 text-left text-ink-sub hover:bg-hover hover:text-ink",
        focusRing,
      )}
    >
      <Icon aria-hidden="true" className="size-4" strokeWidth={1.8} />
      {label}
      {note && (
        <>
          {/* 読み上げの名前が「名前 文言」になるよう間を空ける */}{" "}
          <span className="ml-auto shrink-0 text-2xs">{note}</span>
        </>
      )}
    </button>
  );
}

// アーカイブ済みのタスク。会話は開けず、戻すか削除だけできる
function ArchivedTasks({
  tasks,
  onRestore,
  onDelete,
}: {
  tasks: TaskView[];
  onRestore: (task: TaskView) => void;
  onDelete: (task: TaskView) => void;
}) {
  return (
    <div className="shrink-0 px-2 py-1">
      <Disclosure quiet summary={<span>アーカイブ済み {tasks.length}</span>}>
        <ul className="m-0 flex max-h-40 list-none flex-col overflow-y-auto p-0">
          {tasks.map((task) => (
            <li key={task.id} className="flex h-8 shrink-0 items-center">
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
                  // ダイアログを閉じたときに戻れるよう、自分でフォーカスを当てる(FootButton と同じ)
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

type TaskRowsProps = Omit<Props, "workspace" | "ready" | "switcher" | "onSettings" | "onRemote" | "onRestore"> & {
  task: TaskView;
};

function TaskRows({
  task,
  selectedTaskId,
  selectedAgentId,
  doneTaskIds,
  onSelect,
  onCloseAgent,
  onReopenAgent,
  ...actions
}: TaskRowsProps) {
  const counterpart = leadOf(task);
  const lead = counterpart?.role === "lead" ? counterpart : null;
  const selected = task.id === selectedTaskId;
  // エージェントの行を並べるのは、リードのいるタスクを選んでいるときだけ。リードの行は作らない
  const members = lead && selected ? task.agents.filter((a) => a !== lead) : [];
  const open = members.filter((a) => !a.closed);
  const closed = members.filter((a) => a.closed);
  const agentRow = (agent: AgentView, indent: boolean) => (
    <li key={agent.id}>
      <Row
        indent={indent}
        glyph={<StatusGlyph status={agent.status} />}
        label={agent.title}
        // 表示名の無いエージェントは、label がもう worktree の名前
        sub={agent.title === agent.name ? undefined : agent.name}
        // 切れた名前を確かめられるようにする
        tooltip={agent.title === agent.name ? undefined : `${agent.title}（${agent.name}）`}
        note={<StatusNote status={agent.status} />}
        selected={agent.id === selectedAgentId}
        onClick={() => onSelect(task, agent)}
        menu={
          <AgentMenu
            agent={agent}
            trigger={<MenuButton aria-label={`${agent.title} のメニュー`} />}
            onCloseAgent={onCloseAgent}
            onReopenAgent={onReopenAgent}
          />
        }
      />
    </li>
  );
  const activity = taskActivity(task);
  // 動き出した直後は、まだ完了の記録が残っていることがある
  const status = activity === "idle" && doneTaskIds.includes(task.id) ? "done" : activity;
  return (
    <li className="flex flex-col gap-px">
      <Row
        glyph={<StatusGlyph status={status} />}
        label={task.title}
        // 名前を変えたタスクでも、作ったときのタスク名を確かめられるようにする
        tooltip={task.name}
        note={<StatusNote status={status} count={lead ? waitingCount(task) : undefined} />}
        selected={selected && !members.some((a) => a.id === selectedAgentId)}
        onClick={() => onSelect(task, counterpart)}
        menu={<TaskMenu task={task} trigger={<MenuButton aria-label={`${task.title} のメニュー`} />} {...actions} />}
      />
      {open.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-px p-0">{open.map((a) => agentRow(a, true))}</ul>
      )}
      {closed.length > 0 && (
        <div className="pl-5">
          <Disclosure quiet summary={<span>クローズ済み {closed.length}</span>}>
            <ul className="m-0 flex list-none flex-col gap-px p-0">{closed.map((a) => agentRow(a, false))}</ul>
          </Disclosure>
        </div>
      )}
    </li>
  );
}

// 行の右端の文言に重ねて出す、メニューのボタン
const MenuButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(
  function MenuButton(props, ref) {
    return (
      <button
        ref={ref}
        type="button"
        {...props}
        className={cx(
          "absolute top-1 right-1 flex size-6 items-center justify-center rounded-control text-ink-sub opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-hover hover:text-ink data-[state=open]:opacity-100",
          focusRing,
        )}
      >
        <Ellipsis aria-hidden="true" className="size-4" strokeWidth={2} />
      </button>
    );
  },
);

function Row({
  glyph,
  label,
  sub,
  tooltip,
  note,
  selected,
  indent = false,
  onClick,
  menu,
}: {
  glyph: ReactNode;
  label: string;
  // label の右に薄く添える名前(worktree の名前)
  sub?: string;
  tooltip?: string;
  note: ReactNode;
  selected: boolean;
  indent?: boolean;
  onClick: () => void;
  // 右端の文言に重ねて出すメニュー。行に触れるか、行の中にフォーカスがあるか、開いているあいだ見せる
  menu?: ReactNode;
}) {
  return (
    <div className="group relative">
      <button
        type="button"
        title={tooltip}
        aria-current={selected ? "true" : undefined}
        onClick={onClick}
        className={cx(
          "flex h-8 w-full items-center gap-2 rounded-control pr-2.5 text-left",
          indent ? "pl-7" : "pl-2",
          // 選んだ行と触れている行の明るい地では、副文字の比が 4.5:1 を割るか余裕が無いので、文字の色まで上げる
          selected
            ? "bg-selected font-medium [--color-ink-sub:var(--color-ink)]"
            : "text-ink/85 group-hover:bg-hover group-hover:[--color-ink-sub:var(--color-ink)]",
          focusRing,
        )}
      >
        {glyph}
        {/* 読み上げの名前が「名前 文言」になるよう間を空ける(flex なので見た目は変わらない) */}
        <span className="min-w-0 flex-1 truncate">{label}</span>{" "}
        {sub && (
          <>
            <span className="max-w-24 shrink-0 truncate text-2xs text-ink-sub">{sub}</span>{" "}
          </>
        )}
        <span
          className={cx(
            "shrink-0 text-2xs",
            !!menu && "group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[data-state=open]]:opacity-0",
          )}
        >
          {note}
        </span>
      </button>
      {menu}
    </div>
  );
}

// 見る必要がある状態だけ文言を出す。ほかは印で示し、読み上げにだけ入れる。count は対応待ちの件数
function StatusNote({ status, count }: { status: AgentStatus | "done"; count?: number }) {
  const label = statusLabel(status);
  if (status === "waiting") {
    return <span className="font-medium text-waiting">{count === undefined ? label : `${label} ${count}`}</span>;
  }
  if (status === "done") return <span className="font-medium text-done">{label}</span>;
  return <span className="sr-only">{label}</span>;
}
