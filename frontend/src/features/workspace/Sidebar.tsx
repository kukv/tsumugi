import { Ellipsis, Settings } from "lucide-react";
import type { ReactNode } from "react";
import type { AgentView, TaskView, WorkspaceView } from "../../api/client";
import { cx } from "../../ui/cx";
import { drag } from "../../ui/drag";
import { OrchestratorGlyph, StatusGlyph } from "../../ui/StatusGlyph";
import { type TaskActions, TaskMenu } from "../task/TaskMenu";
import { statusLabel } from "./agentStatus";
import { leadOf } from "./lastSeen";
import { PlanUsage } from "./PlanUsage";
import { waitingCount } from "./workspaceOrder";

type Props = {
  workspace: WorkspaceView | null;
  // ツリーをまだ取れていない(読み込み中・失敗)ときは偽。そのあいだは「まだありません」を出さない
  ready: boolean;
  // ワークスペース名のボタンと、押して出るメニュー
  switcher: ReactNode;
  selectedTaskId: string | null;
  selectedAgentId: string | null;
  // タスクを押したときは、オーケストレーターがいればオーケストレーター、ソロなら唯一のエージェントを選ぶ
  onSelect: (task: TaskView, agent: AgentView | null) => void;
  onSettings: () => void;
} & TaskActions;

const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-accent-ink focus-visible:ring-inset";

// 左のサイドバー(幅 260px)。上から、上端の段(ボタンは Shell が重ねる)、ワークスペース名、タスクの一覧、プランの使用率、設定。
// 窓の地に直接置き、ツリーは受け取るだけで、取得は Shell が行う(プランの使用率は PlanUsage が自分で読む)
export function Sidebar({ workspace, ready, switcher, onSettings, ...rest }: Props) {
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
      </ul>
      <PlanUsage />
      <div className="p-2">
        <button
          type="button"
          onClick={(e) => {
            // macOS の WebKit は、ボタンをマウスで押してもフォーカスを当てない。設定を閉じたときに戻れるよう、自分で当てる
            e.currentTarget.focus();
            onSettings();
          }}
          className={cx(
            "flex h-8 w-full items-center gap-2 rounded-control px-2 text-left text-ink-sub hover:bg-hover hover:text-ink",
            focusRing,
          )}
        >
          <Settings aria-hidden="true" className="size-4" strokeWidth={1.8} />
          設定
        </button>
      </div>
    </nav>
  );
}

type TaskRowsProps = Omit<Props, "workspace" | "ready" | "switcher" | "onSettings"> & { task: TaskView };

function TaskRows({ task, selectedTaskId, selectedAgentId, onSelect, ...actions }: TaskRowsProps) {
  const lead = leadOf(task);
  const orchestrator = lead?.role === "orchestrator" ? lead : null;
  const selected = task.id === selectedTaskId;
  // エージェントの行を並べるのは、オーケストレーターのいるタスクを選んでいるときだけ。オーケストレーターの行は作らない
  const members = orchestrator && selected ? task.agents.filter((a) => a !== orchestrator) : [];
  const waiting = orchestrator ? waitingCount(task) : 0;
  return (
    <li className="flex flex-col gap-px">
      <Row
        glyph={
          orchestrator ? (
            <OrchestratorGlyph status={orchestrator.status} />
          ) : (
            lead && <StatusGlyph status={lead.status} />
          )
        }
        label={task.title}
        // 名前を変えたタスクでも、作ったときのタスク名を確かめられるようにする
        tooltip={task.name}
        note={
          <>
            {/* 印の形と色で示していることを、読み上げにも入れる */}
            {orchestrator && (
              <span className="sr-only">指揮 {waiting > 0 && `${statusLabel(orchestrator.status)} `}</span>
            )}
            {waiting > 0 ? <WaitingNote>返事待ち {waiting}</WaitingNote> : lead && <StatusNote status={lead.status} />}
          </>
        }
        selected={selected && !members.some((a) => a.id === selectedAgentId)}
        onClick={() => onSelect(task, lead)}
        menu={
          <TaskMenu
            task={task}
            trigger={
              <button
                type="button"
                aria-label={`${task.title} のメニュー`}
                className={cx(
                  "absolute top-1 right-1 flex size-6 items-center justify-center rounded-control text-ink-sub opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-hover hover:text-ink data-[state=open]:opacity-100",
                  focusRing,
                )}
              >
                <Ellipsis aria-hidden="true" className="size-4" strokeWidth={2} />
              </button>
            }
            {...actions}
          />
        }
      />
      {members.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-px p-0">
          {members.map((agent) => (
            <li key={agent.id}>
              <Row
                indent
                glyph={<StatusGlyph status={agent.status} />}
                label={agent.name}
                note={<StatusNote status={agent.status} />}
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

function Row({
  glyph,
  label,
  tooltip,
  note,
  selected,
  indent = false,
  onClick,
  menu,
}: {
  glyph: ReactNode;
  label: string;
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

const WaitingNote = ({ children }: { children: ReactNode }) => (
  <span className="font-medium text-waiting">{children}</span>
);

function StatusNote({ status }: { status: string }) {
  if (status === "waiting") return <WaitingNote>{statusLabel(status)}</WaitingNote>;
  return <span className="text-ink-sub">{statusLabel(status)}</span>;
}
