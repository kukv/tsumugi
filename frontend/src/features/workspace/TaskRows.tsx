import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import type { AgentStatus, AgentView, CurrentWorkView, TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { cx } from "../../ui/cx";
import { Disclosure } from "../../ui/Disclosure";
import { StatusGlyph } from "../../ui/StatusGlyph";
import { type AgentActions, AgentMenu } from "../task/AgentMenu";
import { deleteCheckQuery } from "../task/closeCheck";
import { type TaskActions, TaskMenu } from "../task/TaskMenu";
import { agentLabel, statusLabel } from "./agentStatus";
import { leadOf } from "./lastSeen";
import { type Depth, focusRing, MenuButton, Row } from "./SidebarRow";
import { visibleAgents } from "./taskSections";
import { taskActivity } from "./taskStatus";
import { waitingCount } from "./workspaceOrder";

export type TaskRowsProps = {
  task: TaskView;
  // タスクの行の字下げ。下の行は 1 段深くする
  depth: 1 | 2;
  selectedTaskId: string | null;
  selectedAgentId: string | null;
  // 完了(作業が終わり、まだ見ていない)のタスク
  doneTaskIds: string[];
  works: ReadonlyMap<string, CurrentWorkView>;
  // 開いている「クローズ済み」と「アーカイブ済み」。親をたたんでも残すので、一覧が持つ
  isOpened: (key: string) => boolean;
  toggleOpened: (key: string) => void;
  // タスクを押したときは、リードがいればリード、ソロなら唯一のエージェントを選ぶ
  onSelect: (task: TaskView, agent: AgentView | null) => void;
} & TaskActions &
  AgentActions;

// タスクの行と、その下に並ぶリードとエージェントの行
export function TaskRows({
  task,
  depth,
  selectedTaskId,
  selectedAgentId,
  doneTaskIds,
  works,
  isOpened,
  toggleOpened,
  onSelect,
  onCloseAgent,
  onReopenAgent,
  onDeleteAgents,
  ...actions
}: TaskRowsProps) {
  const counterpart = leadOf(task);
  const solo = counterpart?.role !== "lead";
  const selected = task.id === selectedTaskId;
  const { lead, open, closed } = visibleAgents(task, selected);
  const current = (a: AgentView) => selected && a.id === selectedAgentId;
  const detailOf = (a: AgentView | null) => {
    // 取り直しに失敗すると古い文が残るので、動いている行にだけ出す
    const work = a && (a.status === "starting" || a.status === "working" || a.status === "waiting") && works.get(a.id);
    return work ? { detail: work.text, detailTitle: work.detail } : {};
  };
  const below = (depth + 1) as Depth;
  const agentRow = (agent: AgentView, at: Depth, note: ReactNode = <StatusNote status={agent.status} />) => (
    <li key={agent.id}>
      <Row
        rowId={`agent:${agent.id}`}
        depth={at}
        minor
        glyph={<StatusGlyph status={agent.status} />}
        label={agent.title}
        // 切れた名前と worktree の名前を確かめられるようにする。表示名が無ければ、label がもう worktree の名前
        tooltip={agent.title === agent.name ? undefined : `${agent.title}（${agent.name}）`}
        note={note}
        {...detailOf(agent)}
        selected={current(agent)}
        onClick={() => onSelect(task, agent)}
        menu={
          <AgentMenu
            agent={agent}
            trigger={<MenuButton aria-label={`${agent.title} のメニュー`} />}
            onCloseAgent={onCloseAgent}
            onReopenAgent={onReopenAgent}
            onDeleteAgents={onDeleteAgents}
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
        depth={depth}
        rowId={`task:${task.id}`}
        glyph={<StatusGlyph status={status} />}
        label={task.title}
        // 名前を変えたタスクでも、作ったときのタスク名を確かめられるようにする
        tooltip={task.name}
        note={<StatusNote status={status} count={solo ? undefined : waitingCount(task)} />}
        {...(solo ? detailOf(counterpart) : {})}
        selected={selected && !open.concat(closed).some(current)}
        onClick={() => onSelect(task, counterpart)}
        menu={<TaskMenu task={task} trigger={<MenuButton aria-label={`${task.title} のメニュー`} />} {...actions} />}
      />
      {(lead || open.length > 0 || closed.length > 0) && (
        // 縦の線は、タスクの印の下に、下の行の最後まで引く
        <div
          className={cx(
            "relative flex flex-col gap-px before:pointer-events-none before:absolute before:inset-y-0 before:z-10 before:w-px before:bg-line",
            depth === 1 ? "before:left-[43px]" : "before:left-[59px]",
          )}
        >
          <ul className="m-0 flex list-none flex-col gap-px p-0">
            {lead && (
              <li>
                {/* 選んだ印は、上のタスクの行に付ける */}
                <Row
                  depth={below}
                  minor
                  glyph={<StatusGlyph status={lead.status} />}
                  label={agentLabel(lead)}
                  note={<StatusNote status={lead.status} />}
                  {...detailOf(lead)}
                  selected={false}
                  onClick={() => onSelect(task, lead)}
                />
              </li>
            )}
            {open.map((a) => agentRow(a, below))}
          </ul>
          {closed.length > 0 && (
            <div className={depth === 1 ? "pl-11" : "pl-[60px]"}>
              <Disclosure
                quiet
                flush
                open={isOpened(`closed:${task.id}`)}
                onOpenChange={() => toggleOpened(`closed:${task.id}`)}
                summary={<span>クローズ済み {closed.length}</span>}
              >
                <ClosedAgents
                  agents={closed}
                  row={(a, note) => agentRow(a, 0, note)}
                  onDeleteAll={() => onDeleteAgents(closed)}
                />
              </Disclosure>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

// クローズ済みのエージェントの行と、まとめて消すボタン。開いているあいだだけ描くので、残った変更もそのときだけ調べる
function ClosedAgents({
  agents,
  row,
  onDeleteAll,
}: {
  agents: AgentView[];
  row: (agent: AgentView, note: ReactNode) => ReactNode;
  onDeleteAll: () => void;
}) {
  const { api } = useApp();
  const check = useQuery(
    deleteCheckQuery(
      api,
      agents.map((a) => a.id),
    ),
  );
  // 自動で削除されずに残る理由。調べられなければ出さない
  const note = (a: AgentView) => {
    const remains = check.data?.find((r) => r.agentId === a.id);
    if (!remains || remains.disposable) return undefined;
    return remains.uncommitted.length > 0 ? "未コミットの変更あり" : "要確認";
  };
  return (
    <ul className="m-0 flex list-none flex-col gap-px p-0">
      {agents.map((a) => row(a, note(a)))}
      <li>
        <button
          type="button"
          onClick={(e) => {
            // macOS の WebKit は押してもフォーカスを当てない。ダイアログを閉じたときに戻れるよう、自分で当てる
            e.currentTarget.focus();
            onDeleteAll();
          }}
          className={cx(
            "flex h-7 w-full items-center gap-2 rounded-control px-2 text-left text-xs text-ink-sub hover:bg-hover hover:text-ink",
            focusRing,
          )}
        >
          <Trash2 aria-hidden="true" className="size-3.5" strokeWidth={1.8} />
          すべて削除
        </button>
      </li>
    </ul>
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
